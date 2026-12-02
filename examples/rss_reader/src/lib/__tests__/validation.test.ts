import { describe, expect, it } from "vitest";
import { AnalyzeRequestSchema, DEFAULT_CLUSTER_GRANULARITY, SpeechRequestSchema, validateRssUrl } from "../validation";
import { FeedUrlError } from "../validation";

describe("validateRssUrl", () => {
  it("http/httpsのURLを正規化して返す", () => {
    expect(validateRssUrl(" https://www3.nhk.or.jp/rss/news/cat0.xml ")).toBe("https://www3.nhk.or.jp/rss/news/cat0.xml");
    expect(validateRssUrl("http://example.com/feed")).toBe("http://example.com/feed");
  });

  it("認証情報つきURLを拒否する", () => {
    expect(() => validateRssUrl("https://user:pass@example.com/feed")).toThrow(FeedUrlError);
    expect(() => validateRssUrl("https://token@example.com/feed")).toThrow(FeedUrlError);
  });

  it("http/https以外を拒否する", () => {
    expect(() => validateRssUrl("ftp://example.com/feed")).toThrow(FeedUrlError);
    expect(() => validateRssUrl("file:///etc/hosts")).toThrow(FeedUrlError);
    expect(() => validateRssUrl("javascript:alert(1)")).toThrow(FeedUrlError);
  });

  it("不正な文字列を拒否する", () => {
    expect(() => validateRssUrl("not a url")).toThrow(FeedUrlError);
    expect(() => validateRssUrl("")).toThrow(FeedUrlError);
  });
});

describe("AnalyzeRequestSchema", () => {
  it("正常な入力を受け付け、maxItemsのデフォルトを適用する", () => {
    const parsed = AnalyzeRequestSchema.parse({ urls: ["https://example.com/rss"] });
    expect(parsed.maxItems).toBe(60);
  });

  it("guardEnabledの省略時デフォルトはfalse(=Guardを呼ばない)", () => {
    expect(AnalyzeRequestSchema.parse({ urls: ["https://example.com/rss"] }).guardEnabled).toBe(false);
    expect(AnalyzeRequestSchema.parse({ urls: ["https://example.com/rss"], guardEnabled: true }).guardEnabled).toBe(true);
    expect(AnalyzeRequestSchema.parse({ urls: ["https://example.com/rss"], guardEnabled: false }).guardEnabled).toBe(false);
  });

  it("URLが空や多すぎる場合は拒否する", () => {
    expect(() => AnalyzeRequestSchema.parse({ urls: [] })).toThrow();
    expect(() =>
      AnalyzeRequestSchema.parse({ urls: Array.from({ length: 6 }, (_, i) => `https://e.com/${i}`) })
    ).toThrow();
  });

  it("maxItemsは1〜180の整数のみ(境界値1と180は許可)", () => {
    expect(AnalyzeRequestSchema.parse({ urls: ["https://e.com"], maxItems: 1 }).maxItems).toBe(1);
    expect(AnalyzeRequestSchema.parse({ urls: ["https://e.com"], maxItems: 180 }).maxItems).toBe(180);
    expect(() => AnalyzeRequestSchema.parse({ urls: ["https://e.com"], maxItems: 0 })).toThrow();
    expect(() => AnalyzeRequestSchema.parse({ urls: ["https://e.com"], maxItems: 181 })).toThrow();
    expect(() => AnalyzeRequestSchema.parse({ urls: ["https://e.com"], maxItems: 1.5 })).toThrow();
  });

  it("clusterGranularityの省略時デフォルトはstandard", () => {
    expect(AnalyzeRequestSchema.parse({ urls: ["https://e.com"] }).clusterGranularity).toBe("standard");
    expect(DEFAULT_CLUSTER_GRANULARITY).toBe("standard");
  });

  it("clusterGranularityはcoarse/standard/fineのみ許可する", () => {
    for (const g of ["coarse", "standard", "fine"] as const) {
      expect(AnalyzeRequestSchema.parse({ urls: ["https://e.com"], clusterGranularity: g }).clusterGranularity).toBe(g);
    }
    expect(() => AnalyzeRequestSchema.parse({ urls: ["https://e.com"], clusterGranularity: "ultra" })).toThrow();
    expect(() => AnalyzeRequestSchema.parse({ urls: ["https://e.com"], clusterGranularity: 0.7 })).toThrow();
  });

  it("廃止されたclusterSimilarityThresholdは無視(除去)される", () => {
    const parsed = AnalyzeRequestSchema.parse({ urls: ["https://e.com"], clusterSimilarityThreshold: 0.4 });
    expect("clusterSimilarityThreshold" in parsed).toBe(false);
    expect(parsed.clusterGranularity).toBe("standard");
  });

  it("queryは200文字まで", () => {
    expect(() => AnalyzeRequestSchema.parse({ urls: ["https://e.com"], query: "あ".repeat(201) })).toThrow();
  });
});

describe("SpeechRequestSchema", () => {
  it("voiceは公式の3種のみ", () => {
    expect(() => SpeechRequestSchema.parse({ text: "テスト", voice: "en_f_1" })).toThrow();
    expect(SpeechRequestSchema.parse({ text: "テスト", voice: "ja_m_1" }).voice).toBe("ja_m_1");
  });

  it("speedは0.25〜4.0", () => {
    expect(() => SpeechRequestSchema.parse({ text: "テスト", voice: "ja_f_1", speed: 5 })).toThrow();
    expect(SpeechRequestSchema.parse({ text: "テスト", voice: "ja_f_1", speed: 0.25 }).speed).toBe(0.25);
  });

  it("formatのデフォルトはwav", () => {
    expect(SpeechRequestSchema.parse({ text: "テスト", voice: "ja_f_1" }).format).toBe("wav");
  });
});
