import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ChatPage from './ChatPage';
import { getSidebarAgentChat } from '../components/chatSession';
import { askStreaming } from '../utils/chat';
import { HANDOFF_KEY } from '../utils/handoff';

jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: { login: 'anonymous' } } },
  PluginPage: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
jest.mock('../utils/chat', () => {
  const actual = jest.requireActual('../utils/chat');
  return { ...actual, askStreaming: jest.fn() };
});
const ask = askStreaming as jest.MockedFunction<typeof askStreaming>;

describe('full-page fallback', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    getSidebarAgentChat().clearConversation();
    ask.mockReset();
    ask.mockResolvedValue({ answer: '回答', queries: [], evidence: [] });
  });

  it('loads a stored panel handoff as a draft without auto-sending, then keeps its time range', async () => {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({
      nonce: 'fresh-nonce',
      question: 'GPUを調べて',
      time_range: { from: '2026-11-27T01:00:00.000Z', to: '2026-11-27T02:00:00.000Z' },
    }));
    const first = render(<ChatPage />);
    const input = await screen.findByRole('textbox', { name: 'Sarashinaへの質問' });
    await waitFor(() => expect(input).toHaveValue('GPUを調べて'));
    expect(ask).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(HANDOFF_KEY)).toBeNull();
    fireEvent.change(input, { target: { value: 'GPUを自分で編集' } });
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask).toHaveBeenCalledWith({
      question: 'GPUを自分で編集',
      history: [],
      time_range: { from: '2026-11-27T01:00:00.000Z', to: '2026-11-27T02:00:00.000Z' },
    }, expect.any(Object));
    expect(await screen.findByText('回答')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '追加質問' } });
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(ask.mock.calls[1][0]).toEqual({
      question: '追加質問',
      history: [{ role: 'user', content: 'GPUを自分で編集' }, { role: 'assistant', content: '回答' }],
    });
    first.unmount();
    const second = render(<ChatPage />);
    await actPromise();
    expect(ask).toHaveBeenCalledTimes(2);
    second.unmount();
  });

  it('opens directly without sending or restoring a draft', async () => {
    render(<ChatPage />);
    await actPromise();
    expect(ask).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Sarashinaへの質問' })).toHaveValue('');
  });

  it('uses the same retained session as the overlay drawer', () => {
    getSidebarAgentChat().setInput('drawerからの下書き');
    render(<ChatPage />);

    expect(screen.getByRole('textbox', { name: 'Sarashinaへの質問' })).toHaveValue('drawerからの下書き');
    expect(ask).not.toHaveBeenCalled();
  });

  it('shows a non-submit cancel control while busy and aborts the active request', async () => {
    ask.mockReturnValue(new Promise(() => undefined));
    render(<ChatPage />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Sarashinaへの質問' }), {
      target: { value: 'cancel this question' },
    });
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    const cancel = screen.getByRole('button', { name: 'キャンセル' });
    expect(cancel).toHaveAttribute('type', 'button');
    fireEvent.click(cancel);
    expect(ask.mock.calls[0][1]?.abortSignal?.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'キャンセル' })).not.toBeInTheDocument());
    expect(screen.queryByText('cancel this question')).not.toBeInTheDocument();
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

async function actPromise() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
