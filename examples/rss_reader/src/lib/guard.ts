/**
 * sarashina3-guard の応答パーサ。
 * 公式出力形式:
 *   安全な入力:   "安全"
 *   有害な入力:   "有害\nT8" または "有害\nT8, T9"
 *
 * 公式形式から外れた応答は unknown とし、呼び出し側は fail-closed
 * (除外+警告)で扱うため、緩い前方一致判定は行わない。
 */

export type GuardVerdict = "safe" | "harmful" | "unknown";

export interface GuardResult {
  verdict: GuardVerdict;
  /** 有害カテゴリコード (例: ["T8", "T9"]) */
  categories: string[];
}

const CATEGORY_RE = /T\d{1,2}/g;

export function parseGuardVerdict(content: string): GuardResult {
  // 1行目が公式形式どおり「安全」「有害」のいずれかと完全一致する場合のみ判定とみなす。
  // 「安全ではありません」「有害です」等は unknown として誤判定を防ぐ。
  const firstLine = (content.split(/\r?\n/, 1)[0] ?? "").trim();

  if (firstLine === "有害") {
    const categories = Array.from(new Set(content.match(CATEGORY_RE) ?? []));
    return { verdict: "harmful", categories };
  }
  if (firstLine === "安全") {
    return { verdict: "safe", categories: [] };
  }
  return { verdict: "unknown", categories: [] };
}
