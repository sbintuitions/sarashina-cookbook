"""日本語 Wikipedia から 5,000 記事をサンプリングし、冒頭段落の embedding を Sarashina API で計算して pkl に保存する。

API キーは環境変数 SARASHINA_API_KEY(.env でも可)に設定する。
API は 1 リクエストにつき 1 テキストで、sarashina3-embedding のレート制限は 60 RPM。
5,000 記事の処理には 1.5 時間程度かかる。
出力は artifacts/wikipedia_ja_embeddings.pkl (id / title / text / embedding を持つ dict のリスト)。
Wikipedia のテキストは CC BY-SA 3.0 / GFDL。
"""

import os
import pickle
import time
from pathlib import Path

import numpy as np
import requests
from datasets import load_dataset
from dotenv import load_dotenv
from tqdm import tqdm

API_BASE_URL = "https://api.sarashina.ai/v1"
EMBEDDING_MODEL = "sarashina3-embedding"
TASK_TYPE = "CLUSTERING"
MAX_ATTEMPTS = 5
DATASET_NAME = "wikimedia/wikipedia"
DATASET_CONFIG = "20231101.ja"
N_ARTICLES = 5000
# 冒頭段落が短すぎる記事(曖昧さ回避ページなど)を除くための下限。除外後も N_ARTICLES 件残るよう多めに候補を取る。
N_CANDIDATES = 20000
MIN_LEAD_CHARS = 50
SEED = 0

ARTIFACTS_DIR = Path(__file__).parent / "artifacts"
OUTPUT_PATH = ARTIFACTS_DIR / "wikipedia_ja_embeddings.pkl"


def lead_paragraph(text: str) -> str:
    return text.split("\n", 1)[0].strip()


def embed_text(text: str, api_key: str) -> list[float]:
    """1 テキストを embedding に変換する。レート制限(429)のときは Retry-After の秒数だけ待って再試行する。"""
    for _ in range(MAX_ATTEMPTS):
        response = requests.post(
            f"{API_BASE_URL}/embeddings",
            headers={"Authorization": f"Bearer {api_key}"},
            json={"model": EMBEDDING_MODEL, "input": text, "task_type": TASK_TYPE},
            timeout=60,
        )
        if response.status_code != 429:
            response.raise_for_status()
            return response.json()["data"][0]["embedding"]
        time.sleep(int(response.headers.get("Retry-After", 60)))
    raise RuntimeError(f"Rate limit not cleared after {MAX_ATTEMPTS} attempts")


def main() -> None:
    load_dotenv()
    api_key = os.environ["SARASHINA_API_KEY"]

    articles = load_dataset(DATASET_NAME, DATASET_CONFIG, split="train")
    candidates = articles.shuffle(seed=SEED).select(range(N_CANDIDATES))
    selected = [
        {"id": row["id"], "title": row["title"], "text": f"{row['title']}\n{lead}"}
        for row in candidates
        if len(lead := lead_paragraph(row["text"])) >= MIN_LEAD_CHARS
    ][:N_ARTICLES]

    embeddings = np.array([embed_text(a["text"], api_key) for a in tqdm(selected)], dtype=np.float32)
    # API が返すベクトルは正規化されていないため、正規化しておく
    embeddings /= np.linalg.norm(embeddings, axis=1, keepdims=True)

    ARTIFACTS_DIR.mkdir(exist_ok=True)
    records = [{**a, "embedding": emb} for a, emb in zip(selected, embeddings, strict=True)]
    with OUTPUT_PATH.open("wb") as fh:
        pickle.dump(records, fh)
    print(f"Saved {len(records)} articles to {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
