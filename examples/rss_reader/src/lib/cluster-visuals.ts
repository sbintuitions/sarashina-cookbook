/**
 * クラスタの命名と配色スロットの割り当て(追加のAPI呼び出しはしない)。
 */

/** カテゴリ配色のスロット数(CSSの--series-1〜--series-8に対応) */
export const COLOR_SLOTS = 8;
/** 「その他の話題」の色スロット(グレー) */
export const MISC_COLOR_INDEX = -1;
export const MISC_CLUSTER_NAME = "その他の話題";

/** 表記ゆれの吸収(全角/半角・英字の大文字小文字・前後空白) */
export function normalizeTopic(topic: string): string {
  return topic.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * c-TF-IDF(クラス単位のTF-IDF)で各クラスタの特徴語を求める。
 * 単純な頻度だと「日本」「政府」のような全体に多い語がどのクラスタの名前にもなってしまうため、
 * 「そのクラスタ内での出現率 × 全体での珍しさ」でスコア付けする。
 * - groups: クラスタごとのメンバーのトピック語リスト
 * - 2件以上のクラスタでは2件以上に出現する語を優先する(1記事だけの語で命名しない)
 * 戻り値はクラスタごとの特徴語(表示用の元表記、スコア降順、最大maxKeywords語)。
 */
export function clusterKeywords(groups: string[][][], maxKeywords = 5): string[][] {
  const totalDocs = groups.reduce((s, g) => s + g.length, 0);
  const docFreq = new Map<string, number>();
  const display = new Map<string, string>();
  for (const group of groups) {
    for (const topics of group) {
      for (const key of new Set(topics.map(normalizeTopic).filter(Boolean))) {
        docFreq.set(key, (docFreq.get(key) ?? 0) + 1);
      }
      for (const t of topics) {
        const key = normalizeTopic(t);
        if (key && !display.has(key)) display.set(key, t.trim());
      }
    }
  }
  return groups.map((group) => {
    const tf = new Map<string, number>();
    for (const topics of group) {
      for (const key of new Set(topics.map(normalizeTopic).filter(Boolean))) {
        tf.set(key, (tf.get(key) ?? 0) + 1);
      }
    }
    const minCount = group.length >= 2 ? 2 : 1;
    const scored = [...tf.entries()].map(([key, count]) => ({
      key,
      count,
      score: (count / Math.max(1, group.length)) * Math.log(1 + totalDocs / (docFreq.get(key) ?? 1)),
    }));
    const rank = (list: typeof scored) =>
      list.sort((a, b) => b.score - a.score || b.count - a.count || a.key.localeCompare(b.key));
    const preferred = rank(scored.filter((s) => s.count >= minCount));
    const rest = rank(scored.filter((s) => s.count < minCount));
    return [...preferred, ...rest].slice(0, maxKeywords).map((s) => display.get(s.key) ?? s.key);
  });
}

/**
 * 特徴語からクラスタ名(上位2語を「・」で連結)を決める。同じ粒度の中で名前が重複しないよう、
 * 既出の名前と衝突したら次の特徴語を使う。特徴語が無ければfallback(カテゴリ名など)を使う。
 */
export function nameClusters(keywords: string[][], fallbacks: string[]): string[] {
  const used = new Set<string>();
  return keywords.map((words, index) => {
    const candidates: string[] = [];
    if (words.length >= 2) candidates.push(`${words[0]}・${words[1]}`);
    for (let i = 2; i < words.length; i++) candidates.push(`${words[0]}・${words[i]}`);
    for (let i = 1; i < words.length; i++) candidates.push(`${words[i]}・${words[0]}`);
    if (words.length === 1) candidates.push(words[0]);
    candidates.push(fallbacks[index] || `クラスター${index + 1}`);
    let name = candidates.find((c) => !used.has(c)) ?? candidates[candidates.length - 1];
    if (used.has(name)) {
      let suffix = 2;
      while (used.has(`${name} (${suffix})`)) suffix++;
      name = `${name} (${suffix})`;
    }
    used.add(name);
    return name;
  });
}

/**
 * 基準となる粒度のクラスタ(サイズ降順に並んだ0..k-1)に色スロット0..k-1を割り当て、
 * 他の粒度のクラスタには「基準クラスタとのメンバー重なりが最大のもの」の色を優先して引き継ぐ。
 * 粒度を切り替えても同じ話題が同じ色のまま残る(色はエンティティに付き、順位には付かない)。
 * - baseAssignments / otherAssignments: 記事ごとのクラスタID(-1は「その他」)
 * - 戻り値: otherのクラスタID → 色スロット
 */
export function inheritColorSlots(
  baseAssignments: number[],
  baseSlots: Map<number, number>,
  otherAssignments: number[],
  otherClusterCount: number,
  /** falseなら引き継げなかったクラスタは割り当てずに返す(assignColorSlotsで埋める) */
  fillRemaining = true
): Map<number, number> {
  const overlaps: Array<{ other: number; base: number; count: number }> = [];
  const counts = new Map<string, number>();
  otherAssignments.forEach((o, i) => {
    const b = baseAssignments[i];
    if (o < 0 || b < 0) return;
    const key = `${o}:${b}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  for (const [key, count] of counts) {
    const [other, base] = key.split(":").map(Number);
    overlaps.push({ other, base, count });
  }
  overlaps.sort((a, b) => b.count - a.count || a.other - b.other || a.base - b.base);

  const result = new Map<number, number>();
  const usedSlots = new Set<number>();
  for (const { other, base } of overlaps) {
    const slot = baseSlots.get(base);
    if (slot === undefined || result.has(other) || usedSlots.has(slot)) continue;
    result.set(other, slot);
    usedSlots.add(slot);
  }
  if (!fillRemaining) return result;
  for (let c = 0; c < otherClusterCount; c++) {
    if (result.has(c)) continue;
    let slot = 0;
    while (usedSlots.has(slot) && slot < COLOR_SLOTS - 1) slot++;
    result.set(c, slot);
    usedSlots.add(slot);
  }
  return result;
}

/**
 * 色スロット間の見分けやすさ(0〜)。dataviz検証スクリプト(validate_palette.js --pairs all)で8色の全ペアを
 * ライト/ダーク両モードで実測し、min(CVD ΔE / 8, 通常色覚 ΔE / 15) の小さい方を取った値。
 * 1以上なら両モード・色覚多様性を含めて基準を満たす。8色すべてを同時に区別できる組み合わせは存在しない
 * (全ペアで通るのは最大4色程度)ため、画面上で近いクラスタ同士にだけ見分けやすい組を割り当てる。
 * スロット順: 0青 1橙 2青緑 3黄 4桃 5緑 6紫 7赤(globals.cssの--series-1〜8)
 */
export const SLOT_SEPARATION: readonly (readonly number[])[] = [
  [0, 2.22, 1.29, 2.13, 1.64, 1.95, 0.17, 2.05],
  [2.22, 0, 1.57, 0.44, 0.93, 0.4, 1.84, 0.43],
  [1.29, 1.57, 0, 1.39, 0.05, 0.77, 1.58, 0.97],
  [2.13, 0.44, 1.39, 0, 1.37, 0.36, 1.89, 0.89],
  [1.64, 0.93, 0.05, 1.37, 0, 1.26, 1.34, 0.55],
  [1.95, 0.4, 0.77, 0.36, 1.26, 0, 2.3, 0.59],
  [0.17, 1.84, 1.58, 1.89, 1.34, 2.3, 0, 1.55],
  [2.05, 0.43, 0.97, 0.89, 0.55, 0.59, 1.55, 0],
];

export interface ClusterCentroid {
  id: number;
  x: number;
  y: number;
}

/**
 * 地図の塗り分けと同じ考え方で、2次元配置上で近いクラスタ同士に見分けやすい色の組を割り当てる。
 * コスト = Σ 近さの重み(i,j) × max(0, 1 - 見分けやすさ(slot_i, slot_j)) を全探索で最小化する
 * (クラスタは最大8なので最大 8! = 40320 通り)。重みは重心間距離のガウス関数で、
 * 尺度は「各クラスタから最も近いクラスタまでの距離」の中央値。
 * fixedに入っているクラスタ(粒度間で引き継いだ色)はそのまま固定し、残りだけを未使用スロットから選ぶ。
 * 同コストなら辞書順で最初の割当(決定的)。
 */
export function assignColorSlots(
  centroids: ClusterCentroid[],
  fixed: Map<number, number> = new Map()
): Map<number, number> {
  const result = new Map<number, number>();
  const usable = centroids.filter((c) => !fixed.has(c.id) || (fixed.get(c.id)! >= 0 && fixed.get(c.id)! < COLOR_SLOTS));
  for (const c of usable) if (fixed.has(c.id)) result.set(c.id, fixed.get(c.id)!);
  const free = usable.filter((c) => !fixed.has(c.id));
  const freeSlots = [...Array(COLOR_SLOTS).keys()].filter((s) => ![...result.values()].includes(s));
  if (free.length === 0) return result;

  const all = [...usable];
  const n = all.length;
  const dist = (a: ClusterCentroid, b: ClusterCentroid) => Math.hypot(a.x - b.x, a.y - b.y);
  const nearest = all.map((a) => Math.min(...all.filter((b) => b !== a).map((b) => dist(a, b))));
  const finite = nearest.filter(Number.isFinite).sort((a, b) => a - b);
  const scale = finite.length > 0 ? Math.max(finite[Math.floor(finite.length / 2)], 1e-6) : 1;
  const weight = all.map((a) => all.map((b) => (a === b ? 0 : Math.exp(-((dist(a, b) / scale) ** 2)))));
  const index = new Map(all.map((c, i) => [c.id, i]));
  const slotOf = new Array<number>(n).fill(-1);
  for (const [id, slot] of result) slotOf[index.get(id)!] = slot;

  const pairCost = (i: number, j: number) =>
    weight[i][j] * Math.max(0, 1 - SLOT_SEPARATION[slotOf[i]][slotOf[j]]);
  let bestCost = Infinity;
  let best: number[] = [];
  const freeIdx = free.map((c) => index.get(c.id)!);
  const used = new Set<number>();
  // 深さ優先の全探索(部分コストで枝刈り)
  const search = (depth: number, cost: number) => {
    if (cost >= bestCost - 1e-12) return;
    if (depth === freeIdx.length) {
      bestCost = cost;
      best = freeIdx.map((i) => slotOf[i]);
      return;
    }
    const i = freeIdx[depth];
    for (const slot of freeSlots) {
      if (used.has(slot)) continue;
      used.add(slot);
      slotOf[i] = slot;
      let add = 0;
      for (let j = 0; j < n; j++) if (j !== i && slotOf[j] >= 0) add += pairCost(i, j);
      search(depth + 1, cost + add);
      slotOf[i] = -1;
      used.delete(slot);
    }
  };
  search(0, 0);
  free.forEach((c, k) => result.set(c.id, best[k] ?? freeSlots[k % freeSlots.length]));
  return result;
}
