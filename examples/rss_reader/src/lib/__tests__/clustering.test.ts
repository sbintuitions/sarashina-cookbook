import { describe, expect, it } from "vitest";
import {
  MAX_CLUSTERS,
  MIN_CLUSTER_SIZE,
  centeredUnitVectors,
  clusterCandidates,
  dot,
  findIsolated,
  foldSmallClusters,
  gramMatrix,
  l2Normalize,
  markOutliers,
  maxClusterCount,
  medoidOf,
  pointSilhouettes,
  pickGranularities,
  seededRandom,
  silhouetteScore,
  similarityQuantiles,
  sphericalKMeansGram,
  type ClusterCandidate,
} from "../clustering";
import { plantedClusters, samePartition } from "./synthetic";

function gramOf(vectors: number[][]): number[][] {
  return gramMatrix(centeredUnitVectors(vectors));
}

describe("l2Normalize / dot", () => {
  it("ノルム1に正規化する", () => {
    const v = l2Normalize([3, 4]);
    expect(v[0]).toBeCloseTo(0.6);
    expect(v[1]).toBeCloseTo(0.8);
    expect(dot(v, v)).toBeCloseTo(1);
  });

  it("ゼロベクトル・非有限成分はNaNにせず0として扱う", () => {
    expect(l2Normalize([0, 0, 0])).toEqual([0, 0, 0]);
    const v = l2Normalize([NaN, Infinity, 2]);
    expect(v.every(Number.isFinite)).toBe(true);
    expect(v).toEqual([0, 0, 1]);
  });
});

describe("centeredUnitVectors / gramMatrix", () => {
  it("空配列は空配列", () => {
    expect(centeredUnitVectors([])).toEqual([]);
    expect(gramMatrix([])).toEqual([]);
  });

  it("共通バイアスを除くと、異方性で潰れていた類似度の差が広がる", () => {
    const { vectors, labels } = plantedClusters({ topics: 2, perTopic: 4, dim: 8 });
    const raw = gramMatrix(vectors.map(l2Normalize));
    const centered = gramOf(vectors);
    const diff = labels.findIndex((l) => l !== labels[0]);
    // 生のコサインは異方性でほぼ1。中心化後は同一話題が高く、別話題は負に近づく
    expect(raw[0][diff]).toBeGreaterThan(0.9);
    expect(centered[0][diff]).toBeLessThan(0.2);
    expect(centered[0][labels.lastIndexOf(labels[0])]).toBeGreaterThan(0.5);
  });

  it("Gram行列は対称で対角が1(ゼロでない点)", () => {
    const { vectors } = plantedClusters({ topics: 3, perTopic: 3, dim: 8 });
    const g = gramOf(vectors);
    for (let i = 0; i < g.length; i++) {
      expect(g[i][i]).toBeCloseTo(1, 6);
      for (let j = 0; j < g.length; j++) expect(g[i][j]).toBeCloseTo(g[j][i], 12);
    }
  });

  it("全点が同一ベクトルでもNaNを出さない", () => {
    const g = gramOf([[1, 2, 3], [1, 2, 3], [1, 2, 3]]);
    expect(g.flat().every(Number.isFinite)).toBe(true);
  });
});

