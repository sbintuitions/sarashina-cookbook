# Sarashina3 embedding を利用した Wikipedia 記事のクラスタリング

## はじめに

SB Intuitions 株式会社の林悠大です。

この記事では、Sarashina の Embedding API の活用例として、テキストのクラスタリングを紹介します。

ニュース記事や問い合わせ、レビューのように大量のテキストがある状況において用いられる代表的な手法がクラスタリングです。クラスタリングは似た内容のテキストをグループ化する技術で、大量のテキストの中でどのような話題があるのか俯瞰するときなどに重宝されます。

この記事では日本語 Wikipedia から無作為に選んだ 5,000 記事を題材に、Embedding を使ったクラスタリングの手順と結果を紹介します。

## クラスタリングの手順

テキストのクラスタリングでは、まず各テキストを Embedding(文章の意味を表す数値ベクトル)に変換し、ベクトル同士の近さをもとにグループ化します。
意味が近いテキストは近いベクトルになるため、結果として似た話題のテキストが同じクラスタに集まります。

### BERTopic のアプローチ

クラスタリングの構成は、Grootendorst (2022) が提案したトピックモデルの手法、BERTopic を参考にしています[1]。
BERTopic は次の流れで文書集合からトピックを抽出する手法です。

1. 文書を Embedding に変換する
2. UMAP で次元削減する
3. HDBSCAN でクラスタリングする
4. クラスタごとの特徴語でトピックを表現する

