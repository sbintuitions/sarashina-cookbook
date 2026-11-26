"""cluster_articles_bertopic.py の結果から、指定クラスタの代表記事を書き出す。

clusters_bertopic.json の member_ids と embeddings pkl を突き合わせ、
各クラスタの centroid(embedding 平均)に近い順に N_EXAMPLES 件を採録して
artifacts/cluster_examples.json に保存する。ブログの図表用の素材。
"""

import json
import pickle
from pathlib import Path

import numpy as np

ARTIFACTS_DIR = Path(__file__).parent / "artifacts"
EMBEDDINGS_PATH = ARTIFACTS_DIR / "wikipedia_ja_embeddings.pkl"
CLUSTERS_PATH = ARTIFACTS_DIR / "clusters_bertopic.json"
OUTPUT_PATH = ARTIFACTS_DIR / "cluster_examples.json"

# 書き出す対象のクラスタ(トピックが明確で多様なものを選んでいる)
CLUSTER_IDS = [0, 1, 52, 91]
N_EXAMPLES = 5


def main() -> None:
    with EMBEDDINGS_PATH.open("rb") as fh:
        records = pickle.load(fh)
    by_id = {r["id"]: r for r in records}
    clusters = {c["cluster"]: c for c in json.loads(CLUSTERS_PATH.read_text())["clusters"]}

    examples = []
    for cluster_id in CLUSTER_IDS:
        members = [by_id[rid] for rid in clusters[cluster_id]["member_ids"]]
        emb = np.stack([m["embedding"] for m in members])
        centroid = emb.mean(axis=0)
        centroid /= np.linalg.norm(centroid)
        nearest = np.argsort(emb @ centroid)[::-1]

        entry = {
            "cluster": cluster_id,
            "size": clusters[cluster_id]["size"],
            "top_terms": clusters[cluster_id]["top_terms"],
            "examples": [
                {"id": members[i]["id"], "title": members[i]["title"], "text": members[i]["text"]}
                for i in nearest[:N_EXAMPLES]
            ],
        }
        examples.append(entry)

        print(f"\n=== Cluster {cluster_id} (n={entry['size']}) ===")
        print(f"top terms: {', '.join(entry['top_terms'])}")
        for example in entry["examples"]:
            print(f"  - {' '.join(example['text'].split())[:100]}")

    with OUTPUT_PATH.open("w", encoding="utf-8") as fh:
        json.dump(examples, fh, ensure_ascii=False, indent=2)
    print(f"\nSaved examples to {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
