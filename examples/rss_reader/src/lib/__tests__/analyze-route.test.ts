import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pipeline")>();
  return {
    ...actual,
    runAnalyze: vi.fn(),
  };
});

import { runAnalyze } from "@/lib/pipeline";
import { SarashinaApiError } from "@/lib/sarashina";
import { AbortedError, currentSignal } from "@/lib/request-context";
import { POST } from "@/app/api/analyze/route";
import type { AnalyzeProgressEvent, AnalyzeResult, ArticleView } from "@/lib/types";

const runAnalyzeMock = vi.mocked(runAnalyze);

function analyzeRequest(accept?: string, apiKey?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (accept) headers.Accept = accept;
  if (apiKey) headers["x-sarashina-api-key"] = apiKey;
  return new Request("http://localhost/api/analyze", {
    method: "POST",
    headers,
    body: JSON.stringify({ urls: ["https://example.com/rss.xml"], maxItems: 2 }),
  });
}

const emptyClustering = (granularity: "coarse" | "standard" | "fine") => ({
  granularity,
  k: 0,
  silhouette: null,
  clusters: [],
  assignments: {},
});

function sampleResult(): AnalyzeResult {
  return {
    articles: [
      {
        id: "a1",
        url: "https://e.com/1",
        sourceTitle: "元タイトル",
        title: "タイトル",
        summary: "要約",
        category: "テクノロジー",
        topics: ["AI"],
        publishedAt: null,
        language: "ja",
        translated: false,
        feedUrl: "https://example.com/rss.xml",
        clusterId: 0,
        projection: { x: 0.5, y: -0.5 },
      },
    ],
    clusters: [{ id: 0, name: "AI", keywords: ["AI"], size: 1, colorIndex: 0 }],
    granularity: "standard",
    clusterings: { coarse: emptyClustering("coarse"), standard: emptyClustering("standard"), fine: emptyClustering("fine") },
    layout: "none",
    cachedArticles: 0,
    excludedHarmful: 0,
    guardEnabled: false,
    warnings: [],
    fetchedAt: "2026-12-01T00:00:00.000Z",
  };
}

/** 進捗を1件発行して結果を返す実装(実パイプラインの模倣) */
function mockStreamRun(result: AnalyzeResult) {
  runAnalyzeMock.mockImplementation(async (_apiKey, _params, onProgress) => {
    const event: AnalyzeProgressEvent = {
      type: "progress",
      phase: "articles",
      percent: 50,
      message: "記事処理 1/1 件完了",
      totalArticles: 1,
      guardDone: 1,
      articlesDone: 1,
      guardEnabled: true,
    };
    onProgress?.(event);
    return result;
  });
}

beforeEach(() => {
  runAnalyzeMock.mockReset();
});