BERTopic は[ライブラリとして配布](https://maartengr.github.io/BERTopic/index.html)されており、インストールして使うことができますが、ここではこの一連の処理を Sarashinaサービスの API 機能を利用して実装して検証を行います。

処理の中で次元削減を挟むのは、Sarashina の Embedding API では Embedding のベクトルが 1,536 次元と高次元で、そのままでは手順3の密度ベースのクラスタリング(HDBSCAN)が安定して機能しにくいためです。

全体の流れは次の通りです。

```mermaid
flowchart LR
    R["記事"] --> E["Embedding API<br>(task_type=CLUSTERING)"]
    E --> U["UMAP で 5 次元に削減"]
    U --> H["HDBSCAN でクラスタリング"]
    H --> C["クラスタごとの特徴語と<br>代表記事を確認"]
```

## 実験

### データセット

[Hugging Face で公開されている日本語 Wikipedia](https://huggingface.co/datasets/wikimedia/wikipedia)(2023年11月1日版)から、次の手順で 5,000 記事を選びます。

1. 全記事をシャッフルして 20,000 件を候補にする(seed 固定)
2. 冒頭段落が 50 文字未満の記事(曖昧さ回避ページなど)を除く
3. 先頭から 5,000 件を取る

Embedding にかけるテキストは、記事のタイトルと冒頭段落を改行でつないだものです。
記事のカテゴリのラベルは使わないため、クラスタとトピックの対応は目視で確認します。

```python
from datasets import load_dataset

articles = load_dataset("wikimedia/wikipedia", "20231101.ja", split="train")
candidates = articles.shuffle(seed=0).select(range(20000))

texts = []
for row in candidates:
    lead = row["text"].split("\n", 1)[0].strip()
    if len(lead) >= 50:
        texts.append(f"{row['title']}\n{lead}")
texts = texts[:5000]
```

Wikipedia のテキストは CC BY-SA 3.0 と GFDL のもとで公開されています。
この記事で引用している文章も同じライセンスに従います。

### Step 1: 記事を Embedding に変換する

Embedding API で記事をベクトルに変換します。
API キーは [sarashina.ai](https://sarashina.ai/#japanese) で取得し、環境変数 `SARASHINA_API_KEY` に設定してください。

```python
import os

import numpy as np
import requests

API_BASE_URL = "https://api.sarashina.ai/v1"
HEADERS = {
    "Authorization": f"Bearer {os.environ['SARASHINA_API_KEY']}",
    "Content-Type": "application/json",
}
EMBEDDING_MODEL = "sarashina3-embedding"


def embed_text(text: str) -> list[float]:
    response = requests.post(
        f"{API_BASE_URL}/embeddings",
        headers=HEADERS,
        json={
            "model": EMBEDDING_MODEL,
            "input": text,
            "task_type": "CLUSTERING",
        },
    )
    response.raise_for_status()
    return response.json()["data"][0]["embedding"]


embeddings = np.array([embed_text(text) for text in texts])

# API が返すベクトルは正規化されていないため、正規化しておく
embeddings /= np.linalg.norm(embeddings, axis=1, keepdims=True)
```

task_type には `CLUSTERING` を指定します。
Sarashina の Embedding はタスク別の設定を内部で付与するよう学習されているため、用途に合った task_type を選ぶと精度が出やすくなります。
指定できる他の値は [API ドキュメント](https://docs.sarashina.ai/api-reference/embeddings#task-type)を参照してください。

なお API は 1 リクエストにつき 1 テキストのみを受け付けます。
大量のテキストを処理する場合は、[レート制限](https://docs.sarashina.ai/rate-limits)に合わせてリトライやインターバルを挟んでください。

### Step 2: UMAP で次元削減する

Embedding を UMAP で 5 次元に圧縮します。
パラメータは BERTopic のデフォルト構成に合わせています。

```python
import umap

reduced = umap.UMAP(
    n_neighbors=15,
    n_components=5,
    min_dist=0.0,
    metric="cosine",
    random_state=42,
).fit_transform(embeddings)
```

### Step 3: HDBSCAN でクラスタリングする

次元削減したベクトルを HDBSCAN でクラスタリングします。

```python
import hdbscan

labels = hdbscan.HDBSCAN(
    min_cluster_size=15,
    min_samples=10,
    cluster_selection_method="leaf",
).fit_predict(reduced)

n_clusters = len(set(labels) - {-1})  # -1 はノイズラベルなので除外
n_noise = (labels == -1).sum()
print(f"{n_clusters} clusters, noise: {n_noise} ({n_noise / len(labels):.1%})")
# -> 93 clusters, noise: 1553 (31.1%)
```

### Step 4: クラスタの中身を確認する

得られたクラスタを解釈するために、各クラスタの代表記事と特徴語を取り出します。
特徴語には、クラスタの内外で平均 TF-IDF の差が大きい文字 n-gram を使います。
これは BERTopic の論文がトピックの表現に提案している、クラス単位で考える TF-IDF(c-TF-IDF)と同じ発想です[1]。

```python
from sklearn.feature_extraction.text import TfidfVectorizer

vectorizer = TfidfVectorizer(analyzer="char", ngram_range=(2, 4), min_df=5, max_features=20000)
tfidf = vectorizer.fit_transform(texts)
terms = np.asarray(vectorizer.get_feature_names_out())

for cluster_id in sorted(set(labels) - {-1}):
    mask = labels == cluster_id

    scores = np.asarray(tfidf[mask].mean(axis=0)).ravel() - np.asarray(tfidf[~mask].mean(axis=0)).ravel()
    top_terms = terms[np.argsort(scores)[::-1][:8]]

    print(f"cluster {cluster_id} (n={mask.sum()}): {', '.join(top_terms)}")
```

## 結果

全部で 93 のクラスタが得られました。
各クラスタの件数は 15〜128 件(中央値 31 件)です。
2 次元に削減して可視化したものが次の図です(各クラスタの中央の数字がクラスタ番号、グレーはノイズです)。

![記事 Embedding の 2 次元可視化](artifacts/tsne_scatter.png)

点にカーソルを合わせると、記事のタイトルとクラスタ番号が表示されます。

<!-- ブログ公開時は、ここに artifacts/tsne_scatter.html の中身を貼り付ける -->

なおこの図は表示用に t-SNE で別途 2 次元に落としたもので、クラスタ同士の距離や位置関係に意味はありません。
色ごとの塊が一度に見やすいため採用しています。

得られたクラスタのうち、特徴が分かりやすいものをまとめます。

| クラスタ | 件数 | 代表記事 | 内容 |
| --- | --- | --- | --- |
| 0 | 34 | プレストシンボリ、サクラプレジール、ミッキーアイル | 競走馬 |
| 1 | 19 | ロックフェリア (小惑星)、バービッジ (小惑星)、カプタイニア (小惑星) | 小惑星 |
| 22 | 25 | 出囃子 (落語)、立川志の八、桂春之助 | 落語・演芸 |
| 47 | 59 | 朝霧駅、東大垣駅、藤ノ木駅 | 日本の鉄道駅 |
| 51 | 54 | ホルマリン、シトクロムcオキシダーゼ、化学合成 (生命科学) | 化学物質 |
| 52 | 33 | 後天性免疫不全症候群、寄生虫病、線維筋痛症 | 疾患・医学 |
| 91 | 50 | 愛知県道432号小松田口線、岩手県道102号石鳥谷大迫線、石川県道160号尾小屋尾小屋停車場線 | 県道 |

たとえばクラスタ 0 の代表記事は次のようなものです。

```text
プレストシンボリ（欧字名:、1992年3月6日 - 2022年10月7日）は、日本の競走馬。主な勝ち鞍に1995年のラジオたんぱ賞。
ミッキーアイル（欧字名:、2011年3月12日 - ）は日本の競走馬・種牡馬。主な勝ち鞍は2014年のNHKマイルカップ、2016年のマイルチャンピオンシップ。
```

クラスタ 52 の代表記事は次のようなものです。

```text
寄生虫病（きせいちゅうびょう：）とは、寄生虫によって引き起こされる感染症の総称。多くの寄生虫はそれ自体では疾病を引き起こさない。
線維筋痛症（せんいきんつうしょう、, 略：FM）とは、全身に激しい痛みが生じる病気である。
```

競走馬や疾患のように、分野に対応する素直なクラスタが得られています。
個々の馬名や病名が違っても、「競走馬・種牡馬」「疾患」という話題で集まっていることが分かります。

### 同じ分野でも細かく分かれる

分野が同じでも、別のクラスタに分かれる例があります。
プロ野球選手の記事は、日本とそれ以外で別のクラスタになりました。

- クラスタ 9(31 件): 山口鉄也、飯山平一、田中達彦など日本の野球選手
- クラスタ 16(47 件): デュアン・フェルドマン、ケイシー・コッチマン、ライメル・タピアなどアメリカ等の野球選手

鉄道駅の記事も、日本の駅(クラスタ 47、59 件)、韓国・中国などの駅(クラスタ 38、30 件)、欧米などそれ以外の国の駅(クラスタ 37、17 件)に分かれました。
学校の記事は、高等学校(クラスタ 61)、小学校(クラスタ 66)、中学校(クラスタ 67)がそれぞれ別のクラスタになっています。
アルバムの記事も、海外のロックを中心とするもの(44)と日本のもの(49)に分かれ、日本のシングルの記事(48)も別にまとまりました。
クラスタの粒度は、話題の広さだけでなく国や記事の書き方の違いにも左右されます。
粗くまとめたい場合は、`min_cluster_size` を上げるか、得られたクラスタをもう一度まとめてください。

### 記事の型でまとまるクラスタ

県道(クラスタ 91)や小惑星(クラスタ 1)の記事は、「〜は、〇〇県〇〇市を通る一般県道である。」のように、決まった型で書かれています。
こうした記事は書き出しも構成もほぼ共通しているため、クラスタとしてまとまりやすいと考えられます。
話題の近さに加えて、文章の書き方の近さも Embedding に反映されているようです。

一方で、特定の話題を持たない記事はまとまりにくくなります。
クラスタ 68(88 件)は、「充足理由律」「現在」「ディスクール」のように「〜とは」で始まる雑多な概念記事の集まりです。
「有界」「冪等」のような数学の用語もここに含まれており、話題よりも「〜とは」という書き出しの共通性でまとまったと考えられます。
クラスタ内の特徴語や代表記事を見て、話題としてまとまっているかを確認する作業は欠かせません。

### ノイズとして外れる記事

全体の 31%(1,553 件)はノイズとして外れています。
文字数の中央値は 103 文字で、全体(99 文字)とそれほど変わりません。

ノイズの記事を見ると、次のような記事が目立ちます。

- アルバム(Girl's Soul)
- 江戸時代の水道(笠原水道)
- 弓道の流派(本多流生弓会)
- 美術館(エルミタージュ美術館)
- 洋菓子(エスターハージートルテ)

5,000 件の中に同じ話題の記事が少なく、まとまった群れを作れなかった記事です。
無理にクラスタへ割り当てないという HDBSCAN の性質が、そのまま結果に表れています。

ノイズの比率は `min_samples` で調整できます。
下げるとノイズが減ってクラスタが増えるので、目的に応じてバランスを取ってください。

### UMAP を省いた場合

UMAP による次元削減を省き、1,536 次元の Embedding をそのまま HDBSCAN にかけた場合も試しました。
得られたクラスタは 11 個で、全体の 94% がノイズになりました。

得られたクラスタの中身自体はきれいです。
イタリアのコムーネ、アメリカの郡、韓国の駅、JR 東日本の駅、小中学校などがまとまっていました。
ただし、どれも決まった型で書かれた、ほぼ同じ文面の記事ばかりです。
それ以外の記事は、ほとんどがノイズとして外れています。

これは、次元が高いと近傍の点と遠くの点の距離に差が出にくくなるためです。
HDBSCAN は密度の差を手がかりにクラスタを見つけるので、差が出ないとほとんどの点を外してしまいます。
UMAP は近傍の関係を保つように点を配置し直すことで、この差を作り直しています。

## おわりに

この記事では、Sarashina の Embedding API と BERTopic の構成(UMAP + HDBSCAN)で、日本語 Wikipedia 5,000 記事のクラスタリングを行いました。

競走馬、県道、小惑星、疾患といった分野ごとに、記事が素直にまとまることを確認できました。
また、同じ分野でも国や書き方の違いで細かく分かれることや、特定の型で書かれた記事がまとまりやすいことも分かりました。

今回の手順は、Embedding を取得する部分以外は汎用的なもので、テキストを差し替えればそのまま使えます。アンケートの自由記述の集約や、ニュース記事・問い合わせ・レビューの整理など、大量のテキストの中身を俯瞰したい場面に応用できます。みなさんも Sarashina の Embedding API で、手元のテキストのクラスタリングをお試しください。

## 参考文献

1. Grootendorst, "BERTopic: Neural topic modeling with a class-based TF-IDF procedure", 2022. https://arxiv.org/abs/2203.05794