describe("seededRandom", () => {
  it("同じシードなら同じ列、[0,1)の範囲", () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const xs = Array.from({ length: 20 }, () => a());
    expect(xs).toEqual(Array.from({ length: 20 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(seededRandom(43)()).not.toBe(xs[0]);
  });
});

describe("sphericalKMeansGram", () => {
  it("空入力は空の割当", () => {
    expect(sphericalKMeansGram([], 3)).toEqual({ assignments: [], objective: 0 });
  });

  it("共通バイアスが大きくても中心化すれば仕込んだ3話題を完全に復元する", () => {
    const { vectors, labels } = plantedClusters({ topics: 3, perTopic: 6, dim: 16, bias: 20 });
    const { assignments } = sphericalKMeansGram(gramOf(vectors), 3);
    expect(samePartition(assignments, labels)).toBe(true);
  });

  it("決定的に動作する(同一入力なら同一出力)", () => {
    const { vectors } = plantedClusters({ topics: 3, perTopic: 6, dim: 16 });
    const g = gramOf(vectors);
    expect(sphericalKMeansGram(g, 3)).toEqual(sphericalKMeansGram(g, 3));
    expect(clusterCandidates(g)).toEqual(clusterCandidates(g));
  });

  it("クラスタIDは最初の登場順に振り直され、全クラスタが非空", () => {
    const { vectors } = plantedClusters({ topics: 4, perTopic: 5, dim: 16 });
    const { assignments } = sphericalKMeansGram(gramOf(vectors), 4);
    expect(assignments[0]).toBe(0);
    expect(new Set(assignments)).toEqual(new Set([0, 1, 2, 3]));
    // 初出順に0,1,2,3
    const firstSeen = [...new Set(assignments)];
    expect(firstSeen).toEqual([0, 1, 2, 3]);
  });

  it("kが点数を超える場合は点数に制限され、k<=0は1に切り上げ", () => {
    const g = gramOf([[1, 0], [0, 1], [-1, 0]]);
    expect(new Set(sphericalKMeansGram(g, 10).assignments).size).toBeLessThanOrEqual(3);
    expect(new Set(sphericalKMeansGram(g, 0).assignments).size).toBe(1);
  });

  it("全点が同一でも例外やNaNにならない", () => {
    const g = gramOf(Array.from({ length: 6 }, () => [1, 1, 1]));
    const r = sphericalKMeansGram(g, 3);
    expect(r.assignments).toHaveLength(6);
    expect(Number.isFinite(r.objective)).toBe(true);
  });
});

describe("silhouetteScore", () => {
  it("クラスタが1つ以下ならnull", () => {
    const g = gramOf(plantedClusters({ topics: 2, perTopic: 3, dim: 8 }).vectors);
    expect(silhouetteScore(g, new Array(6).fill(0))).toBeNull();
    expect(silhouetteScore([[1]], [0])).toBeNull();
    expect(silhouetteScore([], [])).toBeNull();
  });

  it("正しい分割は高く、ラベルを崩した分割は低い", () => {
    const { vectors, labels } = plantedClusters({ topics: 3, perTopic: 6, dim: 16 });
    const g = gramOf(vectors);
    const good = silhouetteScore(g, labels)!;
    const bad = silhouetteScore(g, labels.map((_, i) => i % 3 === 0 ? i % 2 : (i + 1) % 3))!;
    expect(good).toBeGreaterThan(0.5);
    expect(good).toBeLessThanOrEqual(1);
    expect(bad).toBeLessThan(good);
  });

  it("1件だけのクラスタの点は0として数える(有限値)", () => {
    const g = gramOf(plantedClusters({ topics: 2, perTopic: 3, dim: 8 }).vectors);
    const s = silhouetteScore(g, [0, 1, 1, 1, 1, 1])!;
    expect(Number.isFinite(s)).toBe(true);
  });
});

describe("maxClusterCount", () => {
  it("平均3件/クラスタ以上・8以内・最低1", () => {
    expect(maxClusterCount(0)).toBe(1);
    expect(maxClusterCount(1)).toBe(1);
    expect(maxClusterCount(5)).toBe(1);
    expect(maxClusterCount(6)).toBe(2);
    expect(maxClusterCount(24)).toBe(8);
    expect(maxClusterCount(23)).toBe(7);
    expect(maxClusterCount(100)).toBe(MAX_CLUSTERS);
    for (let n = 0; n <= 200; n++) {
      const k = maxClusterCount(n);
      expect(k).toBeGreaterThanOrEqual(1);
      expect(k).toBeLessThanOrEqual(MAX_CLUSTERS);
      if (n >= 3) expect(k * 3).toBeLessThanOrEqual(n);
    }
  });
});

describe("clusterCandidates", () => {
  it("空は空、記事が少なくk=2を作れないときはk=1の単一候補", () => {
    expect(clusterCandidates([])).toEqual([]);
    const c = clusterCandidates(gramOf([[1, 0], [0, 1], [1, 1]]));
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ k: 1, silhouette: null, assignments: [0, 0, 0] });
  });

  it("k=2〜maxClusterCountの候補を返す", () => {
    const { vectors } = plantedClusters({ topics: 3, perTopic: 6, dim: 16 });
    const c = clusterCandidates(gramOf(vectors));
    expect(c.map((x) => x.k)).toEqual([2, 3, 4, 5, 6]);
    expect(c.every((x) => x.assignments.length === 18)).toBe(true);
  });

  it("仕込んだ3話題ならシルエット最大はk=3(standard)", () => {
    const { vectors, labels } = plantedClusters({ topics: 3, perTopic: 6, dim: 16 });
    const picks = pickGranularities(clusterCandidates(gramOf(vectors)));
    expect(picks.standard.k).toBe(3);
    expect(samePartition(picks.standard.assignments, labels)).toBe(true);
  });
});

