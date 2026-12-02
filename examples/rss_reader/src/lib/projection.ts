/**
 * クラスタリング用埋め込みの2次元配置(PCA / t-SNE)。
 * 記事数は最大100なので、Gram行列(n×n)の固有ベクトルをpower iterationで求める
 * 小さな純TypeScript実装で十分。外部の数値計算ライブラリには依存しない。
 * 同じ入力には常に同じ座標を返す(決定的)。どのような入力でもNaNや例外を出さない。
 */

export interface Point2D {
  x: number;
  y: number;
}

/** 座標の丸め桁数(十分な精度を残しつつ応答サイズを小さく保つ) */
const ROUND_DIGITS = 4;

/**
 * 埋め込みベクトル群をPCAで2次元へ投影する。
 * 入力は生の埋め込み(非正規化でもよい。内部でL2正規化する)。
 * 出力は重心を原点とし、共通スケールで[-1, 1]に正規化した座標。要素数は入力と同じ。
 */
export function projectTo2D(vectors: number[][]): Point2D[] {
  const n = vectors.length;
  if (n === 0) return [];
  if (n === 1) return [{ x: 0, y: 0 }];
  const points = vectors.map(l2NormalizeFinite);
  const gram: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => dot(points[i], points[j]))
  );
  return normalizeToUnitBox(pcaFromGram(gram));
}

/**
 * Gram行列(内積行列)からPCAの2次元座標を求める(カーネルPCA)。
 * 二重中心化 HGH が「平均を引いた点同士の内積」になることを利用する。
 * 座標は未正規化(第1主成分の分散が最大)。
 */
export function pcaFromGram(gram: number[][]): Point2D[] {
  const n = gram.length;
  if (n === 0) return [];
  if (n === 1) return [{ x: 0, y: 0 }];
  const centered = doubleCenter(gram);
  if (centered.every((row) => row.every((v) => Math.abs(v) < 1e-12))) {
    return centered.map(() => ({ x: 0, y: 0 }));
  }

  const u1 = leadingEigenvector(centered, n, 0);
  const lambda1 = Math.max(rayleigh(centered, u1), 0);
  // 第一成分を差し引いて残りの行列を作り、直交する第二成分を求める(deflation)
  const deflated = centered.map((row, i) => row.map((g, j) => g - lambda1 * u1[i] * u1[j]));
  const u2 = leadingEigenvector(deflated, n, 1);
  // 数値誤差で直交が崩れた場合に備えてGram-Schmidtで補正
  const proj = dot(u2, u1);
  const u2Ortho = u2.map((v, i) => v - proj * u1[i]);
  const u2Norm = normOf(u2Ortho);
  const second = u2Norm > 1e-9 ? u2Ortho.map((v) => v / u2Norm) : u2;
  const lambda2 = Math.max(rayleigh(deflated, second), 0);

  // Gram行列の固有ベクトル g は、点iのPC座標が sqrt(λ)·g_i に対応することを意味する
  const s1 = Math.sqrt(lambda1);
  const s2 = Math.sqrt(lambda2);
  return u1.map((g, i) => ({ x: s1 * g, y: s2 * second[i] }));
}

/** 行・列の平均を引く(H G H, H = I - 11^T/n) */
function doubleCenter(gram: number[][]): number[][] {
  const n = gram.length;
  const rowMean = gram.map((row) => row.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0) / n);
  const total = rowMean.reduce((a, b) => a + b, 0) / n;
  return gram.map((row, i) =>
    row.map((g, j) => (Number.isFinite(g) ? g : 0) - rowMean[i] - rowMean[j] + total)
  );
}

/** 両軸共通の最大絶対値で割って[-1, 1]へ収める(縦横比を保つ)。中心は重心 */
export function normalizeToUnitBox(raw: Point2D[]): Point2D[] {
  if (raw.length === 0) return [];
  const mx = raw.reduce((s, p) => s + p.x, 0) / raw.length;
  const my = raw.reduce((s, p) => s + p.y, 0) / raw.length;
  const shifted = raw.map((p) => ({ x: p.x - mx, y: p.y - my }));
  const maxAbs = Math.max(...shifted.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))));
  const scale = Number.isFinite(maxAbs) && maxAbs > 1e-9 ? 1 / maxAbs : 1;
  return shifted.map((p) => ({ x: round(p.x * scale), y: round(p.y * scale) }));
}

/** t-SNEを使う最小件数(これ未満はPCAで十分かつt-SNEが不安定) */
export const TSNE_MIN_POINTS = 6;

export interface LayoutResult {
  points: Point2D[];
  method: "tsne" | "pca";
}

