import { config } from '@grafana/runtime';
import { withAppSubUrl } from './constants';

export type ChatError = { title: string; detail?: string; canRetry: boolean };
export type Query = { expr: string; url: string; observed_at?: string };
export type ToolEvidence = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: string;
  elapsed_seconds: number;
};
export type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  queries?: Query[];
  evidence?: ToolEvidence[];
  error?: ChatError;
};
export type ChatProgress = { round: number; tool_name: string; status: string; elapsed_seconds: number };
export type ChatResponse = { answer: string; queries?: Query[]; evidence?: ToolEvidence[] };
export type ChatRequest = {
  question: string;
  history?: Array<Pick<ChatMessage, 'role' | 'content'>>;
  dashboard_uid?: string;
  time_range?: { from: string; to: string };
};

const STREAM_URL = '/api/plugins/sbintuitions-monitor-app/resources/chat/stream';

function isProgress(value: unknown): value is ChatProgress {
  const item = value as Partial<ChatProgress> | null;
  return Boolean(item && typeof item.round === 'number' && typeof item.tool_name === 'string' &&
    typeof item.status === 'string' && typeof item.elapsed_seconds === 'number');
}

export function normalizeChatResponse(value: unknown): ChatResponse {
  const item = value as Record<string, unknown> | null;
  if (!item || typeof item.answer !== 'string' || !item.answer.trim()) {
    throw new Error('回答本文を取得できませんでした。もう一度お試しください。');
  }
  return {
    answer: item.answer,
    queries: Array.isArray(item.queries) ? item.queries as Query[] : [],
    evidence: Array.isArray(item.evidence) ? item.evidence as ToolEvidence[] : [],
  };
}

/** Consume POSTed SSE incrementally; Grafana 12 rejects unsupported resource paths. */
export async function askStreaming(request: ChatRequest, options: {
  onProgress?: (progress: ChatProgress) => void;
  abortSignal?: AbortSignal;
  fetchImpl?: typeof fetch;
} = {}): Promise<ChatResponse> {
  const response = await (options.fetchImpl ?? fetch)(withAppSubUrl(STREAM_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(request),
    signal: options.abortSignal,
  });
  if (!response.ok) {
    const body = await response.text();
    throw Object.assign(new Error(body), { status: response.status });
  }
  if (!response.body) {
    throw new Error('調査の進行状況を受信できませんでした。');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let complete: ChatResponse | undefined;
  let terminalError: unknown;
  const processFrame = (frame: string) => {
    let event = '';
    const data: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).trimStart());
      }
    }
    if (!event || !data.length) {
      return;
    }
    const payload: unknown = JSON.parse(data.join('\n'));
    if (event === 'progress' && isProgress(payload)) {
      options.onProgress?.(payload);
    } else if (event === 'complete' && payload && typeof payload === 'object') {
      const item = payload as Record<string, unknown>;
      complete = normalizeChatResponse({ answer: item.content, queries: item.queries, evidence: item.evidence });
    } else if (event === 'error') {
      terminalError = payload;
    }
  };
  try {
    while (complete === undefined && terminalError === undefined) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';
      frames.forEach(processFrame);
      if (done) {
        if (buffer.trim()) {
          processFrame(buffer);
        }
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (terminalError !== undefined) {
    throw terminalError;
  }
  if (!complete) {
    throw new Error('回答本文を取得できませんでした。もう一度お試しください。');
  }
  return complete;
}

export function completedHistory(messages: ChatMessage[]) {
  const history: Array<Pick<ChatMessage, 'role' | 'content'>> = [];
  for (let index = 0; index < messages.length; index += 1) {
    const user = messages[index];
    const answer = messages[index + 1];
    if (user.role === 'user' && answer?.role === 'assistant' && !answer.error && answer.content) {
      history.push({ role: user.role, content: user.content }, { role: answer.role, content: answer.content });
      index += 1;
    }
  }
  return history.slice(-16);
}

export function describeError(value: unknown): ChatError {
  const error = value as { message?: string; status?: number };
  const status = error?.status;
  const detail = typeof error?.message === 'string' ? error.message : String(value);
  if (status === 401 || status === 403) {
    return { title: '認証・権限エラー: 管理者に設定とロールを確認してください。', detail, canRetry: status === 403 };
  }
  if (status === 429) {
    return { title: 'リクエストが集中しています。少し待ってから再試行してください。', detail, canRetry: true };
  }
  if (status === 502 || status === 503 || status === 504) {
    return { title: 'Sarashinaバックエンドが一時的に利用できません。', detail, canRetry: true };
  }
  return { title: detail || '不明なエラーが発生しました。', canRetry: true };
}

export const CHAT_STORAGE_KEY = 'sarashina-agent-chat';
export const MAX_STORED_MESSAGES = 100;
export const chatStorageKey = (userLogin: string) => `${CHAT_STORAGE_KEY}:${encodeURIComponent(userLogin)}`;
const currentUserLogin = () => config?.bootData?.user?.login || 'anonymous';

export function loadStoredMessages<T>(userLogin = currentUserLogin()): T[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(chatStorageKey(userLogin)) || '[]');
    return Array.isArray(parsed) ? parsed.slice(-MAX_STORED_MESSAGES) as T[] : [];
  } catch {
    return [];
  }
}

export function storeMessages<T>(messages: T[], userLogin = currentUserLogin()): boolean {
  try {
    localStorage.setItem(chatStorageKey(userLogin), JSON.stringify(messages.slice(-100)));
    return true;
  } catch {
    return false;
  }
}

export function clearStoredMessages(userLogin = currentUserLogin()) {
  try {
    localStorage.removeItem(chatStorageKey(userLogin));
  } catch {
    // Storage may be blocked in private browsing.
  }
}
