import { SARASHINA_BASE_URL, type ModelName } from "./constants";
import { getRateLimiter, sleep } from "./rate-limiter";
import { currentSignal, throwIfAborted, withRequestSignal } from "./request-context";

/** 429/5xx/ネットワークエラーの総試行回数(初回含む) */
const MAX_ATTEMPTS = 5;

export class SarashinaApiError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "SarashinaApiError";
  }
}

interface JsonRequestInit {
  path: string;
  apiKey: string;
  model: ModelName;
  body: unknown;
}

function backoffMs(attempt: number): number {
  // 0.5秒, 1秒, 2秒, 4秒 の指数バックオフ
  return 500 * 2 ** attempt;
}

/** Retry-Afterヘッダー(整数秒)をそのまま尊重する。解釈できない場合のみ1秒待つ */
function parseRetryAfter(header: string | null): number {
  const sec = Number.parseInt(header ?? "", 10);
  if (!Number.isFinite(sec) || sec <= 0) return 1;
  return sec;
}

async function extractErrorDetail(res: Response): Promise<string | null> {
  try {
    const text = await res.text();
    if (!text) return null;
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      const nested = json.error;
      if (typeof nested === "string") return nested;
      if (nested && typeof nested === "object" && typeof (nested as { message?: unknown }).message === "string") {
        return (nested as { message: string }).message;
      }
      if (typeof json.message === "string") return json.message;
      if (typeof json.detail === "string") return json.detail;
    } catch {
      return text.slice(0, 300);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 429はRetry-Afterに従い、500/503とネットワークエラーは指数バックオフで再試行する。
 * 400系のその他のエラーは再試行しない。エラーメッセージにAPIキーは含めない。
 */
async function requestWithRetry<T>(
  apiKey: string,
  model: ModelName,
  path: string,
  body: unknown,
  parse: (res: Response) => T
): Promise<T> {
  const limiter = getRateLimiter(model);
  // クライアント切断時はレート制限待ち・リトライ待ち・通信をすべて打ち切る
  const signal = currentSignal();
  let lastNetworkError: unknown = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    await limiter.acquire(Date.now(), signal);
    let res: Response;
    try {
      res = await fetch(`${SARASHINA_BASE_URL}${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: withRequestSignal(120_000),
      });
    } catch (err) {
      throwIfAborted(signal);
      lastNetworkError = err;
      await sleep(backoffMs(attempt), signal);
      continue;
    }

    if (res.ok) {
      return await parse(res);
    }

    const detail = await extractErrorDetail(res);

    if (res.status === 429) {
      // Retry-Afterの整数秒を短縮せずそのまま待つ
      await sleep(parseRetryAfter(res.headers.get("Retry-After")) * 1000, signal);
      continue;
    }
    if (res.status === 500 || res.status === 503) {
      await sleep(backoffMs(attempt), signal);
      continue;
    }
    throw new SarashinaApiError(describeHttpError(res.status, detail), res.status);
  }

  if (lastNetworkError !== null) {
    throw new SarashinaApiError(
      "Sarashina APIに接続できませんでした。ネットワーク設定を確認してください。",
      undefined
    );
  }
  throw new SarashinaApiError(
    "Sarashina APIが繰り返しレート制限や障害を返し、処理を完了できませんでした。しばらく待ってから再試行してください。",
    undefined
  );
}

function describeHttpError(status: number, detail: string | null): string {
  const suffix = detail ? `: ${detail}` : "";
  switch (status) {
    case 400:
      return `Sarashina APIへのリクエストが不正です(400)${suffix}`;
    case 401:
      return "Sarashina APIキーが無効か、認証に失敗しました(401)。キーを確認してください。";
    case 403:
      return "Sarashina APIへのアクセスが許可されていません(403)。キーの権限を確認してください。";
    default:
      return `Sarashina APIエラー (HTTP ${status})${suffix}`;
  }
}

async function parseJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new SarashinaApiError("Sarashina APIの応答がJSONとして解釈できませんでした。");
  }
}

/** Chat Completionsを実行し、choices[0].message.content を返す */
export async function chatCompletion(
  apiKey: string,
  params: {
    model: ModelName;
    messages: Array<{ role: string; content: string }>;
    responseFormat?: unknown;
    temperature?: number;
  }
): Promise<string> {
  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
  };
  if (params.responseFormat !== undefined) body.response_format = params.responseFormat;
  if (params.temperature !== undefined) body.temperature = params.temperature;

  const data = (await requestWithRetry(apiKey, params.model, "/chat/completions", body, parseJson)) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.length === 0) {
    throw new SarashinaApiError("Sarashina APIの応答にテキストが含まれていませんでした。");
  }
  return content;
}

/** Embeddings(1リクエスト1テキスト)を実行する */
export async function embedText(apiKey: string, text: string): Promise<number[]> {
  const body = {
    model: "sarashina3-embedding" as const,
    input: text,
    task_type: "CLUSTERING" as const,
  };
  const data = (await requestWithRetry(apiKey, body.model, "/embeddings", body, parseJson)) as {
    data?: Array<{ embedding?: unknown }>;
  };
  const embedding = data.data?.[0]?.embedding;
  if (
    !Array.isArray(embedding) ||
    embedding.length === 0 ||
    embedding.some((v) => typeof v !== "number" || !Number.isFinite(v))
  ) {
    throw new SarashinaApiError("Sarashina APIの埋め込み応答が不正な形式でした。");
  }
  return embedding;
}

/** Rerankを実行し、(バッチ内インデックス, スコア) の配列を返す */
export async function rerankScores(
  apiKey: string,
  query: string,
  documents: string[]
): Promise<Array<{ documentId: number; score: number }>> {
  const body = {
    model: "sarashina3-rerank" as const,
    query,
    documents,
    task_type: "NEWS_RETRIEVAL" as const,
  };
  const data = (await requestWithRetry(apiKey, body.model, "/rerank", body, parseJson)) as {
    data?: Array<{ result?: Array<{ document_id?: unknown; score?: unknown }> }>;
  };
  const result = data.data?.[0]?.result;
  if (!Array.isArray(result)) {
    throw new SarashinaApiError("Sarashina APIのリランク応答が不正な形式でした。");
  }
  const scores: Array<{ documentId: number; score: number }> = [];
  for (const row of result) {
    if (typeof row?.document_id === "number" && typeof row?.score === "number") {
      scores.push({ documentId: row.document_id, score: row.score });
    }
  }
  return scores;
}

/** Translate(日英/英日のみ)を実行する */
export async function translateText(
  apiKey: string,
  text: string,
  sourceLang: "ja" | "en",
  targetLang: "ja" | "en"
): Promise<string> {
  const body = {
    text,
    source_lang: sourceLang,
    target_lang: targetLang,
  };
  const data = (await requestWithRetry(apiKey, "sarashina3.2-translate", "/translate", body, parseJson)) as {
    translated_text?: unknown;
  };
  if (typeof data.translated_text !== "string") {
    throw new SarashinaApiError("Sarashina APIの翻訳応答が不正な形式でした。");
  }
  return data.translated_text;
}

/** 音声合成を実行し、音声バイナリのResponseをそのまま返す */
export async function speechAudio(
  apiKey: string,
  params: { input: string; voice: string; speed: number; format: string }
): Promise<Response> {
  const body = {
    model: "sarashina3.2-tts" as const,
    input: params.input,
    voice: params.voice,
    response_format: params.format,
    speed: params.speed,
  };
  return requestWithRetry(apiKey, "sarashina3.2-tts", "/audio/speech", body, (res) => res);}
