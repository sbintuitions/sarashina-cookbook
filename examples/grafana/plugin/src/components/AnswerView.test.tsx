import React from 'react';
import { render, screen } from '@testing-library/react';
import { AnswerView } from './AnswerView';

jest.mock('@grafana/runtime', () => ({ config: { appSubUrl: '' } }));

it('sanitizes model markdown and keeps safe Explore links', () => {
  render(<AnswerView message={{ role: 'assistant', content: '**結果**\n<script>alert(1)</script>\n[悪い](https://evil.example/a)' }} />);
  expect(screen.getByText('結果').tagName).toBe('STRONG');
  expect(document.querySelector('script')).toBeNull();
  expect(screen.getByText('悪い').tagName).not.toBe('A');
});

it('wraps long PromQL and evidence within the available width', () => {
  render(<AnswerView message={{
    role: 'assistant',
    content: '結果',
    queries: [{ expr: 'node_filesystem_size_bytes{instance="host.docker.internal:9100",mountpoint="/"}', url: '/explore' }],
    evidence: [{ id: '1', name: 'query', arguments: { expr: 'a'.repeat(200) }, status: 'ok', elapsed_seconds: 0 }],
  }} />);
  expect(document.querySelector('code')).toHaveStyle({ boxSizing: 'border-box', maxWidth: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
  expect(document.querySelector('pre')).toHaveStyle({ boxSizing: 'border-box', maxWidth: '100%', overflowX: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
});

it('shows the observation time with each executed PromQL', () => {
  render(<AnswerView message={{ role: 'assistant', content: 'CPUは10%', queries: [{ expr: 'up', url: '/explore', observed_at: '2026-11-27T01:02:03Z' }] }} />);
  expect(screen.getByText(/観測時刻: 2026-11-27T01:02:03Z/)).toBeInTheDocument();
});
