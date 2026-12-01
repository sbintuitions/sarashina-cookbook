import { config } from '@grafana/runtime';

export const PLUGIN_ID = 'sbintuitions-monitor-app';
export const CHAT_PATH = `/a/${PLUGIN_ID}/chat`;

export function appSubUrl(): string {
  return (config.appSubUrl || '').replace(/\/+$/, '');
}

export function withAppSubUrl(path: string): string {
  return `${appSubUrl()}${path}`;
}
