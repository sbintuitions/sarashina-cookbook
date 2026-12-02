/** Rerank APIは1リクエスト最大20ドキュメント */
export const RERANK_BATCH_SIZE = 20;
/** リランク用ドキュメントの文字数上限(queryとの合計8,000トークン制約の回避) */
export const RERANK_DOC_MAX_CHARS = 400;

export type RerankCall = (
  query: string,
  documents: string[]
) => Promise<Array<{ documentId: number; score: number }>>;

/** ドキュメントをバッチに分割する */
export function batchIndices(total: number, size = RERANK_BATCH_SIZE): number[][] {
  const batches: number[][] = [];
  for (let start = 0; start < total; start += size) {
    batches.push(
      Array.from({ length: Math.min(size, total - start) }, (_, i) => start + i)
    );
  }
  return batches;
}

/**
 * 20件超のドキュメントをバッチ化してリランクし、結果をマージする。
 * 戻り値は「元のインデックス → スコア」のMap。応答が欠けたインデックスは入らない。
 */
export async function rerankAll(
  query: string,
  documents: string[],
  call: RerankCall
): Promise<Map<number, number>> {
  const scores = new Map<number, number>();
  const batches = batchIndices(documents.length);
  await Promise.all(
    batches.map(async (batch) => {
      const docs = batch.map((i) => documents[i]);
      const result = await call(query, docs);
      const batchStart = batch[0];
      for (const row of result) {
        scores.set(batchStart + row.documentId, row.score);
      }
    })
  );
  return scores;
}

/**
 * スコアの降順でインデックスを並べ替える。
 * スコアがない(=応答が欠けた)ドキュメントは末尾に置き、
 * 同点・欠損間では元の順序を保つ。スコア自体は表示に使わない。
 */
export function orderIndicesByScore(scores: Map<number, number>, total: number): number[] {
  return Array.from({ length: total }, (_, i) => i).sort((a, b) => {
    const sa = scores.get(a);
    const sb = scores.get(b);
    if (sa !== undefined && sb !== undefined && sa !== sb) return sb - sa;
    if (sa !== undefined && sb === undefined) return -1;
    if (sa === undefined && sb !== undefined) return 1;
    return a - b;
  });
}
