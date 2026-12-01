import { ReadableStream } from 'node:stream/web';
import { askStreaming, completedHistory, type ChatMessage, type ChatProgress } from './chat';
import { config } from '@grafana/runtime';

jest.mock('@grafana/runtime', () => ({ config: { appSubUrl: '', bootData: { user: { login: 'anonymous' } } } }));

Object.assign(globalThis, { ReadableStream });
const encoder = new TextEncoder();

function responseWith(...chunks: string[]) {
  return {
    ok: true,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
        controller.close();
      },
    }),
  } as unknown as Response;
}

describe('streaming chat transport', () => {
  it('posts to the app resource and preserves progress/complete SSE events', async () => {
    const progress: ChatProgress[] = [];
    const fetcher = jest.fn().mockResolvedValue(responseWith(
      'event: progress\ndata: {"round":1,"tool_name":"system_status","status":"running","elapsed_seconds":0}\n\n',
      'event: progress\ndata: {"round":1,"tool_name":"system_status","status":"ok",',
      '"elapsed_seconds":1.2}\n\nevent: complete\ndata: {"content":"回答","queries":[],"evidence":[]}\n\n',
    ));
    const answer = await askStreaming({ question: '状態', history: [] }, {
      fetchImpl: fetcher,
      onProgress: (item) => progress.push(item),
    });
    expect(fetcher).toHaveBeenCalledWith('/api/plugins/sbintuitions-monitor-app/resources/chat/stream', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Accept: 'text/event-stream' }),
      body: JSON.stringify({ question: '状態', history: [] }),
    }));
    expect(progress).toHaveLength(2);
    expect(answer).toMatchObject({ answer: '回答', queries: [], evidence: [] });
  });

  it('prefixes the app resource once with the configured sub-url', async () => {
    config.appSubUrl = '/grafana/';
    const fetcher = jest.fn().mockResolvedValue(responseWith(
      'event: complete\ndata: {"content":"回答","queries":[],"evidence":[]}\n\n',
    ));
    await askStreaming({ question: '状態' }, { fetchImpl: fetcher });
    expect(fetcher).toHaveBeenCalledWith(
      '/grafana/api/plugins/sbintuitions-monitor-app/resources/chat/stream',
      expect.any(Object),
    );
    config.appSubUrl = '';
  });

  it('returns the SSE error payload as a failure', async () => {
    const fetcher = jest.fn().mockResolvedValue(responseWith('event: error\ndata: {"message":"failed"}\n\n'));
    await expect(askStreaming({ question: '状態' }, { fetchImpl: fetcher })).rejects.toEqual({ message: 'failed' });
  });
});

describe('completedHistory', () => {
  it('retains only the latest eight usable complete pairs from long histories', () => {
    const messages = Array.from({ length: 12 }, (_, index): ChatMessage[] => [
      { role: 'user', content: `question ${index + 1}` },
      { role: 'assistant', content: `answer ${index + 1}` },
    ]).flat();
    messages.splice(4, 2);
    messages.push({ role: 'user', content: 'unanswered' });
    const history = completedHistory(messages);
    expect(history).toHaveLength(16);
    expect(history[0]).toEqual({ role: 'user', content: 'question 5' });
    expect(history.at(-1)).toEqual({ role: 'assistant', content: 'answer 12' });
    expect(history).not.toContainEqual({ role: 'user', content: 'unanswered' });
  });
});
