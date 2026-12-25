<p align="center">
  <b>日本語</b> | <a href="README.en.md">English</a>
</p>

# Sarashina Cookbook

Sarashina Cookbook は、Sarashina API を使ってアプリケーションを構築するためのコードとガイドを集めたリポジトリです。
Sarashina API に興味がある方が、どのような使い方があるかを調べ、自分のプロジェクトに取り入れやすい形のサンプルコードを見つけられる場所を目指しています。

## Sarashina API

この Cookbook のレシピを動かすには、Sarashina API の API キーが必要です。[sarashina.ai](https://sarashina.ai/#japanese) から無料で取得できます。

## セットアップ

```bash
git clone https://github.com/sbintuitions/sarashina-cookbook.git
cd sarashina-cookbook
uv sync --locked
```

`.env.sample` をコピーして `.env` を作り、API キーを設定してください。

```
SARASHINA_API_KEY=xxx
```

Sarashina の API を初めて使う方は、まず[公式の API ドキュメント](https://docs.sarashina.ai)のクイックスタートで基本的な呼び出し方を確認することをおすすめします。

## レシピ一覧

### RAG(検索拡張生成)

- [Sarashina を利用した RAG システム実現例](https://www.sbintuitions.co.jp/blog/entry/2026/10/27/170000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/naive_rag)]
- [Sarashina を利用した RAG 検索精度の改善 (1/2)](https://www.sbintuitions.co.jp/blog/entry/2026/11/12/170000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/rag_patterns)]
- [Sarashina を利用した RAG 検索精度の改善 (2/2)](https://www.sbintuitions.co.jp/blog/entry/2026/11/17/170000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/rag_patterns2)]

### ツール連携

- [Sarashina をコーディングエージェントで使う: OpenCode・Hermes Agent・Crush での利用と、サブエージェントとしての活用](https://www.sbintuitions.co.jp/blog/entry/2026/11/06/100000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/harness)]
- [Sarashina × Prometheus / Grafanaで監視するぞ](https://www.sbintuitions.co.jp/blog/entry/2026/12/01/120020) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/grafana)]

### テキスト埋め込み

- [Sarashina3 embedding を利用した Wikipedia 記事のクラスタリング](https://www.sbintuitions.co.jp/blog/entry/2026/11/26/170000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/clustering)]

### アプリケーション開発

- [Sarashina API (ほぼ) 全部入りのRSSリーダーを作ってみた](https://www.sbintuitions.co.jp/blog/entry/2026/12/04/110843) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/rss_reader)]
- [Raspberry Pi × Sarashina でスマートスピーカーを自作する: 命令しなくても、察してくれるのか](https://www.sbintuitions.co.jp/blog/entry/2026/12/21/115533) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/smart_speaker)]

### 音声合成（TTS） / マルチモーダル

- [ゆっくり動画作成にSarashina3.2 TTSを使うよ](https://www.sbintuitions.co.jp/blog/entry/2026/12/25/093052) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/ymm4_sarashina_tts)]

### シミュレーション / エージェント

- [Sarashinaを用いた社会シミュレーション実験](https://www.sbintuitions.co.jp/blog/entry/2026/12/08/000449) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/sarashina-ss)]

## 関連リンク

- [Sarashina API ドキュメント](https://docs.sarashina.ai)
- [Sarashina 公式サイト](https://sarashina.ai)
- [SB Intuitions 公式サイト](https://www.sbintuitions.co.jp)

## ライセンス

このリポジトリは MIT ライセンスで公開しています。詳細は [LICENSE](LICENSE) を参照してください。