describe("pickGranularities", () => {
  const cand = (k: number, silhouette: number | null): ClusterCandidate => ({
    k,
    silhouette,
    assignments: [],
  });

  it("候補が空なら例外", () => {
    expect(() => pickGranularities([])).toThrow();
  });

  it("standardは最大シルエット、coarseはそれより小さいk、fineは大きいkから最良を選び coarse.k < standard.k < fine.k", () => {
    const picks = pickGranularities([cand(2, 0.3), cand(3, 0.4), cand(4, 0.6), cand(5, 0.5), cand(6, 0.2)]);
    expect(picks.standard.k).toBe(4);
    expect(picks.coarse.k).toBe(3);
    expect(picks.fine.k).toBe(5);
    expect(picks.coarse.k).toBeLessThan(picks.standard.k);
    expect(picks.standard.k).toBeLessThan(picks.fine.k);
  });

  it("シルエット同点なら小さいkをstandardにする", () => {
    const picks = pickGranularities([cand(2, 0.5), cand(3, 0.5), cand(4, 0.1)]);
    expect(picks.standard.k).toBe(2);
  });

  it("standardが端なら、選べない側はstandardにフォールバックする", () => {
    const lowEdge = pickGranularities([cand(2, 0.9), cand(3, 0.5), cand(4, 0.1)]);
    expect(lowEdge.standard.k).toBe(2);
    expect(lowEdge.coarse).toBe(lowEdge.standard);
    expect(lowEdge.fine.k).toBe(3);

    const highEdge = pickGranularities([cand(2, 0.1), cand(3, 0.5), cand(4, 0.9)]);
    expect(highEdge.fine).toBe(highEdge.standard);
    expect(highEdge.coarse.k).toBe(3);

    const single = pickGranularities([cand(1, null)]);
    expect(single.coarse).toBe(single.standard);
    expect(single.fine).toBe(single.standard);
  });

  it("silhouetteがnullの候補は最下位として扱う", () => {
    const picks = pickGranularities([cand(2, null), cand(3, 0.1)]);
    expect(picks.standard.k).toBe(3);
  });

  it("多めの話題を含む実データ風の入力でcoarse.k < standard.k < fine.k(候補が許す場合)", () => {
    // 5話題 × 6件: k=2〜6の候補が作られ、standard(k=5付近)が両端でなければ3粒度が揃う
    const { vectors } = plantedClusters({ topics: 5, perTopic: 6, dim: 16 });
    const picks = pickGranularities(clusterCandidates(gramOf(vectors)));
    expect(picks.coarse.k).toBeLessThan(picks.standard.k);
    expect(picks.standard.k).toBeLessThan(picks.fine.k);
  });
});

