import { act, renderHook, waitFor } from '@testing-library/react';
import { useAgentChat } from './useAgentChat';
import { askStreaming, type ChatMessage, type ChatResponse } from '../utils/chat';

jest.mock('@grafana/runtime', () => ({ config: { bootData: { user: { login: 'anonymous' } } } }));
jest.mock('../utils/chat', () => {
  const actual = jest.requireActual('../utils/chat');
  return { ...actual, askStreaming: jest.fn() };
});
const ask = askStreaming as jest.MockedFunction<typeof askStreaming>;

describe('useAgentChat', () => {
  beforeEach(() => {
    localStorage.clear();
    ask.mockReset();
  });

  it('uses the SSE transport and persists the completed local history', async () => {
    let progressCallback: ((value: unknown) => void) | undefined;
    ask.mockImplementation(async (_request, options): Promise<ChatResponse> => {
      progressCallback = options?.onProgress as (value: unknown) => void;
      return { answer: '完了', queries: [], evidence: [] };
    });
    const { result } = renderHook(() => useAgentChat());
    act(() => result.current.setInput('CPUを調べて'));
    await act(async () => {
      await result.current.send();
    });
    expect(ask).toHaveBeenCalledWith({ question: 'CPUを調べて', history: [] }, expect.objectContaining({ onProgress: expect.any(Function) }));
    expect(result.current.messages.at(-1)).toMatchObject({ role: 'assistant', content: '完了' });
    expect(localStorage.getItem('sarashina-agent-chat:anonymous')).toContain('CPUを調べて');
    act(() => progressCallback?.({ round: 1, tool_name: 'query', status: 'ok', elapsed_seconds: 0.1 }));
    expect(result.current.progress).toHaveLength(1);
  });

  it('forwards a structured panel time range to the streaming request', async () => {
    ask.mockResolvedValue({ answer: '完了', queries: [], evidence: [] });
    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('GPU', { from: '2026-11-27T01:00:00.000Z', to: '2026-11-27T02:00:00.000Z' });
    });
    expect(ask).toHaveBeenCalledWith({
      question: 'GPU',
      history: [],
      time_range: { from: '2026-11-27T01:00:00.000Z', to: '2026-11-27T02:00:00.000Z' },
    }, expect.any(Object));
  });

  it('the tenth request forwards only the latest eight completed pairs', async () => {
    ask.mockImplementation(async (request): Promise<ChatResponse> => ({
      answer: `answer to ${request.question}`, queries: [], evidence: [],
    }));
    const { result } = renderHook(() => useAgentChat());
    for (let index = 1; index <= 10; index += 1) {
      await act(async () => {
        await result.current.send(`question ${index}`);
      });
    }
    const history = ask.mock.calls[9][0].history;
    expect(history).toHaveLength(16);
    expect(history?.[0]).toEqual({ role: 'user', content: 'question 2' });
    expect(history?.at(-1)).toEqual({ role: 'assistant', content: 'answer to question 9' });
  });

  it('restored histories are bounded to the latest eight complete pairs', async () => {
    const restored = Array.from({ length: 20 }, (_, index): ChatMessage[] => [
      { role: 'user', content: `restored question ${index + 1}` },
      { role: 'assistant', content: `restored answer ${index + 1}` },
    ]).flat();
    localStorage.setItem('sarashina-agent-chat:anonymous', JSON.stringify(restored));
    ask.mockResolvedValue({ answer: '最新の回答', queries: [], evidence: [] });
    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('new question');
    });
    const request = ask.mock.calls[0][0];
    expect(request.history).toHaveLength(16);
    expect(request.history?.[0]).toEqual({ role: 'user', content: 'restored question 13' });
    expect(request.history?.at(-1)).toEqual({ role: 'assistant', content: 'restored answer 20' });
    expect(request.question).toBe('new question');
  });

  it('cancels only its unanswered turn, ignores late responses, and preserves a newer draft', async () => {
    const previous = [
      { role: 'user', content: 'previous question' },
      { role: 'assistant', content: 'previous answer' },
    ];
    localStorage.setItem('sarashina-agent-chat:anonymous', JSON.stringify(previous));
    let resolveFirst!: (response: ChatResponse) => void;
    ask.mockReturnValue(new Promise((resolve) => { resolveFirst = resolve; }));
    const { result } = renderHook(() => useAgentChat());
    act(() => result.current.setInput('question to cancel'));
    act(() => { void result.current.send(); });
    await waitFor(() => expect(result.current.busy).toBe(true));
    const firstSignal = ask.mock.calls[0][1]?.abortSignal;
    act(() => result.current.setInput('new draft'));
    act(() => result.current.cancel());
    expect(firstSignal?.aborted).toBe(true);
    expect(result.current.busy).toBe(false);
    expect(result.current.input).toBe('new draft');
    expect(result.current.messages.map(({ role, content }) => ({ role, content }))).toEqual([
      expect.objectContaining({ role: 'assistant' }),
      ...previous,
    ]);
    expect(result.current.messages.some((message) => message.error)).toBe(false);
    expect(JSON.parse(localStorage.getItem('sarashina-agent-chat:anonymous') || '[]')).toEqual(previous);

    ask.mockResolvedValue({ answer: 'next answer', queries: [], evidence: [] });
    await act(async () => { await result.current.send('next question'); });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1][1]?.abortSignal).not.toBe(firstSignal);
    expect(result.current.messages.at(-1)?.content).toBe('next answer');
    expect(result.current.input).toBe('new draft');
    await act(async () => { resolveFirst({ answer: 'stale answer' }); });
    expect(result.current.messages.some((message) => message.content === 'stale answer')).toBe(false);
    expect(result.current.messages.some((message) => message.content === 'next answer')).toBe(true);
  });

  it('aborts on unmount without persisting a dangling optimistic turn', async () => {
    let resolveRequest!: (response: ChatResponse) => void;
    ask.mockReturnValue(new Promise((resolve) => { resolveRequest = resolve; }));
    const { result, unmount } = renderHook(() => useAgentChat());
    act(() => { void result.current.send('question left pending'); });
    await waitFor(() => expect(result.current.busy).toBe(true));
    const signal = ask.mock.calls[0][1]?.abortSignal;
    expect(JSON.parse(localStorage.getItem('sarashina-agent-chat:anonymous') || '[]')).toEqual([]);
    unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => { resolveRequest({ answer: 'late after unmount' }); });
    expect(JSON.parse(localStorage.getItem('sarashina-agent-chat:anonymous') || '[]')).toEqual([]);
  });

  it('awaits a streaming request without clearing busy early', async () => {
    let resolve!: (response: ChatResponse) => void;
    ask.mockReturnValue(new Promise((done) => { resolve = done; }));
    const { result } = renderHook(() => useAgentChat());
    act(() => result.current.setInput('GPU'));
    act(() => { void result.current.send(); });
    await waitFor(() => expect(result.current.busy).toBe(true));
    act(() => { void result.current.send(); });
    expect(ask).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ answer: '安定' }); });
    await waitFor(() => expect(result.current.busy).toBe(false));
  });
});
