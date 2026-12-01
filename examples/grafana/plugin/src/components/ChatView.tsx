import React from 'react';
import { MessageRow, InvestigationProgress } from './AnswerView';
import { useAgentChat, type AgentChatSession } from './useAgentChat';
import type { Handoff } from '../utils/handoff';

type Props = {
  handoff?: Handoff;
  compact?: boolean;
  onHandoffSent?: (handoff: Handoff) => void;
  session?: AgentChatSession;
};

/** The same stateful chat body is used by the full-page fallback and overlay drawer. */
export function ChatView({ handoff, compact = false, onHandoffSent, session }: Props) {
  const chat = useAgentChat(session);
  const timeRangeUsedFor = React.useRef<string | undefined>();

  React.useEffect(() => {
    if (handoff) {
      chat.setInput(handoff.question);
    }
  }, [chat.setInput, handoff]);

  const send = () => {
    if (!chat.input.trim() || chat.busy) {
      return;
    }
    const isFirstHandoffSend = Boolean(handoff && timeRangeUsedFor.current !== handoff.nonce);
    const timeRange = isFirstHandoffSend ? handoff?.time_range : undefined;
    if (isFirstHandoffSend && handoff) {
      timeRangeUsedFor.current = handoff.nonce;
      onHandoffSent?.(handoff);
    }
    void chat.send(undefined, timeRange);
  };

  return (
    <div data-testid={compact ? 'sarashina-drawer-chat' : 'chat-container'} role="log" aria-label="Sarashinaチャット" style={{
      display: 'flex', flexDirection: 'column', height: compact ? '100%' : 'calc(100vh - 110px)',
      minHeight: compact ? 0 : 420, fontSize: 14, lineHeight: 1.7,
    }}>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8 }}>
        {chat.messages.map((message, index) => <MessageRow key={`${index}-${message.content.slice(0, 16)}`} message={message} />)}
        {chat.busy && <div role="status" aria-live="polite"><InvestigationProgress progress={chat.progress} />Sarashinaが調査中…</div>}
      </div>
      {chat.notice && <div role="status">{chat.notice}</div>}
      <form onSubmit={(event) => { event.preventDefault(); send(); }} style={{ borderTop: '1px solid rgba(128,128,128,.35)', padding: 8 }}>
        <textarea aria-label="Sarashinaへの質問" rows={3} style={{ width: '100%', padding: 8, boxSizing: 'border-box', resize: 'vertical' }} value={chat.input}
          placeholder="Prometheusの状態やPromQLについて質問 (Ctrl+Enterで送信)"
          onChange={(event) => chat.setInput(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              send();
            }
          }} />
        <button type="submit" disabled={chat.busy || !chat.input.trim()}>{chat.busy ? '実行中…' : '送信'}</button>
        {chat.busy && <button type="button" onClick={chat.cancel}>キャンセル</button>}
        <button type="button" onClick={chat.clearConversation} disabled={chat.busy}>会話を消去</button>
      </form>
    </div>
  );
}
