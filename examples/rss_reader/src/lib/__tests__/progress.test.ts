import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyzeProgressEvent, FeedEntry } from "../types";

vi.mock("../sarashina", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sarashina")>();
  return {
    ...actual,
    chatCompletion: vi.fn(),
    embedText: vi.fn(),
    rerankScores: vi.fn(),
    translateText: vi.fn(),
    speechAudio: vi.fn(),
  };
});

vi.mock("../rss", () => ({
  fetchFeed: vi.fn(),
  selectArticles: vi.fn(),
}));

import { chatCompletion, embedText } from "../sarashina";
import { fetchFeed, selectArticles } from "../rss";
import { runAnalyze } from "../pipeline";
import { clearArticleCache } from "../article-cache";

const fetchFeedMock = vi.mocked(fetchFeed);
const selectArticlesMock = vi.mocked(selectArticles);
const chatMock = vi.mocked(chatCompletion);
const embedMock = vi.mocked(embedText);

function entry(url: string, title = `記事${url}`, contentText = "本文です。"): FeedEntry {
  return {
    url,
    title,
    publishedAt: "2026-12-01T00:00:00.000Z",
    contentText,
    feedUrl: "https://example.com/rss.xml",
  };
}

function mockChat(handler: (model: string, content: string) => string | Promise<string>) {
  chatMock.mockImplementation(async (_apiKey, params) => {
    const allContent = params.messages.map((m) => m.content).join("\n");
    return handler(params.model, allContent);
  });
}
/** 全モデルが成功するモック */
function mockAllSafe() {
  mockChat((model) => {
    if (model === "sarashina3-guard") return "安全";
    if (model === "sarashina3-nano")
      return JSON.stringify({
        short_title: "見出し",
        summary: "要約です。",
        category: "テクノロジー",
        topics: ["AI"],
      });
    throw new Error(`unexpected model: ${model}`);
  });
}

beforeEach(() => {
  clearArticleCache();
  vi.clearAllMocks();
  embedMock.mockResolvedValue([1, 0.5, 0.25]);
  selectArticlesMock.mockImplementation((entries, maxItems) => entries.slice(0, maxItems));
});

