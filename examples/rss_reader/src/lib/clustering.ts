/**
 * 埋め込みベクトルの決定的クラスタリング。
 *
 * 1. 平均中心化: 文埋め込みは全ベクトルが似た方向に偏る(異方性)ため、コサイン類似度が
 *    一様に高く出て話題の差が埋もれる。全記事の平均を引いてから再正規化して差を際立たせる
 * 2. Gram行列上の球面k-means: 中心化済み単位ベクトルの内積行列(n×n)だけで反復できるため、
 *    1536次元のまま何十回も初期化をやり直しても軽い(n≤100)
 * 3. シルエット係数によるkの自動選択: k=2〜kMaxの候補を比較し、最もまとまりと分離の良いkを選ぶ。
 *    固定の類似度閾値は埋め込みモデルの類似度分布に強く依存するため使わない
 *
 * 乱数はシード固定のPRNGのみを使い、同じ入力には常に同じ結果を返す。
 */

import type { ClusterGranularity } from "./types";

/** k-means++初期化のやり直し回数(最良の目的関数値を採用) */
const KMEANS_RESTARTS = 12;
const KMEANS_MAX_ITER = 50;
/** 「その他」を除くクラスタ数の上限(カテゴリ配色の8色に合わせる) */
export const MAX_CLUSTERS = 8;
/** 1クラスタあたりの最小平均件数。これ未満になるkは候補にしない */
const MIN_MEAN_CLUSTER_SIZE = 3;
/** この件数未満のクラスタは「その他の話題」にまとめる */
export const MIN_CLUSTER_SIZE = 2;

/** L2正規化。ゼロベクトル・非有限成分はNaNにせず0として扱う */
export function l2Normalize(vector: number[]): number[] {
  const clean = vector.map((v) => (Number.isFinite(v) ? v : 0));
  let sum = 0;
  for (const v of clean) sum += v * v;
  const norm = Math.sqrt(sum);
  if (norm === 0) return clean;
  return clean.map((v) => v / norm);
}

export function dot(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** 各ベクトルをL2正規化 → 平均を引く → 再びL2正規化する(異方性の補正) */
export function centeredUnitVectors(vectors: number[][]): number[][] {
  if (vectors.length === 0) return [];
  const unit = vectors.map(l2Normalize);
  const dim = unit[0].length;
  const mean = new Array<number>(dim).fill(0);
  for (const u of unit) for (let d = 0; d < dim; d++) mean[d] += u[d] / unit.length;
  return unit.map((u) => l2Normalize(u.map((v, d) => v - mean[d])));
}

/** 単位ベクトル群のGram行列(コサイン類似度行列) */
export function gramMatrix(unit: number[][]): number[][] {
  const n = unit.length;
  const g: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    g[i][i] = dot(unit[i], unit[i]);
    for (let j = i + 1; j < n; j++) {
      const v = dot(unit[i], unit[j]);
      g[i][j] = v;
      g[j][i] = v;
    }
  }
  return g;
}

/** シード固定の32bit PRNG(mulberry32) */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface KMeansResult {
  /** 各点のクラスタID(0〜k-1。最初の登場順で採番) */
  assignments: number[];
  /** 目的関数(各点と所属セントロイドのコサイン類似度の総和)。大きいほど良い */
  objective: number;
}

/**
 * Gram行列上の球面k-means。セントロイド c = normalize(Σ_{j∈C} x_j) との類似度は
 * Σ_{j∈C} G_ij / sqrt(Σ_{j,l∈C} G_jl) で計算できるため、元ベクトルを使わない。
 * k-means++(シード固定)で初期化し、restarts回のうち目的関数が最大の結果を返す。
 */
export function sphericalKMeansGram(
  gram: number[][],
  k: number,
  restarts = KMEANS_RESTARTS,
  maxIter = KMEANS_MAX_ITER
): KMeansResult {
  const n = gram.length;
  if (n === 0) return { assignments: [], objective: 0 };
  k = Math.max(1, Math.min(k, n));
  let best: KMeansResult | null = null;
  for (let r = 0; r < restarts; r++) {
    const result = runKMeans(gram, k, seededRandom(0x9e3779b9 ^ (r * 7919 + k * 104729)), maxIter);
    if (!best || result.objective > best.objective + 1e-12) best = result;
    if (k === 1) break;
  }
  return { assignments: renumber(best!.assignments), objective: best!.objective };
}

