import React from 'react';
import { AppPlugin, PluginExtensionPoints, type AppRootProps, type DateTime, type PluginExtensionPanelContext } from '@grafana/data';
import { AppConfig } from './components/AppConfig';
import App from './components/App/App';
import { mountDrawer } from './drawer/mount';
import { openDrawer } from './drawer/store';
import { CHAT_PATH } from './utils/constants';
import { HANDOFF_KEY } from './utils/handoff';

export { CHAT_PATH, HANDOFF_KEY };

mountDrawer();

const RootPage = (props: AppRootProps) => <App {...props} />;

function formatTime(value: DateTime | string | undefined, fallback: string): string {
  return typeof value === 'string' ? value : value?.toISOString() ?? fallback;
}

export function startPanelChat(event: { preventDefault: () => void } | undefined, { context }: { context?: PluginExtensionPanelContext }) {
  event?.preventDefault();
  if (!context) {
    return;
  }
  const queries = (context.targets || [])
    .filter((query) => Boolean((query as { expr?: string }).expr) && (query as { hide?: boolean }).hide !== true)
    .map((query) => String((query as { expr?: string }).expr))
    .slice(0, 12);
  if (!queries.length) {
    return;
  }
  const from = formatTime(context.timeRange?.from, 'now-1h');
  const to = formatTime(context.timeRange?.to, 'now');
  const question = `「${context.title}」パネルを調査して。観測範囲 ${from}〜${to}。\nPromQL:\n${queries.join('\n')}`;
  const nonce = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ nonce, question, time_range: { from, to } }));
  } catch {
    // The drawer still opens when storage is disabled, without a panel draft.
  }
  openDrawer(nonce);
}

export const plugin = new AppPlugin()
  .setRootPage(RootPage)
  .addConfigPage({ title: 'Configuration', icon: 'cog', body: AppConfig, id: 'configuration' })
  .addLink<PluginExtensionPanelContext>({
    title: 'Sarashinaで調べる',
    description: 'パネルのPromQLとGrafana時間を右側のチャットへ引き継ぐ',
    targets: PluginExtensionPoints.DashboardPanelMenu,
    path: CHAT_PATH,
    configure: (context) => context?.targets?.some((query) =>
      Boolean((query as { expr?: string }).expr) && (query as { hide?: boolean }).hide !== true
    ) ? { icon: 'ai' } : undefined,
    onClick: startPanelChat,
  });
