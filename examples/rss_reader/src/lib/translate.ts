import { translateText } from "./sarashina";
import { truncateByChars } from "./text";

/** Translate APIの上限は5,000文字。マージンを取って切り詰める */
const TRANSLATE_MAX_CHARS = 4_800;

/** 本文をTranslate APIの上限以内に収める */
export function clipForTranslation(text: string): string {
  return truncateByChars(text, TRANSLATE_MAX_CHARS);
}

/** 英語タイトルを日本語に翻訳する */
export async function translateTitleToJa(apiKey: string, title: string): Promise<string> {
  return translateText(apiKey, truncateByChars(title, 500), "en", "ja");
}

/** 英語本文を日本語に翻訳する */
export async function translateContentToJa(apiKey: string, content: string): Promise<string> {
  return translateText(apiKey, clipForTranslation(content), "en", "ja");
}
