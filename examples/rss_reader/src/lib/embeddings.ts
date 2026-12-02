import { embedText } from "./sarashina";
import { normalizeWhitespace, truncateByChars } from "./text";

/** 埋め込み入力の文字数上限(トークン上限の安全側マージン) */
const EMBEDDING_INPUT_MAX_CHARS = 1_000;

/**
 * クラスタリング用の埋め込みベクトルを取得する。
 * APIは1リクエスト1テキストのみ・非正規化ベクトルを返すため、
 * コサイン類似度はクラスタリング側(clustering.ts: 平均中心化後のGram行列)で計算する。
 */
export async function embedForClustering(apiKey: string, text: string): Promise<number[]> {
  const clipped = truncateByChars(normalizeWhitespace(text), EMBEDDING_INPUT_MAX_CHARS);
  if (!clipped) {
    throw new Error("埋め込み対象のテキストが空です。");
  }
  return embedText(apiKey, clipped);
}
