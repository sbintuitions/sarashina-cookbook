import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReadableStream } from 'node:stream/web';
import { Drawer } from './Drawer';
import { closeDrawer, openDrawer } from './store';
import { getSidebarAgentChat } from '../components/chatSession';

let mockLocation = { pathname: '/d/demo', search: '' };
let mockLocationListener: ((next: typeof mockLocation) => void) | undefined;
jest.mock('@grafana/runtime', () => ({
  config: { appSubUrl: '', bootData: { user: { isSignedIn: true, orgRole: 'Admin' } } },
  locationService: {
    getLocation: () => mockLocation,
    getLocationObservable: () => ({
      subscribe: (listener: typeof mockLocationListener) => {
        mockLocationListener = listener;
        return { unsubscribe: () => { mockLocationListener = undefined; } };
      },
    }),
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
Object.assign(globalThis, { ReadableStream });

const encoder = new TextEncoder();
const originalFetch = globalThis.fetch;
const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();

function frame(event: string, value: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;
}

function controlledResponse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(current) { controller = current; } });
  return {
    response: { ok: true, body } as unknown as Response,
    emit: (chunk: string) => controller.enqueue(encoder.encode(chunk)),
    close: () => controller.close(),
  };
}

function renderDrawer() {
  openDrawer();
  return render(<Drawer />);
}

describe('retained drawer chat over mocked SSE fetch', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    closeDrawer();
    mockLocation = { pathname: '/d/demo', search: '' };
    mockLocationListener = undefined;
    getSidebarAgentChat().clearConversation();
    fetchMock.mockReset();
    Object.assign(globalThis, { fetch: fetchMock });
  });

  afterEach(() => {
    act(() => getSidebarAgentChat().clearConversation());
    Object.assign(globalThis, { fetch: originalFetch });
  });

  it('retains an unsent draft across SPA navigation', () => {
    renderDrawer();
    const input = screen.getByRole('textbox', { name: 'Sarashinaへの質問' });
    fireEvent.change(input, { target: { value: 'SPAを跨ぐ下書き' } });

    act(() => mockLocationListener?.({ pathname: '/d/another', search: '' }));
    expect(screen.getByRole('textbox', { name: 'Sarashinaへの質問' })).toHaveValue('SPAを跨ぐ下書き');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('restores busy/progress, applies silent in-flight completion, and retains a draft across unmounts', async () => {
    const stream = controlledResponse();
    fetchMock.mockResolvedValue(stream.response);
    let view = renderDrawer();
    const input = screen.getByRole('textbox', { name: 'Sarashinaへの質問' });
    fireEvent.change(input, { target: { value: '継続する質問' } });
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const signal = fetchMock.mock.calls[0][1]?.signal;
    act(() => stream.emit(frame('progress', { round: 1, tool_name: 'query', status: 'running', elapsed_seconds: 0 })));
    expect(await screen.findByText('Round 1 · query · running')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '維持する下書き' } });

    view.unmount();
    expect(signal?.aborted).toBe(false);
    view = renderDrawer();
    expect(await screen.findByText('Round 1 · query · running')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'キャンセル' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Sarashinaへの質問' })).toHaveValue('維持する下書き');

    view.unmount();
    await act(async () => {
      stream.emit(frame('progress', { round: 1, tool_name: 'query', status: 'ok', elapsed_seconds: 0.1 }));
      stream.emit(frame('complete', { content: 'unmount中の最終回答', queries: [], evidence: [] }));
      stream.close();
    });
    await waitFor(() => expect(getSidebarAgentChat().getSnapshot().messages.at(-1)?.content).toBe('unmount中の最終回答'));

    renderDrawer();
    expect(await screen.findByText('unmount中の最終回答')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Sarashinaへの質問' })).toHaveValue('維持する下書き');
    expect(screen.queryByRole('button', { name: 'キャンセル' })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('cancels the retained in-flight request after a close and reopen', async () => {
    const stream = controlledResponse();
    fetchMock.mockResolvedValue(stream.response);
    const view = renderDrawer();
    const input = screen.getByRole('textbox', { name: 'Sarashinaへの質問' });
    fireEvent.change(input, { target: { value: '再開後にキャンセル' } });
    fireEvent.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const signal = fetchMock.mock.calls[0][1]?.signal;
    view.unmount();
    expect(signal?.aborted).toBe(false);

    renderDrawer();
    fireEvent.click(await screen.findByRole('button', { name: 'キャンセル' }));
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'キャンセル' })).not.toBeInTheDocument());
    expect(screen.queryByText('再開後にキャンセル')).not.toBeInTheDocument();
    expect(getSidebarAgentChat().getSnapshot().busy).toBe(false);
    await act(async () => stream.close());
  });
});