describe("POST /api/analyze", () => {
  it("Accept: application/x-ndjsonでも、APIキー無しは従来どおり401のJSONを返す", async () => {
    const res = await POST(analyzeRequest("application/x-ndjson"));
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/json");
    const data = (await res.json()) as { error?: string };
    expect(data.error).toContain("APIキーが入力されていません");
  });

  it("リクエストボディが不正なら400のJSONを返す", async () => {
    const req = new Request("http://localhost/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", "x-sarashina-api-key": "key" },
      body: JSON.stringify({ urls: [] }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("Accept: application/x-ndjsonなら進捗+resultのNDJSONストリームを返す", async () => {
    mockStreamRun(sampleResult());
    const res = await POST(analyzeRequest("application/x-ndjson", "key"));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const lines = (await res.text()).split("\n").filter((l) => l.trim().length > 0);
    expect(lines).toHaveLength(2);

    const progress = JSON.parse(lines[0]) as AnalyzeProgressEvent;
    expect(progress.type).toBe("progress");
    expect(progress.guardDone).toBe(1);
    expect(progress.articlesDone).toBe(1);

    const resultEvent = JSON.parse(lines[1]) as { type: string; result: AnalyzeResult };
    expect(resultEvent.type).toBe("result");
    expect(resultEvent.result.articles).toHaveLength(1);
    // 生の埋め込みベクトルは含まない
    expect(JSON.stringify(resultEvent)).not.toContain("embedding");
  });

  it("Acceptヘッダーが無ければ従来どおり単一JSONを返す(後方互換)", async () => {
    mockStreamRun(sampleResult());
    const res = await POST(analyzeRequest(undefined, "key"));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const data = (await res.json()) as AnalyzeResult;
    expect(data.articles).toHaveLength(1);
    // 単一JSONパスでは進捗・プレビューコールバックは渡されない
    expect(runAnalyzeMock.mock.calls[0][2]).toBeUndefined();
    expect(runAnalyzeMock.mock.calls[0][3]).toBeUndefined();
  });

  it("Sarashina APIのエラーはerrorイベント(NDJSON)として通知する", async () => {
    runAnalyzeMock.mockRejectedValue(new SarashinaApiError("無効なキーです", 401));
    const res = await POST(analyzeRequest("application/x-ndjson", "bad-key"));

    expect(res.status).toBe(200); // ストリーム自体は正常に開始する
    const lines = (await res.text()).split("\n").filter((l) => l.trim().length > 0);
    expect(lines).toHaveLength(1);
    const event = JSON.parse(lines[0]) as { type: string; error: string; status?: number };
    expect(event.type).toBe("error");
    expect(event.error).toBe("無効なキーです");
    expect(event.status).toBe(401);
  });

  it("予期しないエラーもerrorイベント(NDJSON)に変換する", async () => {
    runAnalyzeMock.mockRejectedValue(new Error("boom"));
    const res = await POST(analyzeRequest("application/x-ndjson", "key"));
    const event = JSON.parse((await res.text()).trim()) as { type: string; status?: number };
    expect(event.type).toBe("error");
    expect(event.status).toBe(500);
  });

  it("リクエストボディのguardEnabledをparamsへ渡す(省略時はfalse)", async () => {
    mockStreamRun(sampleResult());
    await POST(analyzeRequest("application/x-ndjson", "key"));
    expect(runAnalyzeMock.mock.calls[0][1].guardEnabled).toBe(false);

    const req = new Request("http://localhost/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", "x-sarashina-api-key": "key" },
      body: JSON.stringify({ urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: true }),
    });
    await POST(req);
    expect(runAnalyzeMock.mock.calls[1][1].guardEnabled).toBe(true);
  });

  it("リクエストボディのclusterGranularityをparamsへ渡す(省略時はstandard)", async () => {
    mockStreamRun(sampleResult());
    await POST(analyzeRequest("application/x-ndjson", "key"));
    expect(runAnalyzeMock.mock.calls[0][1].clusterGranularity).toBe("standard");

    const req = new Request("http://localhost/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", "x-sarashina-api-key": "key" },
      body: JSON.stringify({ urls: ["https://example.com/rss.xml"], maxItems: 2, clusterGranularity: "fine" }),
    });
    await POST(req);
    expect(runAnalyzeMock.mock.calls[1][1].clusterGranularity).toBe("fine");
  });

  it("不正なclusterGranularityは400を返す", async () => {
    const req = new Request("http://localhost/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-sarashina-api-key": "key" },
      body: JSON.stringify({ urls: ["https://example.com/rss.xml"], clusterGranularity: "huge" }),
    });
    expect((await POST(req)).status).toBe(400);
  });

  it("runAnalyzeにはリクエストの中断シグナルがAsyncLocalStorage経由で渡される", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    runAnalyzeMock.mockImplementation(async () => {
      seen = currentSignal();
      return sampleResult();
    });
    const req = new Request("http://localhost/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", "x-sarashina-api-key": "key" },
      body: JSON.stringify({ urls: ["https://example.com/rss.xml"], maxItems: 2 }),
      signal: controller.signal,
    });
    await (await POST(req)).text();
    expect(seen).toBeDefined();
    expect(seen?.aborted).toBe(false);
  });

  it("中断されたNDJSONストリームにはerrorイベントを流さない", async () => {
    const controller = new AbortController();
    runAnalyzeMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          currentSignal()?.addEventListener("abort", () => reject(new AbortedError()), { once: true });
        })
    );
    const req = new Request("http://localhost/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", "x-sarashina-api-key": "key" },
      body: JSON.stringify({ urls: ["https://example.com/rss.xml"], maxItems: 2 }),
      signal: controller.signal,
    });
    const res = await POST(req);
    setTimeout(() => controller.abort(), 0);
    const text = await res.text();
    const events = text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as { type: string });
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(events.some((e) => e.type === "result")).toBe(false);
  });

  it("中断が非AbortErrorとして届いても(signalが中断済みなら)errorイベントを流さない", async () => {
    const controller = new AbortController();
    runAnalyzeMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          currentSignal()?.addEventListener("abort", () => reject(new Error("fetch failed")), { once: true });
        })
    );
    const req = new Request("http://localhost/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", "x-sarashina-api-key": "key" },
      body: JSON.stringify({ urls: ["https://example.com/rss.xml"], maxItems: 2 }),
      signal: controller.signal,
    });
    const res = await POST(req);
    setTimeout(() => controller.abort(), 0);
    expect(await res.text()).not.toContain('"type":"error"');
  });

  it("単一JSONパスで中断されたら499を返す", async () => {
    const controller = new AbortController();
    runAnalyzeMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          currentSignal()?.addEventListener("abort", () => reject(new AbortedError()), { once: true });
        })
    );
    const req = new Request("http://localhost/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-sarashina-api-key": "key" },
      body: JSON.stringify({ urls: ["https://example.com/rss.xml"], maxItems: 2 }),
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 0);
    const res = await POST(req);
    expect(res.status).toBe(499);
  });

  it("NDJSONストリームに各記事のpreviewイベントをresultの前に含める", async () => {
    const article = (url: string): ArticleView => ({
      id: `preview:${url}`,
      url,
      sourceTitle: url,
      title: "プレビュー",
      summary: "要約",
      category: "テクノロジー",
      topics: ["AI"],
      publishedAt: null,
      language: "ja",
      translated: false,
      feedUrl: "https://example.com/rss.xml",
      clusterId: 0,
      projection: null,
    });
    runAnalyzeMock.mockImplementation(async (_apiKey, _params, onProgress, onPreview) => {
      onProgress?.({
        type: "progress",
        phase: "articles",
        percent: 50,
        message: "記事処理 1/2 件完了",
        totalArticles: 2,
        guardDone: 1,
        articlesDone: 1,
        guardEnabled: false,
      });
      onPreview?.(article("https://e.com/1"));
      onPreview?.(article("https://e.com/2"));
      return sampleResult();
    });

    const res = await POST(analyzeRequest("application/x-ndjson", "key"));
    const lines = (await res.text()).split("\n").filter((l) => l.trim().length > 0);

    expect(lines).toHaveLength(4); // progress + preview x2 + result
    const types = lines.map((l) => (JSON.parse(l) as { type: string }).type);
    expect(types).toEqual(["progress", "preview", "preview", "result"]);
    // プレビューにも埋め込みは含まれない
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    expect(lines.join("")).not.toContain("embedding");
  });
});
