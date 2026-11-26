# Wikipedia 記事のクラスタリング

日本語 Wikipedia からサンプリングした 5,000 記事の冒頭段落を Sarashina の Embedding API でベクトル化し、クラスタリングする。

クラスタリングは 2 アプローチある:

- `cluster_articles.py`: K-Means(k=30)。
- `cluster_articles_bertopic.py`: BERTopic 方式(UMAP で 5 次元に削減 → HDBSCAN)。

## データセット

[wikimedia/wikipedia](https://huggingface.co/datasets/wikimedia/wikipedia) の `20231101.ja` を使う。ライセンスは CC BY-SA 3.0 / GFDL で、公開時は出典表示が必要。

`embed_articles.py` が次の手順で 5,000 記事を選ぶ(seed 固定)。

1. 全記事をシャッフルして 20,000 件を候補にする。
2. 冒頭段落が 50 文字未満の記事(曖昧さ回避ページなど)を除く。
3. 先頭から 5,000 件を取る。

embedding する text は「タイトル + 改行 + 冒頭段落」。

## 実行手順

API キーを [sarashina.ai](https://sarashina.ai/#japanese) で取得し、環境変数 `SARASHINA_API_KEY` に設定する(`.env` でも可)。

```sh
uv sync

# 1. embedding を計算する
uv run python examples/clustering/embed_articles.py

# 2. クラスタリングする(どちらか一方、または両方)
uv run python examples/clustering/cluster_articles.py            # K-Means
uv run python examples/clustering/cluster_articles_bertopic.py   # UMAP + HDBSCAN

# 3. (任意)指定クラスタの代表記事を書き出す
uv run python examples/clustering/export_cluster_examples.py

# 4. (任意)ホバーで記事タイトルと本文冒頭が出る t-SNE 散布図を書き出す(2 の BERTopic 版の実行後)
uv run python examples/clustering/export_interactive_scatter.py
```

Embedding API は 1 リクエストにつき 1 テキストで、レート制限は 60 RPM。1 の処理には 1.5 時間程度かかる。429 が返ったときは Retry-After の秒数だけ待って再試行する。

## 出力

すべて `examples/clustering/artifacts/` に保存される。

- `wikipedia_ja_embeddings.pkl`: 記事と embedding のレコード。
- `clusters.json` / `pca_scatter.png`: K-Means 版のクラスタ割り当て・サマリと PCA 散布図。
- `clusters_bertopic.json` / `umap_scatter.png` / `tsne_scatter.png`: BERTopic 版のクラスタ割り当て・サマリ(ノイズ点の内訳を含む)と散布図。
- `tsne_points.json`: BERTopic 版の t-SNE 座標とクラスタ番号(記事ごと)。
- `cluster_examples.json`: 指定クラスタの代表記事。
- `tsne_scatter.html`: インタラクティブ版の t-SNE 散布図。`<div>` と `<script>` だけの断片。article.md には PNG を載せておき、ブログ公開時に図の位置へこの中身を貼り付ける。

## 調整ポイント

- `cluster_articles.py` の `N_CLUSTERS`: K-Means のクラスタ数。embedding の再計算は不要。
- `cluster_articles_bertopic.py` の `MIN_SAMPLES`: ノイズ率の調整(下げるとノイズが減りクラスタが増える)。`MIN_CLUSTER_SIZE`: クラスタの粗さの調整。
- `cluster_selection_method` は `"leaf"` にする。デフォルトの `"eom"` だと巨大クラスタに潰れやすい。
