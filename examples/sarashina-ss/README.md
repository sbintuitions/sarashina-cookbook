# sarashina-ss

sarashinaや他のOpenAI API互換のLLM APIを使って[Generative Agents](https://arxiv.org/abs/2304.03442)風の社会シミュレーションを動かすexampleです。[Concordia](https://github.com/google-deepmind/concordia)を用いて構成されています。

## 必要なもの

[uv](https://docs.astral.sh/), [nodejs](https://nodejs.org/)が必要です。
Sarashinaを使う場合、[Sarashina AI](https://chat.sarashina.ai/)のAPIキーも必要です。

## 準備

```bash
uv sync
cp config.example.toml config.toml
make frontend
```

## Sarashinaを使う場合
config.tomlにSarashina APIキーを入力して下さい。

```
[llm]
api_key = "YOUR_API_KEY"
```

## その他のOpen AI API互換のLLM APIを使う場合
以下の6項目を変更して下さい。
```
[llm]
base_url = "https://<your_favorite_api>/v1/"
api_key = "YOUR_API_KEY"
chat_model = "your_chat_model"
embedding_model = "your_embedding_model"
# sarashina3-embeddingならtrue, OpenAI-compatibleなAPIならfalse
embedding_task_type = false

[llm.rating]
chat_model = "your_fast_model"
```

## テックブログの実験を再現する

### 居酒屋 Summaryなし

```
uv run sarashina-ss run --scenario data/izakaya.toml --steps 1000
```


### 居酒屋 Summaryあり

```

uv run sarashina-ss run --scenario data/izakaya.toml --steps 1000 --override "simulation.thinking_summary = true"
```

### ポスター発表 Summaryなし

```
uv run sarashina-ss run --scenario data/workshop.toml --steps 1000 --override "simulation.birdseye_view = true"
```


### ポスター発表 Summaryあり

```

uv run sarashina-ss run --scenario data/workshop.toml --steps 1000 --override "simulation.birdseye_view = true" --override "simulation.thinking_summary = true"
```

## ビジュアライザを使う

```bash
uv run sarashina-ss serve     # http://127.0.0.1:8731
```

## クレジット

キャラクター素材は[ぴぽや](https://pipoya.net/)様のものを使用させていただきました。
`frontend/public/assets/characters/` 以下のスプライトはぴぽや様の素材
「ぴぽやキャラチップ32出力素材」を[利用規約](https://pipoya.net/sozai/terms-of-use/)
のもと再配布させていただいております。
