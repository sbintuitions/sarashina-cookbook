import React from 'react';
import ReactDOM from 'react-dom';
import type { Root } from 'react-dom/client';
import { ThemeContext, type GrafanaTheme2 } from '@grafana/data';
import { config, getAppEvents, ThemeChangedEvent } from '@grafana/runtime';
import { Drawer } from './Drawer';

type ReactDomWithRoot = {
  createRoot: (container: Element | DocumentFragment) => Root;
};
const createRoot = (ReactDOM as unknown as ReactDomWithRoot).createRoot;

export const DRAWER_ROOT_ID = 'sarashina-drawer-root';

const mounted = new WeakMap<Document, Root>();

export function ThemedDrawer({ children }: { children?: React.ReactNode }) {
  const [theme, setTheme] = React.useState<GrafanaTheme2>(config.theme2);
  React.useEffect(() => {
    const subscription = getAppEvents().subscribe(ThemeChangedEvent, (event) => {
      setTheme(event.payload);
    });
    return () => subscription.unsubscribe();
  }, []);
  return (
    <ThemeContext.Provider value={theme}>
      {children ?? <Drawer />}
    </ThemeContext.Provider>
  );
}

export function mountDrawer(doc: Document = document): Root {
  const existing = mounted.get(doc);
  if (existing) {
    return existing;
  }
  const element = doc.getElementById(DRAWER_ROOT_ID) ?? doc.createElement('div');
  element.id = DRAWER_ROOT_ID;
  if (!element.isConnected) {
    doc.body.appendChild(element);
  }
  const root = createRoot(element);
  mounted.set(doc, root);
  root.render(<ThemedDrawer />);
  return root;
}
