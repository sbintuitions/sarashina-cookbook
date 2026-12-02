import { describe, expect, it } from "vitest";
import { DEFAULT_FEED_URLS, isLegacyDefaultFeedText } from "../constants";

const NHK_CAT1 = "https://news.web.nhk/n-data/conf/na/rss/cat1.xml";
const NHK_CAT3 = "https://news.web.nhk/n-data/conf/na/rss/cat3.xml";
const NHK_CAT5 = "https://news.web.nhk/n-data/conf/na/rss/cat5.xml";
const NHK_CAT6 = "https://news.web.nhk/n-data/conf/na/rss/cat6.xml";
const BBC_WORLD = "https://feeds.bbci.co.uk/news/world/rss.xml";
const GUARDIAN_WORLD = "https://www.theguardian.com/world/rss";
const NHK_WWW3_CAT0 = "https://www3.nhk.or.jp/rss/news/cat0.xml";
const CLOUDFLARE = "https://blog.cloudflare.com/rss/";

describe("DEFAULT_FEED_URLS", () => {
  it("NHK(news.web.nhk)の4カテゴリとBBC Worldの5源をデフォルトにする", () => {
    expect(DEFAULT_FEED_URLS).toEqual([NHK_CAT1, NHK_CAT5, NHK_CAT6, NHK_CAT3, BBC_WORLD]);
  });

  it("英語ソースはBBCのみで、Guardian・旧www3.nhk・Cloudflareは含まない", () => {
    const enUrls = DEFAULT_FEED_URLS.filter((url) => !url.includes("nhk"));
    expect(enUrls).toEqual([BBC_WORLD]);
    expect(DEFAULT_FEED_URLS.some((url) => url.includes("theguardian"))).toBe(false);
    expect(DEFAULT_FEED_URLS.some((url) => url.includes("www3.nhk"))).toBe(false);
    expect(DEFAULT_FEED_URLS.some((url) => url.includes("cloudflare"))).toBe(false);
  });

  it("デフォルトはURL上限(5件)ちょうど", () => {
    expect(DEFAULT_FEED_URLS).toHaveLength(5);
  });
});

describe("isLegacyDefaultFeedText", () => {
  it("旧デフォルト(NHK www3 + Cloudflare)と完全一致する保存値はtrue", () => {
    expect(isLegacyDefaultFeedText(`${NHK_WWW3_CAT0}\n${CLOUDFLARE}`)).toBe(true);
    // 前後の空行・余白は許容する
    expect(isLegacyDefaultFeedText(` ${NHK_WWW3_CAT0} \n\n${CLOUDFLARE}\n`)).toBe(true);
  });

  it("直前のデフォルト(NHK www3 + BBC + Guardian)と完全一致する保存値もtrue", () => {
    expect(isLegacyDefaultFeedText(`${NHK_WWW3_CAT0}\n${BBC_WORLD}\n${GUARDIAN_WORLD}`)).toBe(true);
    expect(isLegacyDefaultFeedText(`\n${NHK_WWW3_CAT0}\n${BBC_WORLD}\n${GUARDIAN_WORLD}\n`)).toBe(true);
  });

  it("順序が違う保存値は移行しない", () => {
    expect(isLegacyDefaultFeedText(`${CLOUDFLARE}\n${NHK_WWW3_CAT0}`)).toBe(false);
    expect(isLegacyDefaultFeedText(`${BBC_WORLD}\n${NHK_WWW3_CAT0}\n${GUARDIAN_WORLD}`)).toBe(false);
  });

  it("カスタマイズ済みの保存値は移行しない", () => {
    expect(isLegacyDefaultFeedText(DEFAULT_FEED_URLS.join("\n"))).toBe(false);
    expect(isLegacyDefaultFeedText(CLOUDFLARE)).toBe(false);
    expect(isLegacyDefaultFeedText(NHK_WWW3_CAT0)).toBe(false);
    // 旧デフォルトの一部だけを含むカスタマイズは尊重する
    expect(isLegacyDefaultFeedText(`${NHK_WWW3_CAT0}\n${CLOUDFLARE}\nhttps://example.com/rss`)).toBe(false);
    expect(isLegacyDefaultFeedText(`${NHK_WWW3_CAT0}\n${BBC_WORLD}`)).toBe(false);
    expect(isLegacyDefaultFeedText("https://example.com/rss")).toBe(false);
    expect(isLegacyDefaultFeedText("")).toBe(false);
  });
});