/**
 * コサイン類似度のGram行列から、マップ用の2次元配置を求める。
 * 記事数が少なければPCA、そうでなければPCA初期化のt-SNE(決定的)。
 * t-SNEは「近い記事同士が近くに集まる」局所構造を保つため、PCAより話題のまとまりが見えやすい。
 * 一方、離れたクラスタ同士の距離や軸には意味がない。出力は[-1, 1]に正規化済み。
 */
export function layout2D(gram: number[][]): LayoutResult {
  const n = gram.length;
  const pca = pcaFromGram(gram);
  if (n < TSNE_MIN_POINTS) return { points: normalizeToUnitBox(pca), method: "pca" };
  return { points: normalizeToUnitBox(tsne(gram, pca)), method: "tsne" };
}

/**
 * 正確計算版のt-SNE(n≤100なのでBarnes-Hut近似は不要)。
 * 単位ベクトルの二乗ユークリッド距離 ||a-b||^2 = 2 - 2cos を使う。
 * 初期値はPCA座標を標準偏差1e-4に縮小したもの(scikit-learnのinit="pca"と同じ考え方)で、
 * 乱数を使わないため同じ入力には常に同じ配置を返す。
 */
export function tsne(
  gram: number[][],
  init: Point2D[],
  options: { perplexity?: number; iterations?: number } = {}
): Point2D[] {
  const n = gram.length;
  const perplexity = options.perplexity ?? Math.max(2, Math.min(30, (n - 1) / 3));
  const iterations = options.iterations ?? 1000;
  const exaggerationIters = 250;
  const exaggeration = 12;
  const learningRate = Math.max(n / exaggeration / 4, 50);

  // --- 入力空間の同時確率P ---
  const dist2 = gram.map((row, i) => row.map((g, j) => (i === j ? 0 : Math.max(0, 2 - 2 * (Number.isFinite(g) ? g : 0)))));
  const cond = dist2.map((row, i) => conditionalProbabilities(row, i, perplexity));
  const P: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      P[i][j] = Math.max((cond[i][j] + cond[j][i]) / (2 * n), 1e-12);
    }
    P[i][i] = 0;
  }

  // --- 初期配置(PCAを標準偏差1e-4へ縮小) ---
  const sdx = Math.sqrt(init.reduce((s, p) => s + p.x * p.x, 0) / n) || 1;
  const Y = init.map((p, i) => {
    const x = (p.x / sdx) * 1e-4;
    const y = (p.y / sdx) * 1e-4;
    // 完全に重なる点を決定的にずらす(勾配ゼロで動けなくなるのを防ぐ)
    return [x + ((i % 7) - 3) * 1e-7, y + (((i * 3) % 5) - 2) * 1e-7];
  });
  const update = Y.map(() => [0, 0]);
  const gains = Y.map(() => [1, 1]);
  const num: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  for (let iter = 0; iter < iterations; iter++) {
    const exag = iter < exaggerationIters ? exaggeration : 1;
    const momentum = iter < exaggerationIters ? 0.5 : 0.8;
    // Student-t カーネル
    let sumQ = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = Y[i][0] - Y[j][0];
        const dy = Y[i][1] - Y[j][1];
        const q = 1 / (1 + dx * dx + dy * dy);
        num[i][j] = q;
        num[j][i] = q;
        sumQ += 2 * q;
      }
    }
    sumQ = Math.max(sumQ, 1e-12);
    // 全点の勾配を同じ配置から計算してから一括更新する(逐次更新は誤差が連鎖して発散する)
    const grads = Y.map((yi, i) => {
      let gx = 0;
      let gy = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const mult = (exag * P[i][j] - num[i][j] / sumQ) * num[i][j];
        gx += mult * (yi[0] - Y[j][0]);
        gy += mult * (yi[1] - Y[j][1]);
      }
      return [4 * gx, 4 * gy];
    });
    for (let i = 0; i < n; i++) {
      for (let d = 0; d < 2; d++) {
        const grad = grads[i][d];
        // delta-bar-delta: 勾配と直前の更新が逆向き(同じ方向へ進み続けている)なら加速、そうでなければ減速
        gains[i][d] = grad * update[i][d] < 0 ? gains[i][d] + 0.2 : Math.max(gains[i][d] * 0.8, 0.01);
        update[i][d] = momentum * update[i][d] - learningRate * gains[i][d] * grad;
        Y[i][d] += update[i][d];
      }
    }
    // 重心を原点に保つ
    const mx = Y.reduce((s, p) => s + p[0], 0) / n;
    const my = Y.reduce((s, p) => s + p[1], 0) / n;
    for (const p of Y) {
      p[0] -= mx;
      p[1] -= my;
    }
  }
  return Y.map(([x, y]) => ({ x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 }));
}

