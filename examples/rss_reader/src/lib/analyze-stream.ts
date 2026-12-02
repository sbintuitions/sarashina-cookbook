import type { AnalyzeProgressEvent, AnalyzeResult, AnalyzeStreamEvent, ArticleView } from "./types";

/** readAnalyzeStreamの結果。result/errorは同時に成立しない */
export interface AnalyzeStreamOutcome {
  result: AnalyzeResult | null;
  error: string | null;
  status?: number;
}

/**
 * /api/analyze のレスポンスを読み、進捗イベントをonProgressへ、
 * 記事ごとの暫定表示イベントをonPreviewへ(指定があれば)逐次渡しながら
 * 最終的なresultまたはerrorを返す。
 * - NDJSONレスポンス: ReadableStream + TextDecoderで行バッファリングし、
 *   チャンク境界に跨がるNDJSON行・マルチバイト文字も正しく扱う
 * - 通常JSONレスポンス(旧サーバー等): 従来どおりJSONとして解析する
 */
export async function readAnalyzeStream(
  res: Response,
  onProgress: (event: AnalyzeProgressEvent) => void,
  onPreview?: (article: ArticleView) => void
): Promise<AnalyzeStreamOutcome> {
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/x-ndjson")) {
    return readPlainJson(res);
  }

  const outcome: AnalyzeStreamOutcome = { result: null, error: null };
  const reader = res.body?.getReader();
  if (!reader) {
    return { result: null, error: "応答の読み取りに失敗しました。", status: res.status };
  }

  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      // 最終行は末尾に改行が来ていない(次チャンクで完結する)可能性があるため保持
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        applyLine(outcome, line, onProgress, onPreview);
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) applyLine(outcome, buffer, onProgress, onPreview);
  } catch {
    if (outcome.result === null && outcome.error === null) {
      outcome.error = "解析の進捗の受信中に接続が切断されました。";
    }
  } finally {
    reader.releaseLock();
  }

  if (outcome.result === null && outcome.error === null) {
    outcome.error = "解析結果を取得できませんでした。";
  }
  return outcome;
}

function applyLine(
  outcome: AnalyzeStreamOutcome,
  line: string,
  onProgress: (event: AnalyzeProgressEvent) => void,
  onPreview?: (article: ArticleView) => void
): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  let event: AnalyzeStreamEvent;
  try {
    event = JSON.parse(trimmed) as AnalyzeStreamEvent;
  } catch {
    return; // 不完全な行は無視
  }
  if (event.type === "progress") {
    onProgress(event);
  } else if (event.type === "preview") {
    onPreview?.(event.article);
  } else if (event.type === "result") {
    outcome.result = event.result;
  } else if (event.type === "error") {
    outcome.error = event.error;
    outcome.status = event.status;
  }
}

/** Acceptヘッダーを無視して単一JSONを返した場合の後方互換パス */
async function readPlainJson(res: Response): Promise<AnalyzeStreamOutcome> {
  const data = (await res.json().catch(() => null)) as (AnalyzeResult & { error?: string }) | null;
  if (!res.ok || data === null) {
    return {
      result: null,
      error: data?.error ?? `解析に失敗しました (HTTP ${res.status})`,
      status: res.status,
    };
  }
  return { result: data, error: null };
}
