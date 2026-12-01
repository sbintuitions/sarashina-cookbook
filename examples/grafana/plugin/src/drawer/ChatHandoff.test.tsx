import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Drawer } from './Drawer';
import { closeDrawer, openDrawer } from './store';
import { getSidebarAgentChat } from '../components/chatSession';
import { askStreaming, type ChatRequest } from '../utils/chat';
import { HANDOFF_KEY } from '../utils/handoff';

jest.mock('@grafana/runtime', () => ({
  config: { appSubUrl: '', bootData: { user: { isSignedIn: true, orgRole: 'Admin' } } },
  locationService: {
    getLocation: () => ({ pathname: '/d/demo', search: '' }),
    getLocationObservable: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }),
  },
}));
jest.mock('@grafana/ui', () => ({
  useTheme2: () => ({
    isDark: false, zIndex: { navbarFixed: 1000 },
    colors: {
      background: { primary: '#fff', secondary: '#eee' }, text: { primary: '#111' },
      border: { weak: '#ddd' }, primary: { main: '#06c', text: '#fff' },
    },
  }),
}));
jest.mock('../utils/chat', () => {
  const actual = jest.requireActual('../utils/chat');
  return { ...actual, askStreaming: jest.fn() };
});
const ask = askStreaming as jest.MockedFunction<typeof askStreaming>;

function storeHandoff(nonce: string, question: string, time_range?: ChatRequest['time_range']) {
  sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ nonce, question, time_range }));
}

function renderDrawer(handoffNonce?: string) {
  openDrawer(handoffNonce);
  return render(<Drawer />);
}

describe('Sarashina drawer chat', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    closeDrawer();
    getSidebarAgentChat().clearConversation();
    ask.mockReset();
    ask.mockResolvedValue({ answer: '回答', queries: [], evidence: [] });
  });

  afterEach(() => {
    act(() => getSidebarAgentChat().clearConversation());
  });

  it('cold-opens with the sessionStorage draft and does not auto-send', async () => {
    storeHandoff('cold-panel', 'GPU温度を調べて');
    renderDrawer('cold-panel');
    const input = screen.getByRole('textbox', { name: 'Sarashinaへの質問' });
    await waitFor(() => expect(input).toHaveValue('GPU温度を調べて'));
    expect(screen.getByTestId('sarashina-drawer-chat')).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem(HANDOFF_KEY) ?? 'null')).toEqual({
      nonce: 'cold-panel',
      question: 'GPU温度を調べて',
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it('restores an unsent handoff after close and reopen and uses its range only on the first send', async () => {
    const range = { from: '2026-11-27T01:00:00.000Z', to: '2026-11-27T02:00:00.000Z' };
    storeHandoff('reopen-panel', 'GPU温度を調べて', range);
    const view = renderDrawer('reopen-panel');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Sarashinaへの質問' })).toHaveValue('GPU温度を調べて'));
    view.unmount();

    renderDrawer();
    const input = screen.getByRole('textbox', { name: 'Sarashinaへの質問' });
    expect(input).toHaveValue('GPU温度を調べて');
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0][0].time_range).toEqual(range);
    expect(sessionStorage.getItem(HANDOFF_KEY)).toBeNull();
    await waitFor(() => expect(getSidebarAgentChat().getSnapshot().busy).toBe(false));

    fireEvent.change(input, { target: { value: '追加質問' } });
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(ask.mock.calls[1][0]).not.toHaveProperty('time_range');
  });

  it('does not clear a different handoff when sending the current draft', async () => {
    storeHandoff('current-panel', 'GPU温度を調べて');
    renderDrawer('current-panel');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Sarashinaへの質問' })).toHaveValue('GPU温度を調べて'));
    storeHandoff('next-panel', 'CPU温度を調べて');

    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(JSON.parse(sessionStorage.getItem(HANDOFF_KEY) ?? 'null')).toEqual({
      nonce: 'next-panel',
      question: 'CPU温度を調べて',
    });
  });

  it('uses an edited handoff time range once, then omits it for an additional question', async () => {
    const range = { from: '2026-11-27T01:00:00.000Z', to: '2026-11-27T02:00:00.000Z' };
    storeHandoff('range-panel', 'GPU温度を調べて', range);
    renderDrawer('range-panel');
    const input = await screen.findByRole('textbox', { name: 'Sarashinaへの質問' });
    await waitFor(() => expect(input).toHaveValue('GPU温度を調べて'));
    fireEvent.change(input, { target: { value: '編集したGPU調査' } });
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0][0]).toEqual({ question: '編集したGPU調査', history: [], time_range: range });
    await waitFor(() => expect(getSidebarAgentChat().getSnapshot().busy).toBe(false));

    fireEvent.change(input, { target: { value: '追加質問' } });
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(ask.mock.calls[1][0]).toEqual({
      question: '追加質問',
      history: [{ role: 'user', content: '編集したGPU調査' }, { role: 'assistant', content: '回答' }],
    });
    expect(ask.mock.calls[1][0]).not.toHaveProperty('time_range');
  });

  it('applies a fresh first-send time range for consecutive panel handoffs', async () => {
    const firstRange = { from: '2026-11-27T01:00:00.000Z', to: '2026-11-27T02:00:00.000Z' };
    const secondRange = { from: '2026-11-27T03:00:00.000Z', to: '2026-11-27T04:00:00.000Z' };
    storeHandoff('first-panel', 'GPUを調べて', firstRange);
    const view = renderDrawer('first-panel');
    const input = await screen.findByRole('textbox', { name: 'Sarashinaへの質問' });
    await waitFor(() => expect(input).toHaveValue('GPUを調べて'));
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0][0].time_range).toEqual(firstRange);
    await waitFor(() => expect(getSidebarAgentChat().getSnapshot().busy).toBe(false));

    storeHandoff('second-panel', 'CPUを調べて', secondRange);
    act(() => openDrawer('second-panel'));
    view.rerender(<Drawer />);
    await waitFor(() => expect(input).toHaveValue('CPUを調べて'));
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(ask.mock.calls[1][0].time_range).toEqual(secondRange);
    expect(ask).not.toHaveBeenCalledWith(expect.objectContaining({ question: 'CPUを調べて', time_range: firstRange }), expect.anything());
  });
});
