import type { ChatRequest } from './chat';

export const HANDOFF_KEY = 'sarashina-panel-handoff';

export type Handoff = {
  nonce: string;
  question: string;
  time_range?: ChatRequest['time_range'];
};

export function peekHandoff(): Handoff | undefined {
  try {
    const raw = window.sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) {
      return undefined;
    }
    const value = JSON.parse(raw) as Partial<Handoff>;
    return typeof value.nonce === 'string' && value.nonce && typeof value.question === 'string' && value.question.trim()
      ? value as Handoff
      : undefined;
  } catch {
    return undefined;
  }
}

export function consumeHandoff(): Handoff | undefined {
  const handoff = peekHandoff();
  try { window.sessionStorage.removeItem(HANDOFF_KEY); } catch { /* Storage can be disabled. */ }
  return handoff;
}

export function clearStoredHandoff(nonce: string) {
  if (peekHandoff()?.nonce !== nonce) {
    return;
  }
  try { window.sessionStorage.removeItem(HANDOFF_KEY); } catch { /* Keep sending even if storage is disabled. */ }
}
