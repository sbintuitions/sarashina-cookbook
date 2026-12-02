/**
 * TTS入力テキストの正規化。
 * 公式仕様(2〜700文字・対応文字リスト)に合わせ、未対応文字を
 * 置換または除去してから切り詰める。
 */

/** TTS入力の上限(コードポイント単位) */
export const TTS_MAX_CHARS = 700;
/** TTS入力の下限 */
export const TTS_MIN_CHARS = 2;

const REPLACEMENTS: Array<[RegExp, string]> = [
  [/[\r\n]+/g, "。"],
  [/[…]/g, "、"],
  [/・/g, "、"],
  [/[―‒–—]/g, "－"],
  [/[“”〝〟]/g, ""],
  [/[‘’]/g, ""],
  [/[；;]/g, "。"],
  [/[：:]/g, "："],
  [/[｡]/g, "。"],
  [/[､]/g, "、"],
  [/[｢]/g, "「"],
  [/[｣]/g, "」"],
  [/[￥¥]/g, ""],
  [/[*_`#>~]/g, ""],
];

// 公式の対応文字(ひらがな・カタカナ・半角カナ・漢字・英数字・空白・記号・括弧)
const ALLOWED_RE =
  /^[\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\uFF66-\uFF9D\u3005\u3007\u3400-\u4DBF\u4E00-\u9FFF0-9A-Za-z\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A \t\u3000!$%&','\-./:?！＄％＆＇，－．／：？～、。〜〆「」『』【】〈〉《》〔〕（）｢｣()]*$/u;

export interface PreparedSpeech {
  /** TTSに渡せるテキスト。短すぎて読み上げ不可の場合はnull */
  text: string | null;
  /** 切り詰めが発生したか */
  truncated: boolean;
}

/**
 * 要約テキストをTTS入力仕様に合わせて正規化する。
 * - NFC正規化・未対応文字の置換/除去
 * - 700文字以内で文の区切り優先で切り詰め
 * - 2文字未満になる場合はnull
 */
export function prepareSpeechText(input: string, maxChars: number = TTS_MAX_CHARS): PreparedSpeech {
  let text = input.normalize("NFC");
  for (const [pattern, replacement] of REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }
  // 対応文字リスト外の文字(絵文字・記号等)を除去
  text = Array.from(text)
    .filter((ch) => ALLOWED_RE.test(ch))
    .join("");
  // 連続空白を1つに圧縮し、前後の空白と余計な区切りを整える
  text = text
    .replace(/[ \t\u3000]+/g, " ")
    .replace(/^[\s。、]+/, "")
    .trim();

  const originalLength = Array.from(text).length;
  if (originalLength <= maxChars) {
    return { text: text.length >= TTS_MIN_CHARS ? text : null, truncated: false };
  }

  const chars = Array.from(text).slice(0, maxChars);
  // 文の区切り(。！?！?)で終わる位置を後方から探す
  let cut = -1;
  for (let i = chars.length - 1; i >= Math.floor(maxChars * 0.5); i--) {
    if ("。！?！?".includes(chars[i])) {
      cut = i + 1;
      break;
    }
  }
  const clipped = (cut > 0 ? chars.slice(0, cut) : chars).join("").replace(/[\s]+$/, "");
  return { text: clipped.length >= TTS_MIN_CHARS ? clipped : null, truncated: true };
}