describe("runAnalyzeの進捗イベント", () => {
  it("feed → articles → rerank → clustering → done の順に実処理に連動したイベントを流す", async () => {
    fetchFeedMock.mockResolvedValue([entry("https://e.com/1"), entry("https://e.com/2"), entry("https://e.com/3")]);
    mockAllSafe();
    const events: AnalyzeProgressEvent[] = [];

    await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 3, query: "AI", guardEnabled: true }, (e) =>
      events.push(e)
    );

    const phases = events.map((e) => e.phase);
    // 各フェーズは順番に現れる(articles内は複数回ありうる)
    const firstIndexOf = (phase: string) => phases.indexOf(phase as never);
    expect(firstIndexOf("feed")).toBeGreaterThanOrEqual(0);
    expect(firstIndexOf("articles")).toBeGreaterThan(firstIndexOf("feed"));
    // リランクで表示順を決めてからクラスタリングする
    expect(firstIndexOf("rerank")).toBeGreaterThan(firstIndexOf("articles"));
    expect(firstIndexOf("clustering")).toBeGreaterThan(firstIndexOf("rerank"));
    expect(firstIndexOf("done")).toBeGreaterThan(firstIndexOf("clustering"));
    expect(phases[phases.length - 1]).toBe("done");

    // カウンタは実処理の完了に連動して単調に増える
    const guardEvents = events.filter((e) => e.phase === "articles" && e.articlesDone === 0);
    expect(guardEvents.map((e) => e.guardDone)).toEqual([1, 2, 3]);
    const articleEvents = events.filter((e) => e.phase === "articles" && e.articlesDone > 0);
    expect(articleEvents.map((e) => e.articlesDone)).toEqual([1, 2, 3]);
    const last = events[events.length - 1];
    expect(last.totalArticles).toBe(3);
    expect(last.guardDone).toBe(3);
    expect(last.articlesDone).toBe(3);
  });

  it("percentは単調増加し、最後に100%になる", async () => {
    fetchFeedMock.mockResolvedValue([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockAllSafe();
    const events: AnalyzeProgressEvent[] = [];

    await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 2, query: "AI", guardEnabled: true }, (e) =>
      events.push(e)
    );

    for (let i = 1; i < events.length; i++) {
      expect(events[i].percent).toBeGreaterThanOrEqual(events[i - 1].percent);
    }
    expect(events[events.length - 1].percent).toBe(100);
    expect(events.every((e) => Number.isFinite(e.percent))).toBe(true);
  });

  it("guardで全件除外されても進捗が破綻しない", async () => {
    fetchFeedMock.mockResolvedValue([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockChat((model, content) => {
      if (model !== "sarashina3-guard") return "{}";
      return content.includes("記事https://e.com/1") ? "有害\nT8, T9" : "有害\nT8, T9";
    });
    const events: AnalyzeProgressEvent[] = [];

    await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: true }, (e) => events.push(e));

    const last = events[events.length - 1];
    expect(last.guardDone).toBe(2);
    expect(last.articlesDone).toBe(2);
    expect(last.percent).toBe(100);
    // guard完了の通知は1,2と1件ずつ増える(記事完了との前後関係は並列実行のため固定しない)
    const guardCounts = [...new Set(events.filter((e) => e.phase === "articles").map((e) => e.guardDone))];
    expect(guardCounts).toEqual([1, 2]);
  });

  it("リランクなし(クエリ空)でもdoneまで進む", async () => {
    fetchFeedMock.mockResolvedValue([entry("https://e.com/1")]);
    mockAllSafe();
    const events: AnalyzeProgressEvent[] = [];

    await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true }, (e) => events.push(e));

    expect(events.map((e) => e.phase)).not.toContain("rerank");
    expect(events[events.length - 1].phase).toBe("done");
    expect(events[events.length - 1].percent).toBe(100);
  });

  it("フィード0件でもdoneイベントだけで完結する", async () => {
    fetchFeedMock.mockResolvedValue([]);
    const events: AnalyzeProgressEvent[] = [];

    await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 6, guardEnabled: true }, (e) => events.push(e));

    expect(events).toHaveLength(1);
    expect(events[0].phase).toBe("done");
    expect(events[0].percent).toBe(100);
    expect(events[0].totalArticles).toBe(0);
  });

  it("埋め込み失敗の記事があっても進捗とクラスタリング通知が壊れない", async () => {
    fetchFeedMock.mockResolvedValue([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockAllSafe();
    embedMock.mockRejectedValue(new Error("embed down"));
    const events: AnalyzeProgressEvent[] = [];

    await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: true }, (e) => events.push(e));

    expect(events[events.length - 1].percent).toBe(100);
    expect(events.some((e) => e.phase === "clustering")).toBe(true);
  });

  it("進捗コールバックを渡さなくても解析は動く(後方互換)", async () => {
    fetchFeedMock.mockResolvedValue([entry("https://e.com/1")]);
    mockAllSafe();
    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true });
    expect(result.articles).toHaveLength(1);
  });

  it("guardEnabled:falseではGuardを呼ばず、全イベントにguardDone=0とguardEnabled=falseが入る", async () => {
    fetchFeedMock.mockResolvedValue([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockAllSafe();
    const events: AnalyzeProgressEvent[] = [];

    await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 2 }, (e) => events.push(e));

    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.guardEnabled === false)).toBe(true);
    expect(events.every((e) => e.guardDone === 0)).toBe(true);
    // 記事処理は全件完了する
    expect(events[events.length - 1].articlesDone).toBe(2);
  });

  it("guardEnabled:trueのイベントにはguardEnabled=trueが入る", async () => {
    fetchFeedMock.mockResolvedValue([entry("https://e.com/1")]);
    mockAllSafe();
    const events: AnalyzeProgressEvent[] = [];

    await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true }, (e) =>
      events.push(e)
    );

    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.guardEnabled === true)).toBe(true);
    expect(events[events.length - 1].guardDone).toBe(1);
  });
});
