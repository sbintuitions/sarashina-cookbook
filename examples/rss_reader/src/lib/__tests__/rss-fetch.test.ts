import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Response as UndiciResponse } from "undici";

const { fetchPublicUrlMock } = vi.hoisted(() => ({ fetchPublicUrlMock: vi.fn() }));

vi.mock("../public-fetch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../public-fetch")>();
  return { ...actual, fetchPublicUrl: fetchPublicUrlMock };
});

import { fetchPublicUrl, PublicNetworkError } from "../public-fetch";
import { fetchFeed } from "../rss";

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>テスト</title><item>
<title>日本語の記事</title><link>https://example.com/article/1</link>
<pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate><description>本文です。</description>
</item></channel></rss>`;

function fetched(response: Response) {
  return {
    response: response as unknown as UndiciResponse,
    dispose: vi.fn().mockResolvedValue(undefined),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("fetchFeedの通信・応答制限", () => {
  it("リダイレクトごとに接続先を検査し、相対Locationを解決する", async () => {
    vi.mocked(fetchPublicUrl)
      .mockResolvedValueOnce(fetched(new Response(null, {
        status: 302,
        headers: { Location: "/feed.xml" },
      })))
      .mockResolvedValueOnce(fetched(new Response(RSS_XML)));

    const entries = await fetchFeed("https://example.com/rss");

    expect(entries[0]).toMatchObject({
      title: "日本語の記事",
      feedUrl: "https://example.com/rss",
      feedTitle: "テスト",
    });
    expect(fetchPublicUrlMock).toHaveBeenCalledTimes(2);
    expect(fetchPublicUrlMock.mock.calls[1][0].toString()).toBe("https://example.com/feed.xml");
    for (const call of fetchPublicUrlMock.mock.calls) {
      expect(call[1].redirect).toBe("manual");
    }
  });

  it("リダイレクト先の非公開ネットワークエラーをFeedErrorとして返す", async () => {
    vi.mocked(fetchPublicUrl)
      .mockResolvedValueOnce(fetched(new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1/feed.xml" },
      })))
      .mockRejectedValueOnce(new PublicNetworkError("127.0.0.1"));

    await expect(fetchFeed("https://example.com/rss")).rejects.toMatchObject({
      name: "FeedError",
      message: expect.stringContaining("非公開ネットワーク"),
    });
    expect(fetchPublicUrlMock).toHaveBeenCalledTimes(2);
  });

  it("Content-Lengthが2MBを超える応答を本文の読み込み前に拒否する", async () => {
    const response = new Response("short", {
      headers: { "Content-Length": String(2_000_001) },
    });
    const text = vi.spyOn(response, "text");
    const dispose = vi.fn().mockResolvedValue(undefined);
    vi.mocked(fetchPublicUrl).mockResolvedValue({
      response: response as unknown as UndiciResponse,
      dispose,
    });

    await expect(fetchFeed("https://example.com/rss")).rejects.toThrow("応答が大きすぎます");
    expect(text).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("chunked応答も実バイト数が2MBを超えた時点でcancelする", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // 実HTTP応答のように、上限超過を検知した時点ではまだbodyを閉じていない状態にする
        controller.enqueue(new Uint8Array(2_000_001));
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.mocked(fetchPublicUrl).mockResolvedValue(fetched(new Response(body)));

    await expect(fetchFeed("https://example.com/rss")).rejects.toThrow("応答が大きすぎます");
    expect(cancelled).toBe(true);
  });

  it("UTF-8の文字境界をまたぐchunkを復元してパースする", async () => {
    const bytes = new TextEncoder().encode(RSS_XML);
    const title = "日本語の記事";
    const split = new TextEncoder().encode(RSS_XML.slice(0, RSS_XML.indexOf(title))).length + 1;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.close();
      },
    });
    vi.mocked(fetchPublicUrl).mockResolvedValue(fetched(new Response(body)));

    const entries = await fetchFeed("https://example.com/rss");
    expect(entries[0].title).toBe("日本語の記事");
    expect(entries[0].contentText).toBe("本文です。");
  });

  it("接続失敗は元のURLを含むFeedErrorにする", async () => {
    vi.mocked(fetchPublicUrl).mockRejectedValue(new TypeError("fetch failed"));
    await expect(fetchFeed("https://example.com/rss")).rejects.toMatchObject({
      name: "FeedError",
      message: expect.stringContaining("https://example.com/rss"),
    });
  });
});
