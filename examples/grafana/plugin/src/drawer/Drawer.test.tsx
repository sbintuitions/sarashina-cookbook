import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { config, locationService } from '@grafana/runtime';
import { Drawer } from './Drawer';
import { closeDrawer } from './store';

jest.mock('@grafana/runtime', () => ({
  config: {
    appSubUrl: '',
    bootData: { user: { isSignedIn: true, orgRole: 'Editor' } },
  },
  locationService: {
    getLocation: jest.fn(),
    getLocationObservable: jest.fn(),
    push: jest.fn(),
    replace: jest.fn(),
  },
}));
let mockDark = false;
jest.mock('@grafana/ui', () => ({
  useTheme2: () => ({
    isDark: mockDark,
    zIndex: { navbarFixed: 1000 },
    colors: {
      background: { primary: mockDark ? '#111' : '#fff', secondary: mockDark ? '#222' : '#eee' },
      text: { primary: '#111', secondary: '#555' },
      border: { weak: '#ddd' },
      primary: { main: '#06c', text: '#fff' },
    },
  }),
}));
let chatRenderCount = 0;
jest.mock('../components/ChatView', () => ({
  ChatView: (props: { compact?: boolean }) => {
    chatRenderCount += 1;
    return (
      <div data-testid="compact-chat" data-compact={props.compact}>
        <textarea aria-label="Sarashinaへの質問" />
      </div>
    );
  },
}));

let location = { pathname: '/d/demo', search: '' };
let locationListener: ((next: typeof location) => void) | undefined;

const NativeResizeObserver = globalThis.ResizeObserver;
const NativeMutationObserver = globalThis.MutationObserver;
const nativeRequestAnimationFrame = globalThis.requestAnimationFrame;
const nativeCancelAnimationFrame = globalThis.cancelAnimationFrame;
const animationFrames = new Map<number, FrameRequestCallback>();
let nextAnimationFrameHandle = 1;
const requestAnimationFrameMock = jest.fn((callback: FrameRequestCallback) => {
  const handle = nextAnimationFrameHandle++;
  animationFrames.set(handle, callback);
  return handle;
});
const cancelAnimationFrameMock = jest.fn((handle: number) => {
  animationFrames.delete(handle);
});
function flushAnimationFrame() {
  const pending = animationFrames.entries().next().value as [number, FrameRequestCallback] | undefined;
  if (pending) {
    animationFrames.delete(pending[0]);
    pending[1](0);
  }
}
const resizeObservers: Array<{
  observe: jest.Mock;
  disconnect: jest.Mock;
  deliver: () => void;
}> = [];
const mutationObservers: Array<{
  observe: jest.Mock;
  disconnect: jest.Mock;
  deliver: () => void;
}> = [];

class MockResizeObserver {
  observe = jest.fn();
  disconnect = jest.fn();
  constructor(private callback: () => void) {
    resizeObservers.push(this);
  }
  deliver() {
    this.callback();
  }
}

class MockMutationObserver {
  observe = jest.fn();
  disconnect = jest.fn();
  constructor(private callback: () => void) {
    mutationObservers.push(this);
  }
  deliver() {
    this.callback();
  }
}

function insertNavbar(bottom: number) {
  const header = document.createElement('header');
  header.dataset.testid = 'grafana-navbar';
  header.getBoundingClientRect = () => ({ bottom }) as DOMRect;
  const breadcrumbs = document.createElement('nav');
  breadcrumbs.setAttribute('aria-label', 'Breadcrumbs');
  header.appendChild(breadcrumbs);
  document.body.appendChild(header);
  return header;
}

beforeEach(() => {
  sessionStorage.clear();
  resizeObservers.length = 0;
  mutationObservers.length = 0;
  animationFrames.clear();
  nextAnimationFrameHandle = 1;
  requestAnimationFrameMock.mockClear();
  cancelAnimationFrameMock.mockClear();
  chatRenderCount = 0;
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: MockResizeObserver });
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, writable: true, value: MockMutationObserver });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: requestAnimationFrameMock });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: cancelAnimationFrameMock });
  document.querySelector('[data-testid="grafana-navbar"]')?.remove();
  mockDark = false;
  closeDrawer();
  location = { pathname: '/d/demo', search: '' };
  Object.assign(config.bootData.user, { isSignedIn: true, orgRole: 'Editor' });
  (locationService.getLocation as jest.Mock).mockImplementation(() => location);
  (locationService.getLocationObservable as jest.Mock).mockReturnValue({
    subscribe: (listener: typeof locationListener) => {
      locationListener = listener;
      return { unsubscribe: () => { locationListener = undefined; } };
    },
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: NativeResizeObserver });
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, writable: true, value: NativeMutationObserver });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: nativeRequestAnimationFrame });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: nativeCancelAnimationFrame });
});

