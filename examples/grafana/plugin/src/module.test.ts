import manifest from './plugin.json';
import { locationService } from '@grafana/runtime';
import { getDrawerSnapshot, closeDrawer } from './drawer/store';
import { mountDrawer } from './drawer/mount';

const setRootPage = jest.fn().mockReturnThis();
const addLink = jest.fn().mockReturnThis();
const addConfigPage = jest.fn().mockReturnThis();
const addComponent = jest.fn().mockReturnThis();
const publish = jest.fn();
const storage = { setItem: jest.spyOn(Storage.prototype, 'setItem') };

jest.mock('@grafana/data', () => ({
  AppPlugin: class {
    setRootPage = setRootPage;
    addLink = addLink;
    addConfigPage = addConfigPage;
    addComponent = addComponent;
  },
  PluginExtensionPoints: {
    DashboardPanelMenu: 'grafana/dashboard/panel/menu',
    ExtensionSidebar: 'grafana/extension-sidebar/v0-alpha',
  },
}));
jest.mock('@grafana/runtime', () => ({
  config: { appSubUrl: '' },
  getAppEvents: () => ({ publish }),
  locationService: { push: jest.fn(), replace: jest.fn() },
}));
jest.mock('react', () => jest.requireActual('react'));
jest.mock('./components/AppConfig', () => ({ AppConfig: function AppConfig() { return null; } }));
jest.mock('./drawer/mount', () => ({ mountDrawer: jest.fn() }));

const { plugin, startPanelChat } = jest.requireActual('./module');
const { AppConfig } = require('./components/AppConfig');
const registeredLinks = addLink.mock.calls.map((call) => call[0]);
const panelLink = registeredLinks.find((link) => link.targets === 'grafana/dashboard/panel/menu');
const mountCallCount = (mountDrawer as jest.Mock).mock.calls.length;
const rootCallCount = setRootPage.mock.calls.length;
const linkCallCount = addLink.mock.calls.length;
const configPageCallCount = addConfigPage.mock.calls.length;
const componentCallCount = addComponent.mock.calls.length;
const registeredConfigPage = addConfigPage.mock.calls[0][0];

beforeEach(() => {
  jest.clearAllMocks();
  window.sessionStorage.clear();
  closeDrawer();
});

describe('Grafana extensions', () => {
  it('preloads one drawer and registers no extension-sidebar link or component', () => {
    expect(mountCallCount).toBe(1);
    expect(rootCallCount).toBe(1);
    expect(linkCallCount).toBe(1);
    expect(configPageCallCount).toBe(1);
    expect(componentCallCount).toBe(0);
    expect(registeredConfigPage).toEqual(expect.objectContaining({ body: AppConfig }));
    expect(panelLink).toMatchObject({
      title: 'Sarashinaで調べる',
      targets: 'grafana/dashboard/panel/menu',
      path: '/a/sbintuitions-monitor-app/chat',
    });
    expect(JSON.stringify(manifest.extensions)).not.toContain('grafana/extension-sidebar');
    expect(manifest.extensions.addedLinks).toHaveLength(1);
    expect(manifest.extensions.addedComponents).toEqual([]);
    expect(manifest.preload).toBe(true);
    expect(manifest.backend).toBe(true);
    expect(manifest.executable).toBe('gpx_sbintuitions-monitor-app');
    expect(manifest.includes).toEqual([expect.objectContaining({
      type: 'page', path: '/a/sbintuitions-monitor-app/chat', addToNav: false,
    })]);
    expect(plugin).toBeDefined();
  });

  it('opens the drawer with a sessionStorage draft and never navigates or publishes an extension event', () => {
    const context = {
      title: 'GPU',
      targets: [{ expr: 'gpu_temp' }, { expr: 'up', hide: true }],
      timeRange: { from: 'now-1h', to: 'now' },
    };
    const preventDefault = jest.fn();
    const result = panelLink.onClick?.({ preventDefault }, { context });
    expect(result).toBeUndefined();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(storage.setItem).toHaveBeenCalledWith('sarashina-panel-handoff', expect.stringContaining('"question"'));
    const handoff = JSON.parse(window.sessionStorage.getItem('sarashina-panel-handoff') || '{}');
    expect(handoff.nonce).toMatch(/[a-f0-9-]{16,}/i);
    expect(handoff.question).toContain('GPU');
    expect(handoff.question).toContain('gpu_temp');
    expect(handoff.question).not.toContain('\nup');
    expect(handoff.time_range).toEqual({ from: 'now-1h', to: 'now' });
    expect(getDrawerSnapshot()).toEqual({ open: true, handoffNonce: handoff.nonce });
    expect(locationService.push).not.toHaveBeenCalled();
    expect(locationService.replace).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(startPanelChat).toBe(panelLink.onClick);
  });

  it('serializes DateTime panel bounds as RFC3339 strings', () => {
    const context = {
      title: 'CPU',
      targets: [{ expr: 'cpu_usage' }],
      timeRange: {
        from: { toISOString: () => '2026-11-27T01:00:00.000Z' },
        to: { toISOString: () => '2026-11-27T02:00:00.000Z' },
      },
    };
    startPanelChat({ preventDefault: jest.fn() }, { context: context as never });
    const handoff = JSON.parse(window.sessionStorage.getItem('sarashina-panel-handoff') || '{}');
    expect(handoff.time_range).toEqual({ from: '2026-11-27T01:00:00.000Z', to: '2026-11-27T02:00:00.000Z' });
    expect(handoff.question).toContain('2026-11-27T01:00:00.000Z〜2026-11-27T02:00:00.000Z');
  });
});
