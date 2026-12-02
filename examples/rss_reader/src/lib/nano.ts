import { z } from "zod";
import { NEWS_CATEGORIES } from "./constants";
import { chatCompletion } from "./sarashina";
import { normalizeWhitespace, truncateByChars } from "./text";

/** nanoに入力する本文の上限(コンテキストとコストのバランス) */
const NANO_INPUT_MAX_CHARS = 1_500;
/** 要約の最大文数 */
const MAX_SUMMARY_SENTENCES = 3;

/** nanoの構造化出力スキーマ(json_schema形式) */
export const NANO_JSON_SCHEMA = {
  type: "json_schema" as const,
  json_schema: {
    name: "article_metadata",
    schema: {
      type: "object",
      properties: {
        short_title: { type: "string" },
        summary: { type: "string" },
        category: { type: "string", enum: [...NEWS_CATEGORIES] },
        topics: { type: "array", items: { type: "string" } },
      },
      required: ["short_title", "summary", "category", "topics"],
      additionalProperties: false,
    },
    strict: true,
  },
};

/** nano出力の利用側バリデーション(公式ドキュメントに従い、利用側でも検証する) */
const NanoOutputSchema = z.object({
  short_title: z.string().min(1).max(80),
  summary: z.string().min(1).max(500),
  category: z.enum(NEWS_CATEGORIES),
  topics: z.array(z.string().min(1).max(30)).max(8),
});

export interface NanoMetadata {
  shortTitle: string;
  summary: string;
  category: string;
  topics: string[];
}

export class NanoParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NanoParseError";
  }
}

/** summaryを最大3文に切り詰める(。!?で区切る) */
export function clipToSentences(text: string, maxSentences: number): string {
  const trimmed = text.trim();
  const matches = trimmed.match(/[^。！?！?]*[。！?！?]|[^。！?！?]+/g) ?? [trimmed];
  const clipped = matches.slice(0, maxSentences).join("").trim();
  return clipped || trimmed;
}

/** nanoの応答contentを検証・正規化する */
export function parseNanoResult(content: string): NanoMetadata {
  // 念のためコードフェンスを除去してからJSONパースする
  const cleaned = content
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .trim();
  let raw: unknown;
  try {
    raw = JSON.parse(cleaned);
  } catch {
    throw new NanoParseError("nanoの応答をJSONとして解析できませんでした。");
  }
  const parsed = NanoOutputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new NanoParseError("nanoの応答がスキーマに一致しませんでした。");
  }
  return {
    shortTitle: normalizeWhitespace(parsed.data.short_title),
    summary: clipToSentences(normalizeWhitespace(parsed.data.summary), MAX_SUMMARY_SENTENCES),
    category: parsed.data.category,
    topics: parsed.data.topics.slice(0, 5),
  };
}

/**
 * 記事1件の日本語メタデータ(見出し・要約・カテゴリ・トピック)を生成する。
 * JSON Schemaによる構造化出力を利用し、利用側でもzodで検証する。
 */
export async function enrichArticle(
  apiKey: string,
  input: { title: string; content: string }
): Promise<NanoMetadata> {
  const content = truncateByChars(input.content, NANO_INPUT_MAX_CHARS);
  const messages = [
    {
      role: "system",
      content:
        "あなたは日本語ニュースリーダー向けに記事のメタデータを生成するアシスタントです。" +
        "与えられた記事から、指定されたJSON形式で日本語のみの出力を生成してください。" +
        "short_titleは30文字以内の日本語見出し。" +
        `summaryは${MAX_SUMMARY_SENTENCES}文以内の日本語要約。` +
        "categoryは指定されたリストから最も近いものを1つだけ選ぶ。" +
        "topicsは記事の主題を表す短い語を1〜5個(各15文字以内)。",
    },
    {
      role: "user",
      content: `タイトル: ${input.title}\n\n本文: ${content}`,
    },
  ];

  const content1 = await chatCompletion(apiKey, {
    model: "sarashina3-nano",
    messages,
    responseFormat: NANO_JSON_SCHEMA,
    temperature: 0.2,
  });
  try {
    return parseNanoResult(content1);
  } catch {
    // 構造化出力でもスキーマ逸脱は起こり得るため、1回だけ再試行する
    const content2 = await chatCompletion(apiKey, {
      model: "sarashina3-nano",
      messages,
      responseFormat: NANO_JSON_SCHEMA,
      temperature: 0,
    });
    return parseNanoResult(content2);
  }
}
