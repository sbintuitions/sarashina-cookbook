import { beforeEach, describe, expect, it } from "vitest";
import { articleCacheKey, clearArticleCache, getCachedArticle, setCachedArticle } from "../article-cache";

const TTL_MS = 6 * 60 * 60 * 1000;
const MAX_ENTRIES = 600;

const base = { apiKey: "key", guardEnabled: false, url: "https://e.com/1", title: "題", content: "本文" };

beforeEach(() => {
  clearArticleCache();
});

describe("articleCacheKey", () => {
  it("同じ入力なら同じキー、APIキー・Guard有無・URL・タイトル・本文のどれかが違えば別キー", () => {
    const key = articleCacheKey(base);
    expect(articleCacheKey({ ...base })).toBe(key);
    expect(articleCacheKey({ ...base, apiKey: "other" })).not.toBe(key);
    expect(articleCacheKey({ ...base, guardEnabled: true })).not.toBe(key);
    expect(articleCacheKey({ ...base, url: "https://e.com/2" })).not.toBe(key);
    expect(articleCacheKey({ ...base, title: "別" })).not.toBe(key);
    expect(articleCacheKey({ ...base, content: "別の本文" })).not.toBe(key);
  });

  it("生のAPIキーや本文はキーに含まれない(ハッシュのみ)", () => {
    const key = articleCacheKey({ ...base, apiKey: "secret-key-123", content: "秘密の本文" });
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("secret");
  });

  it("フィールド境界が曖昧でも衝突しない(title+contentの連結違い)", () => {
    const a = articleCacheKey({ ...base, title: "ab", content: "c" });
    const b = articleCacheKey({ ...base, title: "a", content: "bc" });
    expect(a).not.toBe(b);
  });
});

describe("記事キャッシュ", () => {
  it("保存した値を取り出せ、未登録キーはundefined", () => {
    setCachedArticle("k", { v: 1 }, 0);
    expect(getCachedArticle<{ v: number }>("k", 1)).toEqual({ v: 1 });
    expect(getCachedArticle("none", 1)).toBeUndefined();
  });

  it("TTL(6時間)を過ぎると期限切れで取り出せず、削除される", () => {
    setCachedArticle("k", "v", 1_000);
    expect(getCachedArticle("k", 1_000 + TTL_MS - 1)).toBe("v");
    expect(getCachedArticle("k", 1_000 + TTL_MS)).toBeUndefined();
    // 期限切れで削除済みなので、時刻を戻しても復活しない
    expect(getCachedArticle("k", 1_001)).toBeUndefined();
  });

  it("上書き保存でTTLが延長される", () => {
    setCachedArticle("k", "v1", 0);
    setCachedArticle("k", "v2", TTL_MS - 10);
    expect(getCachedArticle("k", TTL_MS + 100)).toBe("v2");
  });

  it("上限(600件)を超えると最も古いエントリから追い出す", () => {
    for (let i = 0; i < MAX_ENTRIES; i++) setCachedArticle(`k${i}`, i, 0);
    setCachedArticle("new", "n", 0);
    expect(getCachedArticle("k0", 1)).toBeUndefined();
    expect(getCachedArticle("k1", 1)).toBe(1);
    expect(getCachedArticle("new", 1)).toBe("n");
  });

  it("LRU: 参照したエントリは追い出し順が後ろになる", () => {
    for (let i = 0; i < MAX_ENTRIES; i++) setCachedArticle(`k${i}`, i, 0);
    // k0を参照して最新扱いにする
    expect(getCachedArticle("k0", 1)).toBe(0);
    setCachedArticle("new", "n", 0);
    expect(getCachedArticle("k0", 1)).toBe(0);
    expect(getCachedArticle("k1", 1)).toBeUndefined();
  });

  it("clearArticleCacheで全て空になる", () => {
    setCachedArticle("k", "v", 0);
    clearArticleCache();
    expect(getCachedArticle("k", 1)).toBeUndefined();
  });
});
