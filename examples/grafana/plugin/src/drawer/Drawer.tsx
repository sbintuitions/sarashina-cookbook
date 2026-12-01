import React from 'react';
import { config, locationService } from '@grafana/runtime';
import { useTheme2 } from '@grafana/ui';
import { ChatView } from '../components/ChatView';
import { getSidebarAgentChat } from '../components/chatSession';
import { CHAT_PATH, PLUGIN_ID, withAppSubUrl } from '../utils/constants';
import { clearStoredHandoff, peekHandoff, type Handoff } from '../utils/handoff';
import { closeDrawer, getDrawerSnapshot, openDrawer, subscribeDrawer } from './store';

function getNavbarTop(doc: Document): number {
  const navbar = doc.querySelector('nav[aria-label="Breadcrumbs"]')?.closest('header');
  return navbar ? Math.max(0, navbar.getBoundingClientRect().bottom) : 0;
}

export function Drawer() {
  const theme = useTheme2();
  const state = React.useSyncExternalStore(subscribeDrawer, getDrawerSnapshot, getDrawerSnapshot);
  const launcher = React.useRef<HTMLButtonElement>(null);
  const chatContainer = React.useRef<HTMLDivElement>(null);
  const hasOpened = React.useRef(false);
  const [navbarTop, setNavbarTop] = React.useState(() => getNavbarTop(document));
  const [handoff, setHandoff] = React.useState<Handoff | undefined>(peekHandoff);
  const [location, setLocation] = React.useState(() => locationService.getLocation());
  React.useEffect(() => {
    const subscription = locationService.getLocationObservable().subscribe(setLocation);
    return () => subscription.unsubscribe();
  }, []);
  React.useEffect(() => {
    if (state.handoffNonce) {
      const next = peekHandoff();
      if (next) {
        setHandoff(next);
      }
    }
  }, [state.handoffNonce]);
  React.useEffect(() => {
    if (state.open) {
      hasOpened.current = true;
      chatContainer.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Sarashinaへの質問"]')?.focus();
    } else if (hasOpened.current) {
      launcher.current?.focus();
    }
  }, [state.open]);
  const user = config.bootData.user;
  const kiosk = new URLSearchParams(location.search).has('kiosk');
  React.useEffect(() => {
    let observedNavbar: Element | null | undefined;
    let resizeObserver: ResizeObserver | undefined;
    let animationFrame: number | undefined;
    let currentNavbarTop = navbarTop;
    const updateNavbarTop = () => {
      const next = kiosk ? 0 : getNavbarTop(document);
      if (next !== currentNavbarTop) {
        currentNavbarTop = next;
        setNavbarTop(next);
      }
    };
    const observeNavbar = () => {
      const navbar = kiosk ? null : document.querySelector('nav[aria-label="Breadcrumbs"]')?.closest('header');
      if (navbar !== observedNavbar) {
        resizeObserver?.disconnect();
        resizeObserver = navbar && typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(updateNavbarTop)
          : undefined;
        if (navbar) {
          resizeObserver?.observe(navbar);
        }
        observedNavbar = navbar;
      }
      updateNavbarTop();
    };
    const scheduleObserveNavbar = () => {
      if (animationFrame !== undefined) {
        return;
      }
      animationFrame = requestAnimationFrame(() => {
        animationFrame = undefined;
        observeNavbar();
      });
    };
    const mutationObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(scheduleObserveNavbar)
      : undefined;
    observeNavbar();
    if (!kiosk) {
      mutationObserver?.observe(document.documentElement, { childList: true, subtree: true });
    }
    window.addEventListener('resize', observeNavbar);
    return () => {
      window.removeEventListener('resize', observeNavbar);
      if (animationFrame !== undefined) {
        cancelAnimationFrame(animationFrame);
      }
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [kiosk]);
  const onFullPageChat = location.pathname.replace(/\/+$/, '') === CHAT_PATH;
  if (!user.isSignedIn || (user.orgRole !== 'Editor' && user.orgRole !== 'Admin') || kiosk || onFullPageChat) {
    return null;
  }
  const close = () => {
    closeDrawer();
  };
  return (
    <>
      {!state.open && (
        <button
          ref={launcher}
          type="button"
          aria-label="Sarashinaチャットを開く"
          onClick={() => openDrawer()}
          style={{
            position: 'fixed', right: 16, bottom: 16, zIndex: theme.zIndex.navbarFixed - 1,
            width: 48, height: 48, borderRadius: '50%', border: 0, cursor: 'pointer',
            color: theme.colors.primary.text, background: theme.colors.primary.main,
          }}
        >
          <img src={withAppSubUrl(`/public/plugins/${PLUGIN_ID}/img/logo.svg`)} alt="" width={28} height={28} />
        </button>
      )}
      {state.open && (
        <section
          role="dialog"
          aria-label="Sarashinaチャット"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
          data-theme={theme.isDark ? 'dark' : 'light'}
          style={{
            position: 'fixed', top: navbarTop, right: 0, bottom: 0, zIndex: theme.zIndex.navbarFixed - 1,
            display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
            width: 'min(420px, 100vw)', minWidth: 'min(420px, 100vw)', maxWidth: '100vw',
            color: theme.colors.text.primary, background: theme.colors.background.primary,
            borderLeft: `1px solid ${theme.colors.border.weak}`, boxShadow: '-4px 0 16px rgba(0,0,0,.2)',
          }}
        >
          <header style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: 12,
            borderBottom: `1px solid ${theme.colors.border.weak}`, background: theme.colors.background.secondary,
          }}>
            <strong>Sarashina</strong>
            <button type="button" aria-label="Sarashinaチャットを閉じる" onClick={close}>×</button>
          </header>
          <div ref={chatContainer} style={{ flex: 1, minHeight: 0 }}>
            <ChatView
              compact
              handoff={handoff}
              onHandoffSent={(sent) => clearStoredHandoff(sent.nonce)}
              session={getSidebarAgentChat()}
            />
          </div>
        </section>
      )}
    </>
  );
}
