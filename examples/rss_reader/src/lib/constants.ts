/** Sarashina APIで利用するモデル名 */
export type ModelName =
  | "sarashina3-nano"
  | "sarashina3-guard"
  | "sarashina3-embedding"
  | "sarashina3-rerank"
  | "sarashina3.2-translate"
  | "sarashina3.2-tts";

/** モデルごとのRPM上限(公式レート制限)。スライディングウィンドウで上限を守る */
export const RPM_LIMITS: Record<ModelName, number> = {
  "sarashina3-nano": 60,
  "sarashina3-guard": 6,
  "sarashina3-embedding": 60,
  "sarashina3-rerank": 60,
  "sarashina3.2-translate": 30,
  "sarashina3.2-tts": 6,
};

export const SARASHINA_BASE_URL =
  process.env.SARASHINA_API_BASE_URL?.replace(/\/+$/, "") ?? "https://api.sarashina.ai/v1";

/**
 * デフォルトのRSSソース(5件)。NHKは公式RSS一覧 https://www.nhk.or.jp/toppage/rss/ で
 * 現在案内されている news.web.nhk のカテゴリ別フィードで、英語ソースはBBCのみ。
 * フィード間ラウンドロビン選出で5ソースからまんべんなく選ばれる
 */
export const DEFAULT_FEED_URLS = [
  "https://news.web.nhk/n-data/conf/na/rss/cat1.xml", // 社会
  "https://news.web.nhk/n-data/conf/na/rss/cat5.xml", // 経済
  "https://news.web.nhk/n-data/conf/na/rss/cat6.xml", // 国際
  "https://news.web.nhk/n-data/conf/na/rss/cat3.xml", // 科学・文化
  "https://feeds.bbci.co.uk/news/world/rss.xml", // BBC News World(英語)
];

/**
 * 過去のデフォルト(2世代)。localStorageにこれらの値そのものが保存されていた場合のみ
 * 新デフォルトへ自動移行する。
 * - 旧: NHK(旧www3総合) + Cloudflare Blog
 * - 直前: NHK(旧www3総合) + BBC News World + The Guardian World
 */
const LEGACY_DEFAULT_FEED_URLS = [
  [
    "https://www3.nhk.or.jp/rss/news/cat0.xml",
    "https://blog.cloudflare.com/rss/",
  ],
  [
    "https://www3.nhk.or.jp/rss/news/cat0.xml",
    "https://feeds.bbci.co.uk/news/world/rss.xml",
    "https://www.theguardian.com/world/rss",
  ],
];

/**
 * 保存済みのフィードURL文字列が「過去のデフォルト(いずれかの世代)と完全一致」か判定する。
 * カスタマイズ済みのURLは尊重して移行しない。
 */
export function isLegacyDefaultFeedText(text: string): boolean {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const joined = lines.join("\n");
  return LEGACY_DEFAULT_FEED_URLS.some((urls) => urls.join("\n") === joined);
}

/** TTSで選択できる音声 */
export const TTS_VOICES = [
  { id: "ja_f_1", label: "女性ボイス 1" },
  { id: "ja_f_2", label: "女性ボイス 2" },
  { id: "ja_m_1", label: "男性ボイス 1" },
] as const;

export type TtsVoice = (typeof TTS_VOICES)[number]["id"];

/** ニュースリーダーの固定カテゴリ(nanoに列挙として提示する) */
export const NEWS_CATEGORIES = [
  "政治",
  "経済",
  "国際",
  "テクノロジー",
  "サイエンス",
  "ビジネス",
  "エンタメ",
  "スポーツ",
  "暮らし",
  "その他",
] as const;
