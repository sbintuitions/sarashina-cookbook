"""cluster_articles_bertopic.py が保存した t-SNE 座標から、ホバーで記事タイトルと本文冒頭が出る散布図を作る。

出力の artifacts/tsne_scatter.html は <div> と <script> だけの断片で、
はてなブログの記事本文に直接貼り付けて使う。Plotly 本体は CDN から読み込む。
色は tsne_scatter.png と揃えている(ノイズはグレー、各クラスタの中央にクラスタ番号)。
本文は embed_articles.py の出力から記事 ID で引くので、クラスタリングをやり直さずに再生成できる。
"""

import json
import pickle
from pathlib import Path

import numpy as np
import plotly.graph_objects as go
from matplotlib import colormaps
from matplotlib.colors import to_hex

ARTIFACTS_DIR = Path(__file__).parent / "artifacts"
POINTS_PATH = ARTIFACTS_DIR / "tsne_points.json"
OUTPUT_PATH = ARTIFACTS_DIR / "tsne_scatter.html"
EMBEDDINGS_PATH = ARTIFACTS_DIR / "wikipedia_ja_embeddings.pkl"

# 座標は表示にしか使わないので丸めて HTML を小さくする
COORD_DECIMALS = 1
# t-SNE の座標範囲はほぼ正方形なので、画面幅によらず 1:1 で表示する
ASPECT_RATIO = "1 / 1"
# 本文を長く載せると HTML が重くなり、ブログで描画できなくなるので短くする
EXCERPT_CHARS = 30


def make_excerpt(title: str, text: str) -> str:
    """embedding の入力テキスト(タイトル + 改行 + 冒頭段落)から、ホバー表示用の本文冒頭を作る。"""
    body = text.removeprefix(title).strip()
    return body[:EXCERPT_CHARS] + ("…" if len(body) > EXCERPT_CHARS else "")


def build_figure(points: list[dict], excerpts: list[str]) -> go.Figure:
    # <b> や <br> を点ごとのテキストに入れると Plotly が \u003c 形式にエスケープして HTML が膨らむので、
    # タグは hovertemplate にだけ書き、点ごとのデータにはタイトルと本文冒頭だけを持たせる
    colors = [to_hex(colormaps[name](i)) for name in ["tab20", "tab20b", "tab20c"] for i in range(20)]
    xy = np.round([[p["x"], p["y"]] for p in points], COORD_DECIMALS)
    labels = np.array([p["cluster"] for p in points])
    titles = np.array([p["title"] for p in points])
    excerpts_arr = np.array(excerpts)
    noise = labels == -1

    fig = go.Figure()
    fig.add_trace(
        go.Scatter(
            x=xy[noise, 0].tolist(),
            y=xy[noise, 1].tolist(),
            mode="markers",
            marker={"color": "lightgray", "size": 3},
            text=titles[noise].tolist(),
            customdata=excerpts_arr[noise].tolist(),
            hovertemplate="<b>%{text}</b><br>%{customdata}<br>ノイズ<extra></extra>",
        )
    )
    # 点ごとに色とクラスタ番号を持たせると HTML が膨らむので、クラスタごとにトレースを分けて
    # 色とクラスタ番号をトレースに 1 つだけ持たせる
    cluster_ids = sorted(set(labels.tolist()) - {-1})
    for c in cluster_ids:
        mask = labels == c
        fig.add_trace(
            go.Scatter(
                x=xy[mask, 0].tolist(),
                y=xy[mask, 1].tolist(),
                mode="markers",
                marker={"color": colors[c % len(colors)], "size": 4},
                text=titles[mask].tolist(),
                customdata=excerpts_arr[mask].tolist(),
                hovertemplate=f"<b>%{{text}}</b><br>%{{customdata}}<br>クラスタ {c}<extra></extra>",
            )
        )

    centers = np.array([np.median(xy[labels == c], axis=0) for c in cluster_ids])
    fig.add_trace(
        go.Scatter(
            x=centers[:, 0].tolist(),
            y=centers[:, 1].tolist(),
            mode="text",
            text=[str(c) for c in cluster_ids],
            textfont={"size": 11, "color": "black", "shadow": "1px 1px 2px white"},
            hoverinfo="skip",
        )
    )

    fig.update_layout(
        showlegend=False,
        plot_bgcolor="white",
        margin={"l": 10, "r": 10, "t": 10, "b": 10},
        xaxis={"visible": False},
        yaxis={"visible": False, "scaleanchor": "x"},
    )
    return fig


def main() -> None:
    points = json.loads(POINTS_PATH.read_text())
    with EMBEDDINGS_PATH.open("rb") as fh:
        texts_by_id = {r["id"]: r["text"] for r in pickle.load(fh)}
    excerpts = [make_excerpt(p["title"], texts_by_id[p["id"]]) for p in points]
    fig = build_figure(points, excerpts)
    plot_html = fig.to_html(
        include_plotlyjs="cdn",
        full_html=False,
        div_id="tsne-scatter",  # 既定はランダムな ID で、再生成のたびに差分が出るため固定する
        default_width="100%",
        default_height="100%",
        config={"displayModeBar": False},
    )
    # 高さを外側の div の縦横比に追従させ、横幅が変わっても形を保つ
    OUTPUT_PATH.write_text(f'<div style="width: 100%; aspect-ratio: {ASPECT_RATIO};">{plot_html}</div>\n', encoding="utf-8")
    print(f"Saved interactive scatter plot to {OUTPUT_PATH} ({OUTPUT_PATH.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