describe("foldSmallClusters", () => {
  it("サイズ降順(同数なら初出順)で0から採番し直し、1件のクラスタは-1にする", () => {
    // 0:2件(初出が早い) 1:4件 2:1件 3:2件
    const input = [0, 1, 1, 2, 3, 1, 0, 1, 3];
    const { assignments, clusterCount } = foldSmallClusters(input);
    expect(clusterCount).toBe(3);
    // 1→0(4件), 0→1(2件・初出0), 3→2(2件・初出4), 2→-1
    expect(assignments).toEqual([1, 0, 0, -1, 2, 0, 1, 0, 2]);
  });

  it("minSizeを指定でき、全てが小さければclusterCount=0で全て-1", () => {
    expect(foldSmallClusters([0, 1, 2]).assignments).toEqual([-1, -1, -1]);
    expect(foldSmallClusters([0, 1, 2]).clusterCount).toBe(0);
    expect(foldSmallClusters([0, 0, 1, 1, 1], 3).assignments).toEqual([-1, -1, 0, 0, 0]);
  });

  it("空入力、既定のMIN_CLUSTER_SIZEは2", () => {
    expect(foldSmallClusters([])).toEqual({ assignments: [], clusterCount: 0 });
    expect(MIN_CLUSTER_SIZE).toBe(2);
  });

  it("入力で既に-1の点は「その他」のまま残り、サイズ集計・採番に含めない", () => {
    const { assignments, clusterCount } = foldSmallClusters([5, -1, 5, 7, 7, -1, 7]);
    expect(clusterCount).toBe(2);
    expect(assignments).toEqual([1, -1, 1, 0, 0, -1, 0]);
    // -1が何件あってもクラスタとして数えない
    expect(foldSmallClusters([-1, -1, -1])).toEqual({ assignments: [-1, -1, -1], clusterCount: 0 });
  });
});

/** 話題ごとの密な群 + どの話題とも直交する方向の外れ値(共通バイアスは全点に付く) */
function plantedWithOutliers(outliers: number) {
  const topics = 3;
  const dim = 12;
  const base = plantedClusters({ topics, perTopic: 5, dim });
  const vectors = base.vectors.map((v) => v.slice());
  const isOutlier = base.vectors.map(() => false);
  for (let o = 0; o < outliers; o++) {
    const v = new Array<number>(dim).fill(0);
    v[0] = 6;
    v[1 + topics + o] = 1; // 話題の軸(1..topics)とも互いとも直交
    vectors.push(v);
    isOutlier.push(true);
  }
  return { vectors, labels: [...base.labels, ...new Array<number>(outliers).fill(-1)], isOutlier };
}

describe("pointSilhouettes", () => {
  it("平均するとsilhouetteScoreと一致する(1件クラスタの点は0)", () => {
    const { vectors, labels } = plantedClusters({ topics: 3, perTopic: 5, dim: 16 });
    const g = gramOf(vectors);
    for (const assignments of [labels, labels.map((l, i) => (i === 0 ? 9 : l)), labels.map((_, i) => i % 2)]) {
      const points = pointSilhouettes(g, assignments);
      expect(points).toHaveLength(g.length);
      const mean = points.reduce((a, b) => a + b, 0) / points.length;
      expect(silhouetteScore(g, assignments)!).toBeCloseTo(mean, 12);
    }
    // 1件だけのクラスタ(i=0)の点は0
    expect(pointSilhouettes(g, labels.map((l, i) => (i === 0 ? 9 : l)))[0]).toBe(0);
  });

  it("正しい分割の各点は正、クラスタが1つ以下なら全点0、範囲は[-1,1]", () => {
    const { vectors, labels } = plantedClusters({ topics: 3, perTopic: 5, dim: 16 });
    const g = gramOf(vectors);
    const points = pointSilhouettes(g, labels);
    expect(points.every((s) => s > 0 && s <= 1)).toBe(true);
    expect(pointSilhouettes(g, new Array(g.length).fill(0))).toEqual(new Array(g.length).fill(0));
    expect(pointSilhouettes(g, labels.map((_, i) => i % 2)).every((s) => s >= -1 && s <= 1)).toBe(true);
  });
});