function runKMeans(gram: number[][], k: number, rand: () => number, maxIter: number): KMeansResult {
  const n = gram.length;
  // --- k-means++ 初期化(中心は実データ点) ---
  const centers: number[] = [Math.floor(rand() * n)];
  const bestSim = gram[centers[0]].slice();
  while (centers.length < k) {
    const weights = bestSim.map((s) => Math.max(0, 1 - s) ** 2);
    const total = weights.reduce((a, b) => a + b, 0);
    let next = -1;
    if (total > 1e-12) {
      let target = rand() * total;
      for (let i = 0; i < n; i++) {
        target -= weights[i];
        if (target <= 0 && !centers.includes(i)) {
          next = i;
          break;
        }
      }
    }
    if (next < 0) next = [...Array(n).keys()].find((i) => !centers.includes(i)) ?? 0;
    centers.push(next);
    for (let i = 0; i < n; i++) bestSim[i] = Math.max(bestSim[i], gram[i][next]);
  }
  let assignments = gram.map((row) => {
    let bestC = 0;
    for (let c = 1; c < k; c++) if (row[centers[c]] > row[centers[bestC]]) bestC = c;
    return bestC;
  });

  // --- Lloyd反復(Gram行列のみ) ---
  let objective = -Infinity;
  for (let iter = 0; iter < maxIter; iter++) {
    const { sims } = clusterSimilarities(gram, assignments, k);
    const next = sims.map((row) => argmax(row));
    fixEmptyClusters(next, sims, k);
    const changed = next.some((a, i) => a !== assignments[i]);
    assignments = next;
    if (!changed) break;
  }
  const { sims } = clusterSimilarities(gram, assignments, k);
  objective = assignments.reduce((s, c, i) => s + sims[i][c], 0);
  return { assignments, objective };
}

/** 各点と各クラスタのセントロイドとのコサイン類似度(n×k) */
function clusterSimilarities(gram: number[][], assignments: number[], k: number): { sims: number[][] } {
  const n = gram.length;
  // rowSum[i][c] = Σ_{j∈C} G_ij
  const rowSum: number[][] = Array.from({ length: n }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < n; i++) {
    const row = gram[i];
    const rs = rowSum[i];
    for (let j = 0; j < n; j++) rs[assignments[j]] += row[j];
  }
  // norm2[c] = Σ_{j,l∈C} G_jl = Σ_{j∈C} rowSum[j][c]
  const norm2 = new Array<number>(k).fill(0);
  for (let j = 0; j < n; j++) norm2[assignments[j]] += rowSum[j][assignments[j]];
  const inv = norm2.map((v) => (v > 1e-12 ? 1 / Math.sqrt(v) : 0));
  return { sims: rowSum.map((rs) => rs.map((v, c) => v * inv[c])) };
}

/** 空クラスタには、他の2件以上のクラスタから所属セントロイドとの類似度が最も低い点を移す */
function fixEmptyClusters(assignments: number[], sims: number[][], k: number): void {
  const counts = new Array<number>(k).fill(0);
  for (const a of assignments) counts[a]++;
  for (let c = 0; c < k; c++) {
    if (counts[c] > 0) continue;
    let worst = -1;
    let worstSim = Infinity;
    for (let i = 0; i < assignments.length; i++) {
      const s = sims[i][assignments[i]];
      if (counts[assignments[i]] > 1 && s < worstSim) {
        worstSim = s;
        worst = i;
      }
    }
    if (worst < 0) return;
    counts[assignments[worst]]--;
    assignments[worst] = c;
    counts[c]++;
  }
}

function argmax(row: number[]): number {
  let best = 0;
  for (let i = 1; i < row.length; i++) if (row[i] > row[best]) best = i;
  return best;
}

/** IDを最初の登場順に振り直す(決定的なID付与) */
function renumber(assignments: number[]): number[] {
  const remap = new Map<number, number>();
  return assignments.map((a) => {
    if (!remap.has(a)) remap.set(a, remap.size);
    return remap.get(a)!;
  });
}

