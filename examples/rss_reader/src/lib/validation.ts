import { z } from "zod";

export const MAX_FEED_URLS = 5;
export const MAX_ARTICLES = 180;
export const DEFAULT_MAX_ARTICLES = 60;
/** クラスタの粒度の既定値(シルエット係数が最大のk) */
export const DEFAULT_CLUSTER_GRANULARITY = "standard" as const;

export class FeedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedUrlError";
  }
}

/**
 * RSS URLを検証し、正規化した文字列を返す。
 * - http/httpsのみ許可
 * - ユーザー名・パスワード(基本認証)を含む秘密URLは拒否
 */
export function validateRssUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new FeedUrlError("空のURLが指定されています。");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new FeedUrlError(`有効なURLではありません: ${trimmed.slice(0, 100)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new FeedUrlError(`RSS URLは http/https のみ利用できます: ${trimmed.slice(0, 100)}`);
  }
  if (url.username || url.password) {
    throw new FeedUrlError("認証情報(ユーザー名・パスワード)を含むURLは利用できません。");
  }
  return url.toString();
}

export const AnalyzeRequestSchema = z.object({
  urls: z.array(z.string().min(1)).min(1, "RSS URLを1件以上指定してください").max(MAX_FEED_URLS),
  query: z.string().max(200).optional(),
  maxItems: z.coerce.number().int().min(1).max(MAX_ARTICLES).default(DEFAULT_MAX_ARTICLES),
  // クラスタの粒度。結果には3粒度すべてが含まれ、ここではarticles[].clusterIdに使う粒度を選ぶ
  clusterGranularity: z.enum(["coarse", "standard", "fine"]).default(DEFAULT_CLUSTER_GRANULARITY),
  // 安全判定(Guard)。省略時はfalse(=Guardを呼ばず全記事を処理)
  guardEnabled: z.boolean().optional().default(false),
});

export type AnalyzeRequest = z.infer<typeof AnalyzeRequestSchema>;

export const TTS_FORMATS = ["wav", "mp3", "flac", "opus"] as const;

export const SpeechRequestSchema = z.object({
  text: z.string().min(1).max(4_000),
  voice: z.enum(["ja_f_1", "ja_f_2", "ja_m_1"]),
  speed: z.coerce.number().min(0.25).max(4).default(1),
  format: z.enum(TTS_FORMATS).default("wav"),
});

export type SpeechRequest = z.infer<typeof SpeechRequestSchema>;