/** 点iの条件付き確率 p_{j|i}。エントロピーがlog(perplexity)になるよう精度βを二分探索する */
function conditionalProbabilities(row: number[], i: number, perplexity: number): number[] {
  const n = row.length;
  const target = Math.log(perplexity);
  let beta = 1;
  let lo = -Infinity;
  let hi = Infinity;
  let probs = new Array<number>(n).fill(0);
  for (let step = 0; step < 64; step++) {
    let sum = 0;
    for (let j = 0; j < n; j++) {
      probs[j] = j === i ? 0 : Math.exp(-row[j] * beta);
      sum += probs[j];
    }
    if (sum <= 1e-300) {
      // βが大きすぎて全て0になった
      hi = beta;
      beta = Number.isFinite(lo) ? (beta + lo) / 2 : beta / 2;
      continue;
    }
    let entropy = 0;
    for (let j = 0; j < n; j++) {
      const p = probs[j] / sum;
      probs[j] = p;
      if (p > 1e-300) entropy -= p * Math.log(p);
    }
    const diff = entropy - target;
    if (Math.abs(diff) < 1e-5) break;
    if (diff > 0) {
      lo = beta;
      beta = Number.isFinite(hi) ? (beta + hi) / 2 : beta * 2;
    } else {
      hi = beta;
      beta = Number.isFinite(lo) ? (beta + lo) / 2 : beta / 2;
    }
  }
  const total = probs.reduce((a, b) => a + b, 0);
  if (!(total > 0)) {
    // 全点が等距離などで確率が求まらない場合は一様分布
    return row.map((_, j) => (j === i ? 0 : 1 / (n - 1)));
  }
  return probs.map((p) => p / total);
}

/**
 * 対称行列の最大固有値に対応する固有ベクトルをpower iterationで求める。
 * 初期ベクトルを成分ごとに異なる決定的値にする(全て同一だと対称な入力で
 * 固有ベクトルと直交し収束しないため)。ゼロ行列なら任意の単位ベクトルを返す。
 */
function leadingEigenvector(matrix: number[][], n: number, seed: number): number[] {
  let v = initVector(n, seed);
  for (let iter = 0; iter < 200; iter++) {
    const w = matrixVector(matrix, v);
    const norm = normOf(w);
    if (norm < 1e-12) {
      // vがほぼ零空間にいる。別の決定的ベクトルでやり直す
      const next = initVector(n, seed + iter + 1);
      const nextNorm = normOf(matrixVector(matrix, next));
      if (nextNorm < 1e-12) break; // ゼロ行列 → 現在の単位ベクトルでよい
      v = next;
      continue;
    }
    v = w.map((x) => x / norm);
  }
  // 符号を固定(絶対値最大成分が非負)して決定性を強める
  const pivot = v.reduce((best, x, i) => (Math.abs(x) > Math.abs(v[best]) ? i : best), 0);
  if (v[pivot] < 0) v = v.map((x) => -x);
  return v;
}

/** 成分がすべて異なる決定的ベクトル(ハッシュでばらけさせる) */
function initVector(n: number, seed: number): number[] {
  const v = Array.from({ length: n }, (_, i) => {
    let h = (i + 1) * 2654435761 + (seed + 1) * 40503;
    h = (h ^ (h >>> 13)) * 1274126177;
    return ((h ^ (h >>> 16)) & 0xffff) / 0xffff - 0.5;
  });
  const norm = normOf(v);
  return norm > 1e-12 ? v.map((x) => x / norm) : v.map((_, i) => (i === 0 ? 1 : 0));
}

function matrixVector(matrix: number[][], v: number[]): number[] {
  return matrix.map((row) => dot(row, v));
}

/** Rayleigh商 v^T M v(対称行列なら最大固有値の推定値) */
function rayleigh(matrix: number[][], v: number[]): number {
  const mv = matrixVector(matrix, v);
  return dot(v, mv);
}

function dot(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const av = Number.isFinite(a[i]) ? a[i] : 0;
    const bv = Number.isFinite(b[i]) ? b[i] : 0;
    sum += av * bv;
  }
  return sum;
}

function normOf(v: number[]): number {
  return Math.sqrt(dot(v, v));
}

/** L2正規化。非有限成分は0に置き換え、ゼロベクトルはNaNにしない */
function l2NormalizeFinite(vector: number[]): number[] {
  const clean = vector.map((v) => (Number.isFinite(v) ? v : 0));
  const norm = normOf(clean);
  if (norm === 0) return clean;
  return clean.map((v) => v / norm);
}

function round(value: number): number {
  const factor = 10 ** ROUND_DIGITS;
  const r = Math.round(value * factor) / factor;
  // 丸め後も非有限値は絶対に返さない
  return Number.isFinite(r) ? r : 0;
}
