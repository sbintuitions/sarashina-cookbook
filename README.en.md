<p align="center">
  <a href="README.md">日本語</a> | <b>English</b>
</p>

# Sarashina Cookbook

The Sarashina Cookbook is a repository of code and guides for building applications with the Sarashina API.
It aims to be a place where those interested in the Sarashina API can explore how it can be used and find sample code that is easy to adapt into their own projects.

## Sarashina API

To run the recipes in this cookbook, you need a Sarashina API key. You can get one for free at [sarashina.ai](https://sarashina.ai/#japanese).

## Setup

```bash
git clone https://github.com/sbintuitions/sarashina-cookbook.git
cd sarashina-cookbook
uv sync --locked
```

Copy `.env.sample` to create a `.env` file and set your API key.

```
SARASHINA_API_KEY=xxx
```

If you are new to the Sarashina API, we recommend starting with the quickstart in the [official API documentation](https://docs.sarashina.ai) to learn the basics of how to call the API.

## Recipes

### RAG (Retrieval-Augmented Generation)

- [Building a RAG System with Sarashina](https://www.sbintuitions.co.jp/blog/entry/2026/10/27/170000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/naive_rag)]
- [Improving RAG Retrieval Accuracy with Sarashina (1/2)](https://www.sbintuitions.co.jp/blog/entry/2026/11/12/170000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/rag_patterns)]
- [Improving RAG Retrieval Accuracy with Sarashina (2/2)](https://www.sbintuitions.co.jp/blog/entry/2026/11/17/170000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/rag_patterns2)]

### Tool Integration

- [Using Sarashina in Coding Agents: OpenCode, Hermes Agent, Crush, and Subagent Workflows](https://www.sbintuitions.co.jp/blog/entry/2026/11/06/100000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/harness)]
- [Monitoring Sarashina with Prometheus and Grafana](https://www.sbintuitions.co.jp/blog/entry/2026/12/01/120020) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/grafana)]

### Text Embeddings

- [Clustering Wikipedia Articles Using Sarashina3 Embeddings](https://www.sbintuitions.co.jp/blog/entry/2026/11/26/170000) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/clustering)]

### Application Development

- [Building an (Almost) All-in-One RSS Reader Powered by the Sarashina API](https://www.sbintuitions.co.jp/blog/entry/2026/12/04/110843) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/rss_reader)]
- [Building a DIY Smart Speaker with Raspberry Pi × Sarashina: Can It Understand You Without Explicit Commands?](https://www.sbintuitions.co.jp/blog/entry/2026/12/21/115533) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/smart_speaker)]

### Text-to-Speech (TTS) / Multimodal

- [Using Sarashina3.2 TTS for Yukkuri Video Creation](https://www.sbintuitions.co.jp/blog/entry/2026/12/25/093052) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/ymm4_sarashina_tts)]

### Simulation / Agents

- [Social Simulation Experiments Using Sarashina](https://www.sbintuitions.co.jp/blog/entry/2026/12/08/000449) [[code](https://github.com/sbintuitions/sarashina-cookbook/tree/master/examples/sarashina-ss)]

## Links

- [Sarashina API documentation](https://docs.sarashina.ai)
- [Sarashina official website](https://sarashina.ai)
- [SB Intuitions official website](https://www.sbintuitions.co.jp/en/)

## License

This repository is released under the MIT License. See [LICENSE](LICENSE) for details.
