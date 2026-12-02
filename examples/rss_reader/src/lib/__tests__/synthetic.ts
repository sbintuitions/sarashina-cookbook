import { seededRandom } from "../clustering";

export interface SyntheticData {
  vectors: number[][];
  /** 各点が属する真のトピック */
  labels: number[];
}

/**
 * 話題ごとに別の軸方向へ偏った点群を作る(全点に共通の大きなバイアスを足して異方性を再現する)。
 * 同じシードなら同じデータになる。
 */
export function plantedClusters(options: {
  topics: number;
  perTopic: number;
  dim: number;
  bias?: number;
  noise?: number;
  seed?: number;
}): SyntheticData {
  const { topics, perTopic, dim, bias = 6, noise = 0.15, seed = 1 } = options;
  const rand = seededRandom(seed);
  const vectors: number[][] = [];
  const labels: number[] = [];
  for (let i = 0; i < perTopic; i++) {
    for (let t = 0; t < topics; t++) {
      const v = new Array<number>(dim).fill(0);
      v[0] = bias; // 共通バイアス(第0軸は話題の軸に使わない)
      v[1 + t] += 1;
      for (let d = 1; d < dim; d++) v[d] += (rand() - 0.5) * 2 * noise;
      vectors.push(v);
      labels.push(t);
    }
  }
  return { vectors, labels };
}

/** 2つの割当が(ラベルの付け替えを除いて)同じ分割か */
export function samePartition(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const ab = new Map<number, number>();
  const ba = new Map<number, number>();
  for (let i = 0; i < a.length; i++) {
    if (ab.has(a[i]) && ab.get(a[i]) !== b[i]) return false;
    if (ba.has(b[i]) && ba.get(b[i]) !== a[i]) return false;
    ab.set(a[i], b[i]);
    ba.set(b[i], a[i]);
  }
  return true;
}