/**
 * 点ごとのシルエット係数(コサイン距離 1 - G_ij)。s_i = (b - a) / max(a, b)。
 * a: 同じクラスタの他の点との平均距離、b: 最も近い他クラスタの点との平均距離。
 * 1件だけのクラスタに属する点は0。クラスタが1つ以下なら全点0。
 */
export function pointSilhouettes(gram: number[][], assignments: number[]): number[] {
  const n = gram.length;
  const sizes = new Map<number, number>();
  for (const a of assignments) sizes.set(a, (sizes.get(a) ?? 0) + 1);
  if (sizes.size < 2) return new Array<number>(n).fill(0);
  const out = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const own = assignments[i];
    if ((sizes.get(own) ?? 0) <= 1) continue;
    const sums = new Map<number, number>();
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      sums.set(assignments[j], (sums.get(assignments[j]) ?? 0) + (1 - gram[i][j]));
    }
    const a = sums.get(own)! / (sizes.get(own)! - 1);
    let b = Infinity;
    for (const [c, s] of sums) if (c !== own) b = Math.min(b, s / sizes.get(c)!);
    const denom = Math.max(a, b);
    out[i] = denom > 0 ? (b - a) / denom : 0;
  }
  return out;
}

/**
 * 平均シルエット係数。1件だけのクラスタに属する点は0として数える。
 * クラスタが1つ以下なら計算できないためnullを返す。
 */
export function silhouetteScore(gram: number[][], assignments: number[]): number | null {
  const n = gram.length;
  if (n < 2 || new Set(assignments).size < 2) return null;
  return pointSilhouettes(gram, assignments).reduce((a, b) => a + b, 0) / n;
}

/** 外れ値判定: 最近傍との類似度が、全記事の最近傍類似度の中央値のこの割合未満なら孤立点 */
const ISOLATION_RATIO = 0.5;

/**
 * どの記事とも似ていない孤立点を検出する(戻り値: 各点が孤立点か)。
 * k-meansは全点をどこかへ割り当てるため、孤立した記事がクラスタに混ざって領域や代表記事を歪める。
 * 判定は「最も近い他の記事とのコサイン類似度が、全記事の最近傍類似度の中央値の半分未満」。
 * - 比率なので埋め込みモデルの類似度スケールに依存しない
 * - 最近傍だけを見るため、粗い粒度で2つの話題が合流したクラスタのメンバーを誤って外さない
 *   (クラスタ中心との距離で判定すると合流したクラスタの片側が丸ごと外れた)
 * - 粒度に依存しないので、どの粒度でも同じ記事が「その他の話題」に入る
 * - 点ごとのシルエット係数<0は使わない(境界が曖昧な文章埋め込みでは2〜4割が該当してしまう)
 */
export function findIsolated(gram: number[][]): boolean[] {
  const n = gram.length;
  if (n < 4) return new Array<boolean>(n).fill(false);
  const nn = gram.map((row, i) => {
    let best = -Infinity;
    for (let j = 0; j < n; j++) if (j !== i && row[j] > best) best = row[j];
    return best;
  });
  const sorted = [...nn].sort((a, b) => a - b);
  const median = sorted[Math.floor(n / 2)];
  if (!(median > 0)) return new Array<boolean>(n).fill(false);
  return nn.map((v) => v < median * ISOLATION_RATIO);
}

/** 孤立点を-1(「その他」)にした割当を返す */
export function markOutliers(assignments: number[], isolated: boolean[]): number[] {
  return assignments.map((a, i) => (isolated[i] ? -1 : a));
}

export interface ClusterCandidate {
  k: number;
  assignments: number[];
  silhouette: number | null;
}

/** 記事数nで比較するkの上限(平均3件/クラスタ以上、かつ8色以内) */
export function maxClusterCount(n: number): number {
  return Math.max(1, Math.min(MAX_CLUSTERS, Math.floor(n / MIN_MEAN_CLUSTER_SIZE)));
}

