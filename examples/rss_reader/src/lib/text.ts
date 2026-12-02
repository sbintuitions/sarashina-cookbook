/**
 * テキスト処理: HTML除去・文字数切り詰め・言語推定など。
 * すべてのコードポイント単位で動作する純関数として実装する。
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  enspace: " ",
  emsp: " ",
  thinsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  middot: "・",
  yen: "¥",
  times: "×",
  deg: "°",
  copy: "©",
  reg: "®",
  trade: "™",
};

/** HTML実体参照(数値/名前)をデコードする */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      // サロゲートペア単体など不正なコードポイントは元のまま残す
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/** フィード本文からHTMLタグを除去し、単一スペース区切りのプレーンテキストにする */
export function stripHtml(html: string): string {
  const withoutTags = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, " ")
    .replace(/<[^>]*>/g, " ");
  return normalizeWhitespace(decodeEntities(withoutTags));
}

/** 連続する空白(改行含む)を単一スペースに圧縮する */
export function normalizeWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

/** コードポイント単位で切り詰める(サロゲートペアを壊さない) */
export function truncateByChars(input: string, maxChars: number, suffix = "…"): string {
  const chars = Array.from(input);
  if (chars.length <= maxChars) return input;
  const keep = Math.max(0, maxChars - Array.from(suffix).length);
  return chars.slice(0, keep).join("") + suffix;
}

const JP_CHAR_RE =
  /[\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\u3005\u3007\u3400-\u4DBF\u4E00-\u9FFF]/gu;
const LATIN_CHAR_RE = /[A-Za-z]/g;

const ENGLISH_WORD_RE =
  /\b(the|a|an|and|or|of|to|in|on|for|with|is|are|was|were|be|been|this|that|it|its|as|at|by|from|new|how|why|what|will|can|your|you|we|they|their|our|more|than|into|about|after|before|when|while|all|now|not|has|have|had|but|if|so|no|up|out|get|use|using|one|two|first|next|best|via|over|under|announced|says|said|report|reportedly|according)\b/i;

/**
 * 簡易言語推定。日本語/英語は確度が高いが、それ以外は "other" とする。
 * ラテン文字でも英語の常用語が見つからない場合は "other" とし、
 * Sarashina Translate(日英のみ対応)での誤翻訳を防ぐ。
 */
export function detectLanguage(text: string): "ja" | "en" | "other" {
  const jp = (text.match(JP_CHAR_RE) ?? []).length;
  const latin = (text.match(LATIN_CHAR_RE) ?? []).length;
  const total = jp + latin;
  if (total === 0) return "other";
  if (jp >= 5 && jp / total >= 0.15) return "ja";
  if (latin / total >= 0.6 && ENGLISH_WORD_RE.test(text)) return "en";
  return "other";
}
