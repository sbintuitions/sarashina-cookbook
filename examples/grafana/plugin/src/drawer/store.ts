export const DRAWER_OPEN_KEY = 'sarashina-drawer-open';

export type DrawerSnapshot = {
  open: boolean;
  handoffNonce?: string;
};

function storedOpen(): boolean {
  try {
    return window.sessionStorage.getItem(DRAWER_OPEN_KEY) === 'true';
  } catch {
    return false;
  }
}

let snapshot: DrawerSnapshot = { open: storedOpen() };
const listeners = new Set<() => void>();

function update(next: DrawerSnapshot) {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

export function getDrawerSnapshot(): DrawerSnapshot {
  return snapshot;
}

export function subscribeDrawer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openDrawer(handoffNonce?: string) {
  try {
    window.sessionStorage.setItem(DRAWER_OPEN_KEY, 'true');
  } catch {
    // The drawer still opens when sessionStorage is disabled.
  }
  update({ open: true, ...(handoffNonce ? { handoffNonce } : {}) });
}

export function closeDrawer() {
  try {
    window.sessionStorage.setItem(DRAWER_OPEN_KEY, 'false');
  } catch {
    // Closing does not depend on storage availability.
  }
  update({ open: false, handoffNonce: snapshot.handoffNonce });
}
