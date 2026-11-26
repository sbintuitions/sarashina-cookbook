"""embed_articles.py で保存した embedding を K-Means でクラスタリングし、結果を確認する。

確認用の出力:
- 各クラスタのサイズ・特徴的な文字 n-gram・centroid 近傍の代表記事を標準出力に出す(sbatch のログに残る)
- クラスタ割り当てと上記サマリを artifacts/clusters.json に保存する
- PCA による 2 次元散布図を artifacts/pca_scatter.png に保存する(matplotlib がある場合)
"""

import json
import pickle
from pathlib import Path

import numpy as np
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics import silhouette_score

ARTIFACTS_DIR = Path(__file__).parent / "artifacts"
EMBEDDINGS_PATH = ARTIFACTS_DIR / "wikipedia_ja_embeddings.pkl"
N_CLUSTERS = 30
N_SAMPLES = 3  # 各クラスタに出す代表記事数(centroid に近い順)
N_TOP_TERMS = 8  # 各クラスタに出す特徴的な文字 n-gram 数
TEXT_SNIPPET_LENGTH = 100


def snippet(text: str) -> str:
    return " ".join(text.split())[:TEXT_SNIPPET_LENGTH]


def main() -> None:
    with EMBEDDINGS_PATH.open("rb") as fh:
        records = pickle.load(fh)
    texts = [r["text"] for r in records]
    embeddings = np.stack([r["embedding"] for r in records])
    print(f"Loaded {len(records)} articles, embedding dim = {embeddings.shape[1]}")

    kmeans = KMeans(n_clusters=N_CLUSTERS, random_state=0, n_init=10).fit(embeddings)
    labels = kmeans.labels_
    print(f"inertia = {kmeans.inertia_:.1f}")
    print(f"silhouette = {silhouette_score(embeddings, labels):.4f}")

    # クラスタ内で頻出する文字 n-gram(内外の平均 TF-IDF の差が大きいもの)
    vectorizer = TfidfVectorizer(analyzer="char", ngram_range=(2, 4), min_df=5, max_features=20000)
    tfidf = vectorizer.fit_transform(texts)
    terms = np.asarray(vectorizer.get_feature_names_out())

    report = []
    for cluster_id in range(N_CLUSTERS):
        mask = labels == cluster_id
        members = np.flatnonzero(mask)

        center = kmeans.cluster_centers_[cluster_id]
        center /= np.linalg.norm(center)
        representatives = members[np.argsort(embeddings[members] @ center)[::-1][:N_SAMPLES]]

        scores = np.asarray(tfidf[mask].mean(axis=0)).ravel() - np.asarray(tfidf[~mask].mean(axis=0)).ravel()
        top_terms = terms[np.argsort(scores)[::-1][:N_TOP_TERMS]].tolist()

        print(f"\n=== Cluster {cluster_id} (n={mask.sum()}) ===")
        print(f"top terms: {', '.join(top_terms)}")
        for i in representatives:
            print(f"  - {snippet(texts[i])}")

        report.append(
            {
                "cluster": cluster_id,
                "size": int(mask.sum()),
                "top_terms": top_terms,
                "samples": [{"id": records[i]["id"], "title": records[i]["title"], "text": texts[i]} for i in representatives],
                "member_ids": [records[i]["id"] for i in members],
            }
        )

    with (ARTIFACTS_DIR / "clusters.json").open("w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
    print(f"\nSaved cluster report to {ARTIFACTS_DIR / 'clusters.json'}")

    try:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        print("matplotlib is not installed; skip saving the scatter plot")
        return

    points = PCA(n_components=2, random_state=0).fit_transform(embeddings)
    fig, ax = plt.subplots(figsize=(10, 8))
    scatter = ax.scatter(points[:, 0], points[:, 1], c=labels, cmap="tab20", s=3)
    fig.colorbar(scatter, ax=ax, label="cluster")
    ax.set_title(f"PCA of {len(records)} article embeddings (K-Means k={N_CLUSTERS})")
    fig.savefig(ARTIFACTS_DIR / "pca_scatter.png", dpi=150, bbox_inches="tight")
    print(f"Saved scatter plot to {ARTIFACTS_DIR / 'pca_scatter.png'}")


if __name__ == "__main__":
    main()
