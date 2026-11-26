"""embed_articles.py で保存した embedding を、UMAP で次元削減してから HDBSCAN でクラスタリングする。

BERTopic のデフォルト構成(UMAP: cosine / n_neighbors=15 / min_dist=0 / 5次元、HDBSCAN)に倣った版
(https://maartengr.github.io/BERTopic/algorithm/default.html)。
密度が低い点はノイズ(-1)として棄却されるため、K-Means 版でゴミクラスタを作っていた
トピック信号の弱い記事は自動的に外れることを期待している。

確認用の出力:
- 各クラスタのサイズ・特徴的な文字 n-gram・代表記事を標準出力に出す(sbatch のログに残る)
- クラスタ割り当てとサマリを artifacts/clusters_bertopic.json に保存する
- 可視化用の 2 次元散布図を artifacts/umap_scatter.png と artifacts/tsne_scatter.png に保存する
  (ノイズはグレー、各クラスタの中央にクラスタ番号を表示)。
  t-SNE 版は見た目の分離が良い一方、クラスタ間の距離や大域構造に意味はない点に注意。
- t-SNE の座標を artifacts/tsne_points.json に保存する(インタラクティブ版の散布図用)

--no-umap を付けると UMAP を省き、embedding をそのまま HDBSCAN にかける(次元削減の効果を見る比較実験用)。
"""

import argparse
import json
import pickle
from pathlib import Path

import hdbscan
import numpy as np
import umap
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.manifold import TSNE

ARTIFACTS_DIR = Path(__file__).parent / "artifacts"
EMBEDDINGS_PATH = ARTIFACTS_DIR / "wikipedia_ja_embeddings.pkl"

# UMAP の設定は BERTopic のデフォルトに合わせている。
UMAP_N_NEIGHBORS = 15
UMAP_N_COMPONENTS = 5
UMAP_MIN_DIST = 0.0
# HDBSCAN の設定。cluster_selection_method="leaf" は必須: デフォルトの "eom" だと
# 密な embedding 空間では 「巨大クラスタ 1 個 + 小クラスタ少数」に潰れる。
# min_samples はノイズ率の調整ノブ(下げるとノイズが減りクラスタが増える)。
MIN_CLUSTER_SIZE = 15
MIN_SAMPLES = 10
CLUSTER_SELECTION_METHOD = "leaf"

N_SAMPLES = 3  # 各クラスタに出す代表記事数(centroid に近い順)
N_TOP_TERMS = 8  # 各クラスタに出す特徴的な文字 n-gram 数
TEXT_SNIPPET_LENGTH = 100


def snippet(text: str) -> str:
    return " ".join(text.split())[:TEXT_SNIPPET_LENGTH]


def save_scatter(points: np.ndarray, labels: np.ndarray, path: Path, method: str) -> None:
    """2 次元に削減した点の散布図を保存する。ノイズ(-1)はグレー、各クラスタの中央に番号を置く。"""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.patheffects as pe
    import matplotlib.pyplot as plt

    # tab20 系を連結し、クラスタ数(45 想定)が 20 色を超えても重ならないようにする
    colors = [plt.get_cmap(name)(i) for name in ["tab20", "tab20b", "tab20c"] for i in range(20)]

    noise_mask = labels == -1
    fig, ax = plt.subplots(figsize=(12, 10))
    ax.scatter(points[noise_mask, 0], points[noise_mask, 1], c="lightgray", s=2, alpha=0.6, label="noise")
    ax.scatter(
        points[~noise_mask, 0],
        points[~noise_mask, 1],
        c=[colors[int(cluster_id) % len(colors)] for cluster_id in labels[~noise_mask]],
        s=4,
    )
    for cluster_id in sorted(set(labels) - {-1}):
        mask = labels == cluster_id
        x, y = np.median(points[mask], axis=0)
        ax.text(
            x,
            y,
            str(cluster_id),
            fontsize=9,
            fontweight="bold",
            ha="center",
            va="center",
            path_effects=[pe.withStroke(linewidth=2.5, foreground="white")],
        )
    n_clusters = len(set(labels) - {-1})
    ax.set_title(f"{method} of {len(points)} article embeddings (HDBSCAN, {n_clusters} clusters, gray=noise)")
    ax.set_xticks([])
    ax.set_yticks([])
    fig.savefig(path, dpi=150, bbox_inches="tight")
    plt.close(fig)
    print(f"Saved scatter plot to {path}")


