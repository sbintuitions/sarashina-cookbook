import { describe, expect, it } from "vitest";
import { normalizeArticleUrl, parseFeed, selectArticles } from "../rss";

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>テストニュース</title>
    <item>
      <title>記事A &amp; 速報</title>
      <link>https://example.com/a</link>
      <pubDate>Tue, 01 Dec 2026 09:00:00 +0900</pubDate>
      <description>概要のみ</description>
      <content:encoded><![CDATA[<p>本文Aです。<b>太字</b></p>]]></content:encoded>
    </item>
    <item>
      <title>記事B</title>
      <link>https://example.com/b</link>
      <pubDate>Mon, 30 Nov 2026 18:00:00 +0900</pubDate>
      <description>本文Bの概要です</description>
    </item>
  </channel>
</rss>`;

const ATOM_XML = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Test Blog</title>
  <entry>
    <title>Entry &amp; One</title>
    <link rel="alternate" type="text/html" href="https://blog.example.com/one"/>
    <published>2026-11-30T12:00:00.000Z</published>
    <content type="html">&lt;p&gt;Full &lt;em&gt;text&lt;/em&gt; here&lt;/p&gt;</content>
  </entry>
  <entry>
    <title>Entry Two</title>
    <link href="https://blog.example.com/two"/>
    <updated>2026-12-01T00:00:00.000Z</updated>
    <summary>summary only</summary>
  </entry>
</feed>`;

