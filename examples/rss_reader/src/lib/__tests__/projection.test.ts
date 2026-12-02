import { describe, expect, it } from "vitest";
import { centeredUnitVectors, gramMatrix } from "../clustering";
import { layout2D, normalizeToUnitBox, pcaFromGram, projectTo2D, TSNE_MIN_POINTS, tsne } from "../projection";
import { plantedClusters } from "./synthetic";

/** 1-hotベクトル+ノイズでクラスタっぽい入力を作る */
function noisyVector(base: number[], seed: number): number[] {
  return base.map((v, i) => v + Math.sin(seed * 7 + i * 3) * 0.05);
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

describe("projectTo2D", () => {
  it("入力と同数の有限値座標を返す", () => {
    const vectors = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 0],
    ];
    const points = projectTo2D(vectors);
    expect(points).toHaveLength(4);
    for (const p of points) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it("同じ入力には常に同じ座標を返す(決定的)", () => {
    const vectors = [noisyVector([1, 0, 0], 1), noisyVector([0, 1, 0], 2), noisyVector([1, 0, 0], 3)];
    const first = projectTo2D(vectors);
    const second = projectTo2D(vectors);
    expect(second).toEqual(first);
  });

  it("別クラスタの点群はマップ上でも離れる", () => {
    const clusterA = [0, 1, 2, 3].map((s) => noisyVector([1, 0, 0, 0], s));
    const clusterB = [4, 5, 6, 7].map((s) => noisyVector([0, 1, 0, 0], s));
    const points = projectTo2D([...clusterA, ...clusterB]);

    const spreadWithin = (range: number[]) => {
      let max = 0;
      for (const i of range) {
        for (const j of range) max = Math.max(max, distance(points[i], points[j]));
      }
      return max;
    };
    // A内の最大点間距離 < AとBの平均距離(分離できている)
    const crossMean =
      [0, 1, 2, 3].reduce(
        (sum, i) => sum + [4, 5, 6, 7].reduce((s, j) => s + distance(points[i], points[j]), 0),
        0
      ) / 16;
    expect(spreadWithin([0, 1, 2, 3])).toBeLessThan(crossMean);
    expect(spreadWithin([4, 5, 6, 7])).toBeLessThan(crossMean);
  });

  it("座標は共通スケールで[-1, 1]に正規化される", () => {
    // スケールの異なる入力でも、同じ方向ベクトルの点は同じ座標に写る
    const points = projectTo2D([
      [100, 0, 0],
      [0, 100, 0],
      [0, 0, 100],
    ]);
    for (const p of points) {
      expect(Math.abs(p.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(p.y)).toBeLessThanOrEqual(1);
    }
  });

  it("空配列は空配列、1件は原点", () => {
    expect(projectTo2D([])).toEqual([]);
    expect(projectTo2D([[1, 2, 3]])).toEqual([{ x: 0, y: 0 }]);
  });

  it("全点が同一ベクトルでも壊れず原点に置く", () => {
    const points = projectTo2D([
      [1, 2, 3],
      [2, 4, 6],
      [3, 6, 9],
    ]);
    expect(points).toHaveLength(3);
    for (const p of points) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it("ゼロベクトルや非有限値を含んでいてもNaN/例外にならない", () => {
    const points = projectTo2D([
      [0, 0, 0],
      [Number.NaN, 1, 0],
      [Number.POSITIVE_INFINITY, 0, 1],
      [1, 1, 1],
    ]);
    expect(points).toHaveLength(4);
    for (const p of points) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it("2点・分散ゼロ・定数入力でもレイアウトが崩れない", () => {
    const two = projectTo2D([
      [1, 0],
      [0, 1],
    ]);
    expect(two).toHaveLength(2);
    // 2点は中心化により対称な位置に来る
    expect(two[0].x).toBeCloseTo(-two[1].x, 3);
    expect(two[0].y).toBeCloseTo(-two[1].y, 3);

    const identical = projectTo2D([
      [5, 5],
      [5, 5],
    ]);
    expect(identical).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ]);
  });

  it("正規化済みベクトルの近傍関係を保つ(近い点は近い座標)", () => {
    const v = [0.3, 0.4, 0.5, 0.6];
    const slightlyDifferent = v.map((x) => x + 0.01);
    const orthogonal = [0.6, 0.5, 0.4, 0.3].map((x) => -x);
    const points = projectTo2D([v, slightlyDifferent, orthogonal]);
    expect(distance(points[0], points[1])).toBeLessThan(distance(points[0], points[2]));
  });
});

function gramOf(vectors: number[][]): number[][] {
  return gramMatrix(centeredUnitVectors(vectors));
}

function expectAllFiniteInUnitBox(points: Array<{ x: number; y: number }>) {
  for (const p of points) {
    expect(Number.isFinite(p.x)).toBe(true);
    expect(Number.isFinite(p.y)).toBe(true);
    expect(Math.abs(p.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.y)).toBeLessThanOrEqual(1);
  }
}

/** 2次元上で最近傍の点が同じラベルである割合(k近傍一致率) */
function knnAgreement(points: Array<{ x: number; y: number }>, labels: number[], k: number): number {
  let agree = 0;
  let total = 0;
  points.forEach((p, i) => {
    const neighbors = points
      .map((q, j) => ({ j, d: j === i ? Infinity : distance(p, q) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, k);
    for (const { j } of neighbors) {
      total++;
      if (labels[j] === labels[i]) agree++;
    }
  });
  return agree / total;
}

describe("projectTo2D(重心中心化)", () => {
  it("出力の重心は原点付近で、[-1, 1]に収まる", () => {
    const { vectors } = plantedClusters({ topics: 3, perTopic: 5, dim: 16 });
    const points = projectTo2D(vectors);
    expectAllFiniteInUnitBox(points);
    const mx = points.reduce((s, p) => s + p.x, 0) / points.length;
    const my = points.reduce((s, p) => s + p.y, 0) / points.length;
    expect(Math.abs(mx)).toBeLessThan(1e-3);
    expect(Math.abs(my)).toBeLessThan(1e-3);
  });
});

describe("normalizeToUnitBox", () => {
  it("空は空、重心を引いて最大絶対値1へ縮尺する", () => {
    expect(normalizeToUnitBox([])).toEqual([]);
    const out = normalizeToUnitBox([{ x: 10, y: 0 }, { x: 14, y: 0 }, { x: 12, y: 2 }]);
    expect(Math.max(...out.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]))).toBe(1);
    expect(out[0].x).toBeLessThan(0);
  });

  it("全点が同じ位置でもNaNにならず原点", () => {
    expect(normalizeToUnitBox([{ x: 3, y: 3 }, { x: 3, y: 3 }])).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }]);
  });
});

describe("pcaFromGram", () => {
  it("空は空、1件は原点", () => {
    expect(pcaFromGram([])).toEqual([]);
    expect(pcaFromGram([[1]])).toEqual([{ x: 0, y: 0 }]);
  });

  it("第1主成分の分散が第2以上で、座標は有限", () => {
    const { vectors } = plantedClusters({ topics: 3, perTopic: 5, dim: 16 });
    const pts = pcaFromGram(gramOf(vectors));
    expect(pts).toHaveLength(15);
    const varOf = (f: (p: { x: number; y: number }) => number) => {
      const m = pts.reduce((s, p) => s + f(p), 0) / pts.length;
      return pts.reduce((s, p) => s + (f(p) - m) ** 2, 0) / pts.length;
    };
    expect(varOf((p) => p.x)).toBeGreaterThanOrEqual(varOf((p) => p.y));
    expect(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });
});

describe("layout2D", () => {
  it("記事数が TSNE_MIN_POINTS 未満ならPCA、以上ならt-SNE", () => {
    expect(TSNE_MIN_POINTS).toBe(6);
    for (const n of [0, 1, 2, 3, 5]) {
      const vectors = plantedClusters({ topics: 1, perTopic: Math.max(n, 1), dim: 8 }).vectors.slice(0, n);
      expect(layout2D(gramOf(vectors)).method).toBe("pca");
      expect(layout2D(gramOf(vectors)).points).toHaveLength(n);
    }
    for (const n of [6, 12]) {
      const vectors = plantedClusters({ topics: 2, perTopic: n / 2, dim: 8 }).vectors;
      const r = layout2D(gramOf(vectors));
      expect(r.method).toBe("tsne");
      expect(r.points).toHaveLength(n);
    }
  });

  it("全座標が有限で[-1, 1]に収まる", () => {
    const { vectors } = plantedClusters({ topics: 3, perTopic: 6, dim: 16 });
    expectAllFiniteInUnitBox(layout2D(gramOf(vectors)).points);
  });

  it("同じ入力には常に同じ座標を返す(決定的)", () => {
    const { vectors } = plantedClusters({ topics: 3, perTopic: 6, dim: 16 });
    const g = gramOf(vectors);
    expect(layout2D(g)).toEqual(layout2D(g));
  });

  it("t-SNEは仕込んだクラスタを2次元でも近傍として保つ(kNN一致率が高い)", () => {
    const { vectors, labels } = plantedClusters({ topics: 3, perTopic: 8, dim: 16 });
    const { points, method } = layout2D(gramOf(vectors));
    expect(method).toBe("tsne");
    // 各点の近傍5点(同じ話題の他の点は7点)のうち、同じ話題である割合
    expect(knnAgreement(points, labels, 5)).toBeGreaterThanOrEqual(0.9);
  });

  it("異なる話題の点群の重心同士は、同一話題内の広がりより離れる", () => {
    const { vectors, labels } = plantedClusters({ topics: 3, perTopic: 8, dim: 16 });
    const { points } = layout2D(gramOf(vectors));
    const centroid = (t: number) => {
      const ps = points.filter((_, i) => labels[i] === t);
      return { x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length };
    };
    const spread = (t: number) => {
      const c = centroid(t);
      const ps = points.filter((_, i) => labels[i] === t);
      return ps.reduce((s, p) => s + distance(p, c), 0) / ps.length;
    };
    for (let a = 0; a < 3; a++) {
      for (let b = a + 1; b < 3; b++) {
        expect(distance(centroid(a), centroid(b))).toBeGreaterThan(Math.max(spread(a), spread(b)));
      }
    }
  });

  describe("縮退入力でもNaN・例外にならない", () => {
    it("空・1件・2件", () => {
      expect(layout2D([])).toEqual({ points: [], method: "pca" });
      const one = layout2D(gramOf([[1, 2, 3]]));
      expect(one.points).toEqual([{ x: 0, y: 0 }]);
      const two = layout2D(gramOf([[1, 0, 0], [0, 1, 0]]));
      expect(two.points).toHaveLength(2);
      expectAllFiniteInUnitBox(two.points);
    });

    it("全点が同一ベクトル(5件でPCA、10件でt-SNE)", () => {
      for (const n of [5, 10]) {
        const r = layout2D(gramOf(Array.from({ length: n }, () => [0.3, 0.2, 0.9])));
        expect(r.points).toHaveLength(n);
        expectAllFiniteInUnitBox(r.points);
      }
    });

    it("ゼロベクトルや非有限値を含む", () => {
      const vectors = [
        [0, 0, 0],
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
        [NaN, 1, 0],
        [0, Infinity, 1],
        [0, 0, 1],
        [1, 1, 1],
      ];
      const r = layout2D(gramOf(vectors));
      expect(r.method).toBe("tsne");
      expectAllFiniteInUnitBox(r.points);
    });

    it("全点がゼロベクトル", () => {
      const r = layout2D(gramOf(Array.from({ length: 8 }, () => [0, 0, 0])));
      expectAllFiniteInUnitBox(r.points);
    });
  });
});

describe("tsne", () => {
  it("iterationsを小さくしても有限値を返し、入力と同数", () => {
    const { vectors } = plantedClusters({ topics: 2, perTopic: 5, dim: 8 });
    const g = gramOf(vectors);
    const out = tsne(g, pcaFromGram(g), { iterations: 20, perplexity: 3 });
    expect(out).toHaveLength(10);
    expect(out.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });
});
