import { closeDrawer, getDrawerSnapshot, openDrawer } from './store';

describe('drawer store', () => {
  beforeEach(() => {
    sessionStorage.clear();
    closeDrawer();
  });

  it('opens with a panel handoff nonce and persists only the open state', () => {
    openDrawer('panel-123');

    expect(getDrawerSnapshot()).toEqual({ open: true, handoffNonce: 'panel-123' });
    expect(JSON.parse(sessionStorage.getItem('sarashina-drawer-open') ?? 'null')).toBe(true);
  });

  it('restores the open state when a preload module is evaluated again', () => {
    sessionStorage.setItem('sarashina-drawer-open', 'true');
    jest.resetModules();

    const freshStore = jest.requireActual<typeof import('./store')>('./store');
    expect(freshStore.getDrawerSnapshot()).toEqual({ open: true });
  });
});