describe("parseFeed", () => {
  it("RSS 2.0を解析しcontent:encodedを優先してHTMLを除去する", () => {
    const entries = parseFeed(RSS_XML, "https://example.com/rss.xml");
    expect(entries).toHaveLength(2);
    expect(entries[0].url).toBe("https://example.com/a");
    expect(entries[0].title).toBe("記事A & 速報");
    expect(entries[0].contentText).toBe("本文Aです。 太字");
    expect(entries[0].publishedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(entries[1].contentText).toBe("本文Bの概要です");
  });

  it("RSS channel.titleをfeedTitleとして全エントリに付ける(NHK実フィードと同じ形式)", () => {
    const entries = parseFeed(RSS_XML, "https://example.com/rss.xml");
    expect(entries.every((e) => e.feedTitle === "テストニュース")).toBe(true);
  });

  it("Atom feed.titleをfeedTitleとして全エントリに付ける", () => {
    const entries = parseFeed(ATOM_XML, "https://blog.example.com/rss/");
    expect(entries.every((e) => e.feedTitle === "Test Blog")).toBe(true);
  });

  it("channel/feed titleが無いフィードではfeedTitleは付かない", () => {
    const noTitle = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title>記事X</title>
      <link>https://example.com/x</link>
    </item>
  </channel>
</rss>`;
    const entries = parseFeed(noTitle, "https://example.com/rss.xml");
    expect(entries).toHaveLength(1);
    expect(entries[0].feedTitle).toBeUndefined();
  });

  it("Atomを解析しlink hrefとcontentを取り出す", () => {
    const entries = parseFeed(ATOM_XML, "https://blog.example.com/rss/");
    expect(entries).toHaveLength(2);
    expect(entries[0].url).toBe("https://blog.example.com/one");
    expect(entries[0].title).toBe("Entry & One");
    expect(entries[0].contentText).toBe("Full text here");
    expect(entries[0].publishedAt).toBe("2026-11-30T12:00:00.000Z");
    expect(entries[1].contentText).toBe("summary only");
  });

  it("どちらの形式でもないXMLはエラーになる", () => {
    expect(() => parseFeed("<html><body>not a feed</body></html>", "x")).toThrow();
  });
});

describe("selectArticles", () => {
  const entries = [
    { url: "https://e.com/1", title: "1", publishedAt: "2026-12-01T00:00:00.000Z", contentText: "a", feedUrl: "f" },
    { url: "https://e.com/2", title: "2", publishedAt: "2026-12-03T00:00:00.000Z", contentText: "b", feedUrl: "f" },
    { url: "https://e.com/1", title: "dup", publishedAt: "2026-12-02T00:00:00.000Z", contentText: "c", feedUrl: "f" },
    { url: "https://e.com/3", title: "3", publishedAt: null, contentText: "d", feedUrl: "f" },
  ];

  it("URL重複を排除し、単一フィードでは公開日時降順・日時不明は末尾で制限する", () => {
    const selected = selectArticles(entries, 2);
    expect(selected.map((e) => e.url)).toEqual(["https://e.com/2", "https://e.com/1"]);
  });

  it("末尾スラッシュやフラグメント違いは同一URL扱いする", () => {
    expect(normalizeArticleUrl("https://e.com/x/")).toBe(normalizeArticleUrl("https://e.com/x"));
    expect(normalizeArticleUrl("https://e.com/x#section")).toBe(normalizeArticleUrl("https://e.com/x"));
  });

  it("複数フィードではラウンドロビンで選び、大きな日付差があっても偏らない", () => {
    // feedAは最新、feedBは2週間前の記事。旧実装(全体降順+打ち切り)だとfeedBが押し出されていた
    const feedA = [1, 2, 3, 4].map((n) => ({
      url: `https://a.com/${n}`,
      title: `A${n}`,
      publishedAt: `2026-12-0${n}T00:00:00.000Z`,
      contentText: "a",
      feedUrl: "https://a.com/rss",
    }));
    const feedB = [1, 2, 3, 4].map((n) => ({
      url: `https://b.com/${n}`,
      title: `B${n}`,
      publishedAt: `2026-11-1${n}T00:00:00.000Z`,
      contentText: "b",
      feedUrl: "https://b.com/rss",
    }));
    const selected = selectArticles([...feedA, ...feedB], 4);
    // 各フィードから同数ずつ選ばれる(最終結果は公開日時降順に並べ替えられる)
    const countA = selected.filter((e) => e.feedUrl === "https://a.com/rss").length;
    const countB = selected.filter((e) => e.feedUrl === "https://b.com/rss").length;
    expect(countA).toBe(2);
    expect(countB).toBe(2);
    // 各フィード内では新しい順に選ばれている
    expect(selected.filter((e) => e.feedUrl === "https://a.com/rss").map((e) => e.url)).toEqual([
      "https://a.com/4",
      "https://a.com/3",
    ]);
    expect(selected.filter((e) => e.feedUrl === "https://b.com/rss").map((e) => e.url)).toEqual([
      "https://b.com/4",
      "https://b.com/3",
    ]);
  });

  it("件数が少ないfeedがあれば残りの枠は他feedへ回る", () => {
    const feedA = [
      { url: "https://a.com/1", title: "A1", publishedAt: "2026-12-01T00:00:00.000Z", contentText: "a", feedUrl: "https://a.com/rss" },
    ];
    const feedB = [1, 2, 3].map((n) => ({
      url: `https://b.com/${n}`,
      title: `B${n}`,
      publishedAt: `2026-12-0${n}T00:00:00.000Z`,
      contentText: "b",
      feedUrl: "https://b.com/rss",
    }));
    const selected = selectArticles([...feedA, ...feedB], 3);
    // feedAの1件 + feedBの新しい2件。最終結果は公開日時降順
    expect(selected.map((e) => e.url)).toEqual([
      "https://b.com/3",
      "https://b.com/2",
      "https://a.com/1",
    ]);
  });

  it("最終結果は公開日時降順に並べ替えられ、フィード間のURL重複は排除される", () => {
    const feedA = [
      { url: "https://x.com/1", title: "A1", publishedAt: "2026-12-01T00:00:00.000Z", contentText: "a", feedUrl: "https://a.com/rss" },
      { url: "https://x.com/2", title: "A2", publishedAt: "2026-12-02T00:00:00.000Z", contentText: "a", feedUrl: "https://a.com/rss" },
    ];
    const feedB = [
      { url: "https://x.com/2/", title: "B-dup", publishedAt: "2026-12-03T00:00:00.000Z", contentText: "b", feedUrl: "https://b.com/rss" },
      { url: "https://x.com/3", title: "B3", publishedAt: "2026-11-30T00:00:00.000Z", contentText: "b", feedUrl: "https://b.com/rss" },
    ];
    const selected = selectArticles([...feedA, ...feedB], 10);
    expect(selected.map((e) => `${e.url}@${e.feedUrl}`)).toEqual([
      "https://x.com/2@https://a.com/rss", // 先勝まり。feedB側の重複(末尾スラッシュ違い)は除外
      "https://x.com/1@https://a.com/rss",
      "https://x.com/3@https://b.com/rss",
    ]);
  });

  it("単一feedで件数がmaxItemsより多い場合は打ち切られる", () => {
    const feedA = [1, 2, 3, 4, 5].map((n) => ({
      url: `https://a.com/${n}`,
      title: `A${n}`,
      publishedAt: `2026-12-0${n}T00:00:00.000Z`,
      contentText: "a",
      feedUrl: "https://a.com/rss",
    }));
    const selected = selectArticles(feedA, 2);
    expect(selected.map((e) => e.url)).toEqual(["https://a.com/5", "https://a.com/4"]);
  });
});