describe('drawer visibility', () => {
  it('shows the labelled launcher for a signed-in Editor', () => {
    render(<Drawer />);
    expect(screen.getByRole('button', { name: 'Sarashinaチャットを開く' })).toBeInTheDocument();
  });

  it.each([
    ['signed-out users', false, 'Editor', '/d/demo', ''],
    ['Viewers', true, 'Viewer', '/d/demo', ''],
    ['kiosk mode', true, 'Admin', '/d/demo', '?kiosk=tv'],
    ['the full-page chat', true, 'Admin', '/a/sbintuitions-monitor-app/chat', ''],
  ])('does not show the launcher for %s', (_name, signedIn, role, pathname, search) => {
    Object.assign(config.bootData.user, { isSignedIn: signedIn, orgRole: role });
    location = { pathname, search };

    const { rerender } = render(<Drawer />);
    rerender(<Drawer />);
    expect(screen.queryByRole('button', { name: 'Sarashinaチャットを開く' })).not.toBeInTheDocument();
  });

  it('updates visibility when Grafana locationService emits an SPA navigation', () => {
    render(<Drawer />);
    act(() => locationListener?.({ pathname: '/d/demo', search: '?kiosk' }));
    expect(screen.queryByRole('button', { name: 'Sarashinaチャットを開く' })).not.toBeInTheDocument();

    act(() => locationListener?.({ pathname: '/d/demo', search: '' }));
    expect(screen.getByRole('button', { name: 'Sarashinaチャットを開く' })).toBeInTheDocument();
    const logo = screen.getByRole('button', { name: 'Sarashinaチャットを開く' }).querySelector('img');
    expect(logo).toHaveAttribute('src', '/public/plugins/sbintuitions-monitor-app/img/logo.svg');
    expect(logo).toHaveAttribute('alt', '');
  });

  it('opens a themed compact chat drawer, focuses the question, and returns focus on close', () => {
    render(<Drawer />);
    const launcher = screen.getByRole('button', { name: 'Sarashinaチャットを開く' });
    fireEvent.click(launcher);

    const dialog = screen.getByRole('dialog', { name: 'Sarashinaチャット' });
    expect(dialog).toHaveStyle({ width: 'min(420px, 100vw)', zIndex: '999', top: '0px' });
    expect(screen.getByTestId('compact-chat')).toHaveAttribute('data-compact', 'true');
    expect(sessionStorage.getItem('sarashina-drawer-open')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Sarashinaチャットを開く' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Sarashinaへの質問' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Sarashinaチャットを閉じる' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('sarashina-drawer-open')).toBe('false');
    expect(screen.getByRole('button', { name: 'Sarashinaチャットを開く' })).toHaveFocus();
  });

  it('closes on Escape without navigating or submitting the chat', () => {
    render(<Drawer />);
    const launcher = screen.getByRole('button', { name: 'Sarashinaチャットを開く' });
    fireEvent.click(launcher);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sarashinaチャットを開く' })).toHaveFocus();
    expect(locationService.push).not.toHaveBeenCalled();
    expect(locationService.replace).not.toHaveBeenCalled();
  });

  it('aligns below the public breadcrumbs navbar and tracks window resize', () => {
    let bottom = 40;
    const header = document.createElement('header');
    header.dataset.testid = 'grafana-navbar';
    header.getBoundingClientRect = () => ({ bottom }) as DOMRect;
    const breadcrumbs = document.createElement('nav');
    breadcrumbs.setAttribute('aria-label', 'Breadcrumbs');
    header.appendChild(breadcrumbs);
    document.body.appendChild(header);

    render(<Drawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Sarashinaチャットを開く' }));
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '40px' });

    bottom = 56;
    fireEvent(window, new Event('resize'));
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '56px' });
  });

  it('coalesces each mutation burst into one navbar measurement', () => {
    let bottom = 40;
    const navbar = insertNavbar(bottom);
    navbar.getBoundingClientRect = jest.fn(() => ({ bottom }) as DOMRect);
    render(<Drawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Sarashinaチャットを開く' }));
    const querySelector = jest.spyOn(document, 'querySelector');
    const measure = navbar.getBoundingClientRect as jest.Mock;
    querySelector.mockClear();
    measure.mockClear();
    bottom = 56;

    act(() => {
      mutationObservers[0]?.deliver();
      mutationObservers[0]?.deliver();
      mutationObservers[0]?.deliver();
    });
    expect(requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    expect(querySelector).not.toHaveBeenCalled();
    expect(measure).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '40px' });

    act(flushAnimationFrame);
    expect(querySelector).toHaveBeenCalledTimes(2);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '56px' });

    querySelector.mockClear();
    measure.mockClear();
    bottom = 64;
    act(() => {
      mutationObservers[0]?.deliver();
      mutationObservers[0]?.deliver();
    });
    expect(requestAnimationFrameMock).toHaveBeenCalledTimes(2);
    expect(querySelector).not.toHaveBeenCalled();
    expect(measure).not.toHaveBeenCalled();

    act(flushAnimationFrame);
    expect(querySelector).toHaveBeenCalledTimes(2);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '64px' });
    querySelector.mockRestore();
  });

  it('does not render the drawer again when the measured navbar bottom is unchanged', () => {
    insertNavbar(40);
    render(<Drawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Sarashinaチャットを開く' }));
    expect(chatRenderCount).toBe(1);

    act(() => {
      mutationObservers[0]?.deliver();
      flushAnimationFrame();
    });

    expect(screen.getByRole('dialog')).toHaveStyle({ top: '40px' });
    expect(chatRenderCount).toBe(1);
  });

  it('cancels a pending navbar measurement on cleanup', () => {
    const view = render(<Drawer />);
    act(() => mutationObservers[0]?.deliver());
    expect(animationFrames.size).toBe(1);

    view.unmount();

    expect(cancelAnimationFrameMock).toHaveBeenCalledWith(1);
    expect(animationFrames.size).toBe(0);
    expect(mutationObservers[0]?.disconnect).toHaveBeenCalledTimes(1);
  });

  it('reacquires a late-inserted navbar, handles ResizeObserver delivery, and cleans up', () => {
    const addListener = jest.spyOn(window, 'addEventListener');
    const removeListener = jest.spyOn(window, 'removeEventListener');
    const view = render(<Drawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Sarashinaチャットを開く' }));
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '0px' });

    const navbar = insertNavbar(40);
    act(() => {
      mutationObservers[0]?.deliver();
      flushAnimationFrame();
    });
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '40px' });
    expect(resizeObservers.at(-1)?.observe).toHaveBeenCalledWith(navbar);

    navbar.getBoundingClientRect = () => ({ bottom: 56 }) as DOMRect;
    act(() => resizeObservers.at(-1)?.deliver());
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '56px' });
    const resizeCallback = addListener.mock.calls.find(([event]) => event === 'resize')?.[1];
    view.unmount();
    expect(mutationObservers[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(resizeObservers.at(-1)?.disconnect).toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalledWith('resize', resizeCallback);
    addListener.mockRestore();
    removeListener.mockRestore();
  });

  it('unobserves a replaced navbar and measures its replacement', () => {
    const first = insertNavbar(40);
    const view = render(<Drawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Sarashinaチャットを開く' }));
    const firstResizeObserver = resizeObservers[0];

    const replacement = insertNavbar(64);
    first.remove();
    act(() => {
      mutationObservers[0]?.deliver();
      flushAnimationFrame();
    });
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '64px' });
    expect(firstResizeObserver?.disconnect).toHaveBeenCalled();
    const replacementResizeObserver = resizeObservers.at(-1);
    expect(replacementResizeObserver).not.toBe(firstResizeObserver);
    expect(replacementResizeObserver?.observe).toHaveBeenCalledWith(replacement);

    replacement.getBoundingClientRect = () => ({ bottom: 72 }) as DOMRect;
    act(() => replacementResizeObserver?.deliver());
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '72px' });
    view.unmount();
    expect(replacementResizeObserver?.disconnect).toHaveBeenCalled();
    expect(mutationObservers[0]?.disconnect).toHaveBeenCalledTimes(1);
  });

  it('follows Grafana light and dark theme colors', () => {
    const view = render(<Drawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Sarashinaチャットを開く' }));
    expect(screen.getByRole('dialog')).toHaveAttribute('data-theme', 'light');
    expect(screen.getByRole('dialog')).toHaveStyle({ backgroundColor: '#fff' });

    mockDark = true;
    view.rerender(<Drawer />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-theme', 'dark');
    expect(dialog).toHaveStyle({ backgroundColor: '#111' });
  });
});