/** k=2〜maxClusterCount(n)の各候補でk-meansを実行し、シルエット係数を添えて返す */
export function clusterCandidates(gram: number[][]): ClusterCandidate[] {
  const n = gram.length;
  const kMax = maxClusterCount(n);
  if (n === 0) return [];
  if (kMax < 2) return [{ k: 1, assignments: new Array<number>(n).fill(0), silhouette: null }];
  const candidates: ClusterCandidate[] = [];
  for (let k = 2; k <= kMax; k++) {
    const { assignments } = sphericalKMeansGram(gram, k);
    candidates.push({ k, assignments, silhouette: silhouetteScore(gram, assignments) });
  }
  return candidates;
}

/**
 * 候補から3つの粒度を選ぶ。
 * - standard: シルエット係数が最大のk(同点なら小さいk)
 * - coarse: standardより小さいkの中で最良。無ければstandardと同じ
 * - fine: standardより大きいkの中で最良。無ければstandardと同じ
 * 「粗い/細かい」も恣意的な閾値ではなく、その範囲で最もまとまりの良い分け方になる。
 */
export function pickGranularities(candidates: ClusterCandidate[]): Record<ClusterGranularity, ClusterCandidate> {
  if (candidates.length === 0) throw new Error("クラスタ候補がありません。");
  const score = (c: ClusterCandidate) => c.silhouette ?? -Infinity;
  const bestOf = (list: ClusterCandidate[]) =>
    list.reduce<ClusterCandidate | null>((best, c) => (!best || score(c) > score(best) + 1e-12 ? c : best), null);
  const standard = bestOf(candidates)!;
  return {
    standard,
    coarse: bestOf(candidates.filter((c) => c.k < standard.k)) ?? standard,
    fine: bestOf(candidates.filter((c) => c.k > standard.k)) ?? standard,
  };
}

/**
 * minSize件未満のクラスタを「その他」(ID = -1)へまとめ(入力で既に-1の点はそのまま)、残りをサイズ降順(同数なら初出順)で
 * 0から採番し直す。戻り値のassignmentsで-1は「その他」を表す。
 */
export function foldSmallClusters(
  assignments: number[],
  minSize = MIN_CLUSTER_SIZE
): { assignments: number[]; clusterCount: number } {
  const sizes = new Map<number, number>();
  const firstSeen = new Map<number, number>();
  assignments.forEach((a, i) => {
    if (a < 0) return; // 既に「その他」(外れ値)
    sizes.set(a, (sizes.get(a) ?? 0) + 1);
    if (!firstSeen.has(a)) firstSeen.set(a, i);
  });
  const kept = [...sizes.entries()]
    .filter(([, size]) => size >= minSize)
    .sort((a, b) => b[1] - a[1] || firstSeen.get(a[0])! - firstSeen.get(b[0])!)
    .map(([id]) => id);
  const remap = new Map(kept.map((id, index) => [id, index]));
  return { assignments: assignments.map((a) => remap.get(a) ?? -1), clusterCount: kept.length };
}

/**
 * Gram行列上でのメドイド(他メンバーとの平均類似度が最大の点)。membersはgramの行インデックス。
 * タイ時は先頭(決定的)。空ならundefined。
 */
export function medoidOf(gram: number[][], members: number[]): number | undefined {
  if (members.length === 0) return undefined;
  if (members.length === 1) return members[0];
  let best = members[0];
  let bestScore = -Infinity;
  for (const a of members) {
    let sum = 0;
    for (const b of members) if (a !== b) sum += gram[a][b];
    if (sum > bestScore + 1e-12) {
      bestScore = sum;
      best = a;
    }
  }
  return best;
}

/** 類似度の分布(開発時の診断用): 上三角の分位点 */
export function similarityQuantiles(gram: number[][], qs: number[] = [0.1, 0.5, 0.9]): number[] {
  const sims: number[] = [];
  for (let i = 0; i < gram.length; i++) for (let j = i + 1; j < gram.length; j++) sims.push(gram[i][j]);
  if (sims.length === 0) return qs.map(() => NaN);
  sims.sort((a, b) => a - b);
  return qs.map((q) => sims[Math.min(sims.length - 1, Math.floor(q * (sims.length - 1)))]);
}
