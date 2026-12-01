import React, { memo, useMemo } from 'react';
import type { ChatMessage, ChatProgress } from '../utils/chat';
import { exploreUrl, renderMarkdown } from '../utils/markdown';

export const AnswerView = memo(function AnswerView({ message }: { message: ChatMessage }) {
  const html = useMemo(() => message.role === 'assistant' ? renderMarkdown(message.content) : '', [message]);
  return <>
    <div role={message.error ? 'alert' : undefined} data-testid={message.role === 'assistant' ? 'chat-answer-markdown' : undefined}>
      {message.role === 'assistant'
        ? <div dangerouslySetInnerHTML={{ __html: html }} />
        : message.content}
    </div>
    {(message.queries || []).map((query, index) => <div key={`${query.expr}-${index}`} style={{ maxWidth: '100%' }}>
      <code style={{ display: 'inline-block', boxSizing: 'border-box', maxWidth: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{query.expr}</code>{' '}
      {query.observed_at && <small>観測時刻: {query.observed_at}{' '}</small>}
      {exploreUrl(query.url) && <a href={exploreUrl(query.url)} target="_blank" rel="noreferrer noopener">Explore</a>}
    </div>)}
    {(message.evidence || []).map((tool, index) => <details key={`${tool.id}-${index}`}>
      <summary>{tool.name} · {tool.status} · {tool.elapsed_seconds.toFixed(2)}秒</summary>
      <pre style={{ boxSizing: 'border-box', maxWidth: '100%', overflowX: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(tool.arguments, null, 2)}</pre>
    </details>)}
  </>;
});

export function InvestigationProgress({ progress }: { progress: ChatProgress[] }) {
  const latest = progress.at(-1);
  return latest ? <div role="status">Round {latest.round} · {latest.tool_name} · {latest.status}</div> : null;
}

export const MessageRow = memo(function MessageRow({ message }: { message: ChatMessage }) {
  return <div style={{ margin: '12px 0', overflowWrap: 'anywhere' }}>
    <strong>{message.role === 'user' ? 'あなた' : 'Sarashina'}</strong>
    <AnswerView message={message} />
  </div>;
});
