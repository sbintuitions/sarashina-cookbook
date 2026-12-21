# Raspberry Pi で動くスマートスピーカー

このレシピは、SB Intuitions が提供する「Sarashinaサービス（無償ベータ版）」のAPI機能を使います。このドキュメントでは、このAPI機能を「Sarashina API」と表記します。

聞いて、見て、考えて、話す。役ごとに Sarashina API のモデルを使うスマートスピーカーです。Raspberry Pi でも Mac でも、同じコードで動きます。

| 役 | モデル | していること |
| --- | --- | --- |
| 耳 | `sarashina3.2-asr` | 声を文字にする |
| 頭 | `sarashina3.2-mini-thinking` | 天気予報と Web 検索の道具を使うか決め、答えを作る |
| 目 | `sarashina3.2v-nano-thinking` | 写真に写っているものを説明する |
| 口 | `sarashina3.2-tts` | 答えを声にする |
| 目利き | `sarashina3-rerank` | 検索結果を、関連の高い順に並べる |

## 必要なもの

- Sarashina API のキー（[sarashina.ai](https://sarashina.ai/) で発行）
- [Brave Search API](https://brave.com/search/api/) のキー（天気と Web 検索に使う）
- Python 3.9 以上
- スピーカーとして動かすとき: マイクとスピーカー（USB のスピーカーフォンが手軽です）
- 任意: Raspberry Pi のカメラモジュール（`rpicam-still` で撮れるもの）

## 準備

```bash
git clone https://github.com/sbintuitions/sarashina-cookbook.git
cd sarashina-cookbook/examples/smart_speaker
./setup.sh        # 依存を入れ、API キーとお住まいの地域を聞いて .env に書きます
```

このレシピは、リポジトリ直下の `uv sync` を使わず、このフォルダの `setup.sh` で準備します。Raspberry Pi OS に入っている Python のまま動かせるようにするためです。2つの API キーは必須で、空欄または空白だけで入力すると再入力を求められます。入力を中断した場合は `.env` を作らないため、あとで `setup.sh` を再実行できます。

## 使い方

### スピーカーとして動かす

```bash
.venv/bin/sarashina-speaker
```

「サラシナ、行ってきます」のように、名前に続けて、間を空けずに話します。名前のない会話には反応しません。カメラをつないでいれば、呼ばれたときに 1 枚撮り、見えたものの説明を質問に添えて頭に渡します。

動かしているあいだ、各処理にかかった時間が 1 行ずつ出ます。`tts` は音声合成の最初の音が届くまで、`wait` は話し終わってから答えの声が出るまでの時間です。

```
   0.23s  asr   heard=サラシナ行ってきます。
   2.47s  camera bytes=46051
   1.37s  vision seen=青い長袖シャツ チェック柄のポケット 黒いズボン 白いスイッチプレート 木目調のドア
   4.95s  llm   round=1  completion_tokens=297  tool_calls=1
   0.88s  tool  tool=get_weather  arguments={"place": "Yokohama"}
   3.21s  llm   round=2  completion_tokens=224  tool_calls=0
   0.26s  tts   chars=98
  13.38s  wait
```

### マイクなしで、くり返し試す

同じ言葉と同じ様子を頭に何度も渡し、道具を使った回数を数えます。マイクもカメラも要りません。

```bash
# 同じ言葉を 20 回渡す。--seen は、目が見たことにする様子
.venv/bin/python -m speaker.replay "行ってきます。" --seen "黒いジャケットを着た人物" --times 20

# 頭の考える量を変える
SARASHINA_REASONING_EFFORT=medium .venv/bin/python -m speaker.replay "行ってきます。" --times 20

# 頭への指示に 1 文足す / その言葉を含む文を抜く（本体のプロンプトは変えない）
.venv/bin/python -m speaker.replay "行ってきます。" --add "いまの外は、くもりで11度です。"
.venv/bin/python -m speaker.replay "行ってきます。" --drop 一度にまとめて

# 写真を、毎回、目のモデルに説明させる
.venv/bin/python -m speaker.replay "行ってきます。" photo.jpg --times 10
```

1 回ごとの返事と、使った道具ごとの回数が出ます。写真は、カメラをつないだ Raspberry Pi で次を実行すると作れます（顔を切ったあとの、送るはずの画像が保存されます）。顔が見つからないなどで送る画像がない場合は保存せず、すでに同じ名前のファイルがあっても変更しません。

```bash
.venv/bin/python -m speaker.adapters.faceless photo.jpg
```

## 設定

`.env` に書きます（`setup.sh` が作ります）。

| 変数 | 内容 | 既定値 |
| --- | --- | --- |
| `SARASHINA_API_KEY` | **必須。** Sarashina API のキー | |
| `BRAVE_SEARCH_API_KEY` | **必須。** Brave Search API のキー | |
| `HOME_AREA` | 場所を言わなかったときの地域 | 東京都 |
| `SARASHINA_REASONING_EFFORT` | 頭の考える量（`reasoning_effort`。値は[API リファレンス](https://docs.sarashina.ai/api-reference/chat-completions)） | `low` |
| `CAMERA_OPTIONS` | `rpicam-still` に足す指定。左右が逆なら `--hflip`、上下も逆なら `--rotation 180` | なし |

## 構成

```
speaker/
├── __main__.py      組み立て。全体を知っているのはここだけ
├── replay.py        同じ言葉と様子をくり返し渡し、道具を使った回数を数える
├── config.py        .env を読む
├── core/            やりたいことの本体。標準ライブラリだけで書いてある
│   ├── assistant.py   聞き、名前で呼ばれていたら、見て、考えて、声で答える
│   ├── attention.py   名前で呼ばれたかを決める
│   ├── brain.py       道具を使い、答えが出るまで考え直す
│   ├── sight.py       写真を撮り、目のモデルに説明させる
│   ├── prompt.py      頭への指示
│   ├── speech.py      読み上げ向けの整形
│   └── ports.py       core が外の世界に求める約束
├── adapters/        外の世界の実物
│   ├── sarashina.py   耳・頭・目・口・目利き
│   ├── replies.py     対話 API の返事の読み取り
│   ├── audio.py       マイクとスピーカー
│   ├── vad.py         音量から、話し始めと話し終わりを決める
│   ├── camera.py      カメラで 1 枚撮る
│   ├── faceless.py    写真から顔を探し、あごから下だけを残す
│   └── telemetry.py   所要時間の表示
└── tools/           頭に持たせる道具
    ├── weather.py     天気予報（Brave Search の天気データ）
    └── web_search.py  検索 → 並べ替え → 上位 3 件だけ渡す
```

## 注意

- **音声**: マイクが拾った発話は、すべて音声認識（Sarashina API）に送られます。家族や来客の声も含みます。自分宛てでない発話は、文字にしたあと捨て、画面にも残しません。
- **カメラ**: 写真は、この機械の中で顔を探し、あごから下だけに切ってから送ります。顔が見つからない写真は送らず、ファイルにも残しません。それでも、顔以外で個人が分かるものは写りえます。人が写る写真を送る前に、必ずご自身で Sarashina の[利用規約](https://sarashina.ai/terms)を確認してください。
- **API キー**: このレシピはサンプルなので、キーを `.env` に平文で置きます。実際に運用するときは、シークレット管理の仕組み（OS のキーチェーンや Vault など）に置き、ご自身の責任で安全に保管してください。
- **Web 検索**: 検索で拾ったページの文面は、そのまま思考モデルに渡ります。ページに仕込まれた文で答えが歪められることがあるので、道具を足すときも、取り消せない操作は任せないでください。
- **天気**: Brave Search の天気データを使います。実用にするなら、より精度の高い天気予報の API に置き換えることを勧めます。
- **レート制限**: モデルごとの上限は、Sarashina API Docs の[レート制限](https://docs.sarashina.ai/rate-limits)にあります。
