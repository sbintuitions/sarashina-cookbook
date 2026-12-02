import { SarashinaApiError } from "@/lib/sarashina";
import { runAnalyze } from "@/lib/pipeline";
import { isAbortError, runWithSignal } from "@/lib/request-context";
import { AnalyzeRequestSchema, FeedUrlError, validateRssUrl } from "@/lib/validation";
import type { AnalyzeParams, AnalyzeStreamEvent } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * RSSの取得・ガード判定・翻訳・要約・クラスタリング・リランクを実行するバックエンドプロキシ。
 * APIキーはヘッダーで受け取り、Sarashina APIの呼び出しにのみ使用する。
 * 埋め込みベクトルやAPIキーをクライアントに返さない。
 * Accept: application/x-ndjson の場合は進捗イベントをNDJSONストリームで返す。
 */
export async function POST(req: Request): Promise<Response> {
  const apiKey = req.headers.get("x-sarashina-api-key")?.trim();
  if (!apiKey) {
    return Response.json({ error: "APIキーが入力されていません。サイドバーでキーを入力してください。" }, { status: 401 });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return Response.json({ error: "リクエストボディがJSONとして不正です。" }, { status: 400 });
  }

  const parsed = AnalyzeRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      { error: `リクエストの内容が不正です: ${parsed.error.issues[0]?.message ?? "入力値を確認してください"}` },
      { status: 400 }
    );
  }

  const urls: string[] = [];
  const urlErrors: string[] = [];
  for (const raw of parsed.data.urls) {
    try {
      urls.push(validateRssUrl(raw));
    } catch (err) {
      if (err instanceof FeedUrlError) urlErrors.push(err.message);
      else urlErrors.push(`URLの検証に失敗しました: ${String(raw).slice(0, 100)}`);
    }
  }
  if (urlErrors.length > 0) {
    return Response.json({ error: urlErrors.join(" / ") }, { status: 400 });
  }

  const params: AnalyzeParams = {
    urls,
    query: parsed.data.query,
    maxItems: parsed.data.maxItems,
    // APIリクエスト省略時のデフォルトはOFF(Guardを呼ばない)
    guardEnabled: parsed.data.guardEnabled,
    clusterGranularity: parsed.data.clusterGranularity,
  };

  // クライアント切断(タブを閉じる・再実行で前のリクエストを中断)をパイプライン全体へ伝える
  const abort = new AbortController();
  if (req.signal) {
    if (req.signal.aborted) abort.abort();
    else req.signal.addEventListener("abort", () => abort.abort(), { once: true });
  }

  const wantsStream = req.headers.get("accept")?.includes("application/x-ndjson") ?? false;
  if (wantsStream) return streamAnalyze(apiKey, params, abort);
  return analyzeOnce(apiKey, params, abort);
}

/** 従来どおりの単一JSONレスポンス(後方互換) */
async function analyzeOnce(apiKey: string, params: AnalyzeParams, abort: AbortController): Promise<Response> {
  try {
    const result = await runWithSignal(abort.signal, () => runAnalyze(apiKey, params));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (isAbortError(err)) return new Response(null, { status: 499 });
    return errorResponse(err);
  }
}

/** 進捗イベント + 最終result/errorを1行ずつ流すNDJSONレスポンス */
function streamAnalyze(apiKey: string, params: AnalyzeParams, abort: AbortController): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    // ストリームの読み手が居なくなったら(クライアント切断)処理を中断する
    cancel() {
      abort.abort();
    },
    async start(controller) {
      let closed = false;
      const send = (event: AnalyzeStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // クライアント切断などでエンキューできない場合は以降の送信を諦める
          closed = true;
        }
      };
      try {
        const result = await runWithSignal(abort.signal, () =>
          runAnalyze(
            apiKey,
            params,
            (progress) => send(progress),
            // 段階描画: 各記事の完了順にpreviewイベントを送る(最終resultは最後に1件)
            (article) => send({ type: "preview", article })
          )
        );
        send({ type: "result", result });
      } catch (err) {
        if (isAbortError(err) || abort.signal.aborted) {
          // 中断はエラーではない。読み手が居ないので何も送らずに閉じる
          console.info("[analyze] client disconnected; aborted remaining API calls");
        } else if (err instanceof SarashinaApiError) {
          console.error(`[analyze] Sarashina API error: ${err.message}`);
          send({
            type: "error",
            error: err.message,
            status: err.status === 401 ? 401 : err.status === 403 ? 403 : err.status === 400 ? 400 : 502,
          });
        } else {
          console.error("[analyze] unexpected error", err);
          send({
            type: "error",
            error: "記事の解析中に予期しないエラーが発生しました。しばらく待ってから再試行してください。",
            status: 500,
          });
        }
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          // すでに閉じられている場合は無視
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/** Sarashina API由来のエラーをHTTPステータスに変換する(JSONレスポンス用) */
function errorResponse(err: unknown): Response {
  if (err instanceof SarashinaApiError) {
    console.error(`[analyze] Sarashina API error: ${err.message}`);
    const status = err.status === 401 ? 401 : err.status === 403 ? 403 : err.status === 400 ? 400 : 502;
    return Response.json({ error: err.message }, { status });
  }
  console.error("[analyze] unexpected error", err);
  return Response.json(
    { error: "記事の解析中に予期しないエラーが発生しました。しばらく待ってから再試行してください。" },
    { status: 500 }
  );
}