def main() -> None:
    with EMBEDDINGS_PATH.open("rb") as fh:
        records = pickle.load(fh)
    texts = [r["text"] for r in records]
    lengths = [len(r["text"]) for r in records]
    embeddings = np.stack([r["embedding"] for r in records])
    print(f"Loaded {len(records)} articles, embedding dim = {embeddings.shape[1]}")

    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--no-umap",
        action="store_true",
        help="UMAP による次元削減を省き、embedding をそのまま HDBSCAN にかける(比較実験用)",
    )
    args = parser.parse_args()

    if args.no_umap:
        # embedding は正規化済みなので、HDBSCAN のユークリッド距離はコサイン距離と同じ順序になる
        reduced = embeddings
    else:
        reduced = umap.UMAP(
            n_neighbors=UMAP_N_NEIGHBORS,
            n_components=UMAP_N_COMPONENTS,
            min_dist=UMAP_MIN_DIST,
            metric="cosine",
            random_state=42,
        ).fit_transform(embeddings)

    labels = hdbscan.HDBSCAN(
        min_cluster_size=MIN_CLUSTER_SIZE,
        min_samples=MIN_SAMPLES,
        cluster_selection_method=CLUSTER_SELECTION_METHOD,
    ).fit_predict(reduced)
    cluster_ids = sorted(set(labels) - {-1})
    n_noise = int((labels == -1).sum())
    print(f"\n{len(cluster_ids)} clusters, noise: {n_noise} ({n_noise / len(labels):.1%})")

    # クラスタ内で頻出する文字 n-gram(内外の平均 TF-IDF の差が大きいもの)
    vectorizer = TfidfVectorizer(analyzer="char", ngram_range=(2, 4), min_df=5, max_features=20000)
    tfidf = vectorizer.fit_transform(texts)
    terms = np.asarray(vectorizer.get_feature_names_out())

    report = []
    for cluster_id in cluster_ids:
        mask = labels == cluster_id
        members = np.flatnonzero(mask)

        centroid = reduced[mask].mean(axis=0)
        distance = np.linalg.norm(reduced[members] - centroid, axis=1)
        representatives = members[np.argsort(distance)[:N_SAMPLES]]

        scores = np.asarray(tfidf[mask].mean(axis=0)).ravel() - np.asarray(tfidf[~mask].mean(axis=0)).ravel()
        top_terms = terms[np.argsort(scores)[::-1][:N_TOP_TERMS]].tolist()

        print(f"\n=== Cluster {cluster_id} (n={mask.sum()}) ===")
        print(f"top terms: {', '.join(top_terms)}")
        for i in representatives:
            print(f"  - {snippet(texts[i])}")

        report.append(
            {
                "cluster": int(cluster_id),  # HDBSCAN のラベルは numpy int なので JSON 用に変換する
                "size": int(mask.sum()),
                "top_terms": top_terms,
                "samples": [{"id": records[i]["id"], "title": records[i]["title"], "text": texts[i]} for i in representatives],
                "member_ids": [records[i]["id"] for i in members],
            }
        )

    # HDBSCAN で棄却されたノイズ点の内訳(どういう記事が外れたかの確認用)
    noise = np.flatnonzero(labels == -1)
    noise_summary = {
        "size": n_noise,
        "median_chars": int(np.median([lengths[i] for i in noise])),
        "samples": [snippet(texts[i]) for i in noise[:10]],
    }
    print(f"\n=== Noise (n={n_noise}) ===")
    print(f"median chars: {noise_summary['median_chars']}")
    for text in noise_summary["samples"][:3]:
        print(f"  - {text}")

    with (ARTIFACTS_DIR / "clusters_bertopic.json").open("w", encoding="utf-8") as fh:
        json.dump({"clusters": report, "noise": noise_summary}, fh, ensure_ascii=False, indent=2)
    print(f"\nSaved cluster report to {ARTIFACTS_DIR / 'clusters_bertopic.json'}")

    # 可視化は表示用に別途 2 次元へ削減する(BERTopic と同じ考え方)。
    # UMAP に加えて t-SNE でも出す。t-SNE はクラスタの分離が視覚的に分かりやすい。
    umap_2d = umap.UMAP(n_neighbors=UMAP_N_NEIGHBORS, n_components=2, random_state=42).fit_transform(embeddings)
    save_scatter(umap_2d, labels, ARTIFACTS_DIR / "umap_scatter.png", "UMAP")

    tsne_2d = TSNE(n_components=2, perplexity=30, init="pca", learning_rate="auto", random_state=0).fit_transform(embeddings)
    save_scatter(tsne_2d, labels, ARTIFACTS_DIR / "tsne_scatter.png", "t-SNE")

    # インタラクティブ版の散布図(export_interactive_scatter.py)を再計算なしで作れるよう、座標を保存しておく
    points = [
        {"id": r["id"], "title": r["title"], "cluster": int(label), "x": float(x), "y": float(y)}
        for r, label, (x, y) in zip(records, labels, tsne_2d, strict=True)
    ]
    with (ARTIFACTS_DIR / "tsne_points.json").open("w", encoding="utf-8") as fh:
        json.dump(points, fh, ensure_ascii=False)
    print(f"Saved t-SNE coordinates to {ARTIFACTS_DIR / 'tsne_points.json'}")


if __name__ == "__main__":
    main()
