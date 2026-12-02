import { describe, expect, it } from "vitest";
import { readAnalyzeStream } from "../analyze-stream";
import type { AnalyzeProgressEvent, AnalyzeResult, ArticleView } from "../types";

/** チャンク列からNDJSONレスポンスを作る(チャンク境界を自由に指定できる) */
function ndjsonResponse(chunks: string[], ok = true): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, {
    status: ok ? 200 : 500,
    headers: { "content-type": "application/x-ndjson; charset=utf-8" },
  });
}

function jsonResponse(payload: unknown, ok = true): Response {
  return new Response(JSON.stringify(payload), {
    status: ok ? 200 : 401,
    headers: { "content-type": "application/json" },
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
    articles: [],
    clusters: [],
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

describe("readAnalyzeStream", () => {
  it("progress/result/errorの各行を解析して最終resultを返す", async () => {
    const progressEvents: AnalyzeProgressEvent[] = [];
    const res = ndjsonResponse([
      '{"type":"progress","phase":"feed","percent":10,"message":"取得","totalArticles":2,"guardDone":0,"articlesDone":0}\n',
      '{"type":"progress","phase":"articles","percent":50,"message":"記事処理 1/2 件完了","totalArticles":2,"guardDone":1,"articlesDone":1}\n',
      `{"type":"result","result":${JSON.stringify(sampleResult())}}\n`,
    ]);

    const outcome = await readAnalyzeStream(res, (e) => progressEvents.push(e));

    expect(outcome.error).toBeNull();
    expect(outcome.result).toEqual(sampleResult());
    expect(progressEvents).toHaveLength(2);
    expect(progressEvents[0].phase).toBe("feed");
    expect(progressEvents[1].guardDone).toBe(1);
  });

  it("チャンク境界でNDJSON行が分断されても正しく復元する", async () => {
    const progressEvents: AnalyzeProgressEvent[] = [];
    const line = '{"type":"progress","phase":"articles","percent":50,"message":"記事処理 1/2 件完了","totalArticles":2,"guardDone":1,"articlesDone":1}';
    const res = ndjsonResponse([line.slice(0, 30), line.slice(30, 77), line.slice(77) + "\n"]);

    const outcome = await readAnalyzeStream(res, (e) => progressEvents.push(e));

    expect(outcome.result).toBeNull();
    expect(progressEvents).toHaveLength(1);
    expect(progressEvents[0].articlesDone).toBe(1);
    expect(progressEvents[0].message).toBe("記事処理 1/2 件完了");
  });

  it("マルチバイト文字がバイト境界で分断されてもUTF-8として復元する", async () => {
    const encoder = new TextEncoder();
    const line = `{"type":"progress","phase":"articles","percent":30,"message":"安全判定 🎉のみんなへ","totalArticles":1,"guardDone":1,"articlesDone":0}`;
    const bytes = encoder.encode(line + "\n");
    // 日本語+絵文字を含むバイト列を3分割する
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, 60));
          controller.enqueue(bytes.slice(60, 121));
          controller.enqueue(bytes.slice(121));
          controller.close();
        },
      }),
      { headers: { "content-type": "application/x-ndjson" } }
    );

    const progressEvents: AnalyzeProgressEvent[] = [];
    await readAnalyzeStream(res, (e) => progressEvents.push(e));

    expect(progressEvents).toHaveLength(1);
    expect(progressEvents[0].message).toBe("安全判定 🎉のみんなへ");
  });

  it("errorイベントはerror/statusとして返り、resultはnullのまま", async () => {
    const progressEvents: AnalyzeProgressEvent[] = [];
    const res = ndjsonResponse([
      '{"type":"progress","phase":"feed","percent":5,"message":"取得中","totalArticles":0,"guardDone":0,"articlesDone":0}\n',
      '{"type":"error","error":"無効なキーです","status":401}\n',
    ]);

    const outcome = await readAnalyzeStream(res, (e) => progressEvents.push(e));

    expect(outcome.result).toBeNull();
    expect(outcome.error).toBe("無効なキーです");
    expect(outcome.status).toBe(401);
    expect(progressEvents).toHaveLength(1);
  });

  it("最終行に改行がなくても読み捨てしない", async () => {
    const res = ndjsonResponse([`{"type":"result","result":${JSON.stringify(sampleResult())}}`]);
    const outcome = await readAnalyzeStream(res, () => {});
    expect(outcome.result).toEqual(sampleResult());
  });

  it("通常JSONレスポンスでも従来どおり解析する(後方互換)", async () => {
    const ok = await readAnalyzeStream(jsonResponse(sampleResult()), () => {});
    expect(ok.result).toEqual(sampleResult());
    expect(ok.error).toBeNull();

    const ng = await readAnalyzeStream(jsonResponse({ error: "APIキーが不正です" }, false), () => {});
    expect(ng.result).toBeNull();
    expect(ng.error).toBe("APIキーが不正です");
    expect(ng.status).toBe(401);
  });

  it("空行やJSONとして不正な行は無視して読み進める", async () => {
    const progressEvents: AnalyzeProgressEvent[] = [];
    const res = ndjsonResponse([
      "\n",
      "not-json\n",
      '{"type":"progress","phase":"done","percent":100,"message":"完了","totalArticles":1,"guardDone":1,"articlesDone":1}\n',
      "\n",
    ]);
    const outcome = await readAnalyzeStream(res, (e) => progressEvents.push(e));
    expect(progressEvents).toHaveLength(1);
    expect(progressEvents[0].percent).toBe(100);
    // resultもerrorも無いストリームはエラー扱い
    expect(outcome.result).toBeNull();
    expect(outcome.error).not.toBeNull();
  });

  it("ストリームが途中で切断されても例外にならずエラーを返す", async () => {
    const broken = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"type":"progress","phase":"feed","percent":5,"message":"a","totalArticles":0,"guardDone":0,"articlesDone":0}\n'));
          controller.error(new Error("network down"));
        },
      }),
      { headers: { "content-type": "application/x-ndjson" } }
    );

    const outcome = await readAnalyzeStream(broken, () => {});
    expect(outcome.result).toBeNull();
    expect(outcome.error).not.toBeNull();
  });

  it("previewイベントをonPreviewへ逐次渡し、resultは最後に返す", async () => {
    const article1: ArticleView = previewArticle("https://e.com/1");
    const article2: ArticleView = previewArticle("https://e.com/2");
    const progressEvents: AnalyzeProgressEvent[] = [];
    const previews: ArticleView[] = [];
    const res = ndjsonResponse([
      `${JSON.stringify({ type: "progress", phase: "feed", percent: 10, message: "取得", totalArticles: 2, guardDone: 0, articlesDone: 0, guardEnabled: false })}\n`,
      `${JSON.stringify({ type: "preview", article: article1 })}\n`,
      `${JSON.stringify({ type: "preview", article: article2 })}\n`,
      `{"type":"result","result":${JSON.stringify(sampleResult())}}\n`,
    ]);

    const outcome = await readAnalyzeStream(res, (e) => progressEvents.push(e), (a) => previews.push(a));

    expect(outcome.result).toEqual(sampleResult());
    expect(outcome.error).toBeNull();
    expect(previews).toEqual([article1, article2]);
    expect(progressEvents).toHaveLength(1);
  });

  it("preview行がチャンク境界・バイト境界で分断されても復元する", async () => {
    const encoder = new TextEncoder();
    const article = previewArticle("https://e.com/1", "🎉を含むタイトル");
    const line = `${JSON.stringify({ type: "preview", article })}\n`;
    const bytes = encoder.encode(line);
    // マルチバイト文字を含むバイト列を3分割する
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, 40));
          controller.enqueue(bytes.slice(40, 95));
          controller.enqueue(bytes.slice(95));
          controller.close();
        },
      }),
      { headers: { "content-type": "application/x-ndjson" } }
    );

    const previews: ArticleView[] = [];
    await readAnalyzeStream(res, () => {}, (a) => previews.push(a));

    expect(previews).toHaveLength(1);
    expect(previews[0]).toEqual(article);
  });

  it("onPreview未指定でもpreviewイベントを無視してresultを返す(後方互換)", async () => {
    const res = ndjsonResponse([
      `${JSON.stringify({ type: "preview", article: previewArticle("https://e.com/1") })}\n`,
      `{"type":"result","result":${JSON.stringify(sampleResult())}}\n`,
    ]);

    const outcome = await readAnalyzeStream(res, () => {});

    expect(outcome.result).toEqual(sampleResult());
    expect(outcome.error).toBeNull();
  });

  it("previewイベントだけのストリームはresult無しとしてエラーを返す", async () => {
    const res = ndjsonResponse([`${JSON.stringify({ type: "preview", article: previewArticle("https://e.com/1") })}\n`]);
    const previews: ArticleView[] = [];
    const outcome = await readAnalyzeStream(res, () => {}, (a) => previews.push(a));
    expect(previews).toHaveLength(1);
    expect(outcome.result).toBeNull();
    expect(outcome.error).not.toBeNull();
  });
});

function previewArticle(url: string, title = "プレビュー記事"): ArticleView {
  return {
    id: `preview:${url}`,
    url,
    sourceTitle: url,
    title,
    summary: "要約",
    category: "テクノロジー",
    topics: ["AI"],
    publishedAt: null,
    language: "ja",
    translated: false,
    feedUrl: "https://example.com/rss.xml",
    clusterId: 0,
    projection: null,
  };
}
