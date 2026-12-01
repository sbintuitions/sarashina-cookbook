import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  askStreaming,
  clearStoredMessages,
  completedHistory,
  describeError,
  loadStoredMessages,
  storeMessages,
  type ChatMessage,
  type ChatProgress,
  type ChatRequest,
} from '../utils/chat';

export const GREETING: ChatMessage = {
  role: 'assistant',
  content: 'Sarashinaエージェントです。Prometheusの調査ができます。',
};

type Snapshot = {
  messages: ChatMessage[];
  input: string;
  busy: boolean;
  progress: ChatProgress[];
  notice: string | null;
};

/** A controller can outlive a drawer mount and retains in-flight requests and drafts. */
export function createAgentChat() {
  const stored = loadStoredMessages<ChatMessage>();
  let state: Snapshot = {
    messages: stored.length ? [GREETING, ...stored] : [GREETING],
    input: '', busy: false, progress: [], notice: null,
  };
  const listeners = new Set<() => void>();
  let busy = false;
  let generation = 0;
  let activeRequest: {
    controller: AbortController;
    generation: number;
    optimistic: ChatMessage;
  } | null = null;

  const update = (next: Partial<Snapshot>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };
  const setInput = (value: string) => update({ input: value });
  const writeMessages = (next: ChatMessage[]) => {
    const saved = next.filter((message) => message !== GREETING);
    if (saved.at(-1)?.role === 'user') {
      saved.pop();
    }
    let notice = state.notice;
    if (saved.length) {
      if (!storeMessages(saved)) {
        notice = 'ブラウザに会話履歴を保存できませんでした。';
      }
    } else {
      clearStoredMessages();
    }
    update({ messages: next, notice });
  };

  const send = async (explicitQuestion?: string, timeRange?: ChatRequest['time_range']) => {
    const question = (explicitQuestion ?? state.input).trim();
    if (!question || busy) {
      return;
    }
    const requestGeneration = generation;
    const history = completedHistory(state.messages.filter((message) => message !== GREETING));
    const controller = new AbortController();
    const optimistic: ChatMessage = { role: 'user', content: question };
    activeRequest = { controller, generation: requestGeneration, optimistic };
    busy = true;
    update({ busy: true, progress: [], notice: null });
    writeMessages([...state.messages, optimistic]);
    if (state.input.trim() === question) {
      setInput('');
    }
    try {
      const response = await askStreaming({ question, history, ...(timeRange ? { time_range: timeRange } : {}) }, {
        abortSignal: controller.signal,
        onProgress: (item) => {
          if (generation === requestGeneration) {
            update({ progress: [...state.progress, item] });
          }
        },
      });
      if (generation !== requestGeneration) {
        return;
      }
      writeMessages([...state.messages, {
        role: 'assistant', content: response.answer, queries: response.queries, evidence: response.evidence,
      }]);
    } catch (error) {
      if (generation !== requestGeneration) {
        return;
      }
      writeMessages([...state.messages, { role: 'assistant', content: describeError(error).title, error: describeError(error) }]);
    } finally {
      if (generation === requestGeneration) {
        activeRequest = null;
        busy = false;
        update({ busy: false, progress: [] });
      }
    }
  };

  const cancel = () => {
    const active = activeRequest;
    if (!active) {
      return;
    }
    generation += 1;
    activeRequest = null;
    active.controller.abort();
    const index = state.messages.findIndex((message) => message === active.optimistic);
    if (index >= 0 && state.messages[index + 1]?.role !== 'assistant') {
      writeMessages(state.messages.filter((message) => message !== active.optimistic));
    }
    busy = false;
    update({ busy: false, progress: [] });
  };

  const clearConversation = () => {
    generation += 1;
    activeRequest?.controller.abort();
    activeRequest = null;
    busy = false;
    update({ busy: false, progress: [], notice: null, input: '' });
    writeMessages([GREETING]);
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    destroy: () => {
      generation += 1;
      activeRequest?.controller.abort();
      activeRequest = null;
    },
    setInput,
    send,
    cancel,
    clearConversation,
  };
}

export type AgentChatSession = ReturnType<typeof createAgentChat>;

export function useAgentChat(session?: AgentChatSession) {
  const [owned] = useState(() => session ? undefined : createAgentChat());
  const active = session ?? owned!;
  useEffect(() => () => { owned?.destroy(); }, [owned]);
  const snapshot = useSyncExternalStore(active.subscribe, active.getSnapshot, active.getSnapshot);
  return {
    ...snapshot,
    setInput: active.setInput,
    send: active.send,
    cancel: active.cancel,
    clearConversation: active.clearConversation,
  };
}