describe("findIsolated", () => {
  it("話題の密な群の中に紛れた直交ベクトル1〜2件だけを孤立点として検出する", () => {
    for (const count of [1, 2]) {
      const { vectors, isOutlier } = plantedWithOutliers(count);
      expect(findIsolated(gramOf(vectors))).toEqual(isOutlier);
    }
  });

  it("きれいにクラスタした(外れ値のない)データでは誤検出しない", () => {
    for (const [topics, perTopic, seed] of [[3, 5, 1], [4, 6, 2], [5, 4, 3], [2, 8, 4]] as const) {
      const { vectors } = plantedClusters({ topics, perTopic, dim: 16, seed });
      expect(findIsolated(gramOf(vectors)).some(Boolean)).toBe(false);
    }
  });

  it("4件未満は常に全てfalse、全点が同一ベクトル(中央値が0以下)でも全てfalse", () => {
    expect(findIsolated([])).toEqual([]);
    expect(findIsolated(gramOf([[1, 0], [0, 1], [-1, -1]]))).toEqual([false, false, false]);
    const same = gramOf([[1, 2, 3], [1, 2, 3], [1, 2, 3], [1, 2, 3], [1, 2, 3]]);
    expect(findIsolated(same)).toEqual(new Array(5).fill(false));
  });

  it("markOutliersは孤立点だけを-1にし、入力を変更しない", () => {
    const { vectors, labels, isOutlier } = plantedWithOutliers(2);
    const g = gramOf(vectors);
    const marked = markOutliers(labels.map((l) => Math.max(l, 0)), findIsolated(g));
    expect(marked.map((a) => a === -1)).toEqual(isOutlier);
    // 入力は変更しない
    const input = [0, 1, 2];
    expect(markOutliers(input, [false, true, false])).toEqual([0, -1, 2]);
    expect(input).toEqual([0, 1, 2]);
    expect(markOutliers([], [])).toEqual([]);
  });
});

describe("medoidOf", () => {
  it("他メンバーとの平均類似度が最大の点を返す(gramの行インデックス)", () => {
    // 点1が0と2の中間に位置する
    const unit = gramMatrix([[1, 0], [Math.SQRT1_2, Math.SQRT1_2], [0, 1]]);
    expect(medoidOf(unit, [0, 1, 2])).toBe(1);
  });

  it("membersの部分集合だけを対象にし、元の行インデックスを返す", () => {
    const unit = gramMatrix([[1, 0], [0, 1], [Math.SQRT1_2, Math.SQRT1_2], [0.99, 0.01]]);
    // メンバー{1,2,3}では2が1と3の両方に近い
    expect(medoidOf(unit, [1, 2, 3])).toBe(2);
  });

  it("空はundefined、1件はその点、同点は先頭", () => {
    const unit = gramMatrix([[1, 0], [1, 0], [0, 1]]);
    expect(medoidOf(unit, [])).toBeUndefined();
    expect(medoidOf(unit, [2])).toBe(2);
    expect(medoidOf(unit, [0, 1])).toBe(0);
  });
});

describe("similarityQuantiles", () => {
  it("上三角の分位点を返し、点が1つ以下ならNaN", () => {
    const g = gramMatrix([[1, 0], [0, 1], [-1, 0]]);
    const [p10, p50, p90] = similarityQuantiles(g);
    expect(p10).toBeLessThanOrEqual(p50);
    expect(p50).toBeLessThanOrEqual(p90);
    expect(similarityQuantiles([[1]]).every(Number.isNaN)).toBe(true);
  });
});
