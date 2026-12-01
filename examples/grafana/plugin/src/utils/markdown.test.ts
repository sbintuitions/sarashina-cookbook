import { config } from '@grafana/runtime';
import { exploreUrl, renderMarkdown } from './markdown';

jest.mock('@grafana/runtime', () => ({ config: { appSubUrl: '' } }));

describe('Explore URLs under the configured Grafana sub-url', () => {
  beforeEach(() => {
    config.appSubUrl = '';
  });

  it.each([
    ['', '/explore?orgId=1', '/explore?orgId=1'],
    ['/', '/explore?orgId=1', '/explore?orgId=1'],
    ['/grafana/', '/explore?orgId=1', '/grafana/explore?orgId=1'],
    ['/grafana', '/grafana/explore?orgId=1', '/grafana/explore?orgId=1'],
  ])('normalizes appSubUrl %s and canonicalizes %s', (appSubUrl, raw, expected) => {
    config.appSubUrl = appSubUrl;
    expect(exploreUrl(raw)).toBe(expected);
  });

  it.each([
    'javascript:alert(1)',
    '/unconfigured/explore?orgId=1',
    '/unconfigured/path',
    '/grafana/other',
  ])('rejects an untrusted or non-Explore target: %s', (raw) => {
    config.appSubUrl = '/grafana/';
    expect(exploreUrl(raw)).toBeUndefined();
  });

  it('sanitizes rendered Markdown and prefixes only safe Explore links', () => {
    config.appSubUrl = '/grafana/';
    const html = renderMarkdown([
      '[Explore](/explore?left=%7B%22expr%22%3A%22up%22%7D&orgId=1)',
      '[Bad protocol](javascript:alert(1))',
      '[Bad path](/unconfigured/explore)',
      '<img src=x onerror=alert(1)>',
    ].join('\n'));
    const node = new DOMParser().parseFromString(html, 'text/html');
    const anchor = node.querySelector('a');
    expect(anchor?.getAttribute('href')).toBe('/grafana/explore?left=%7B%22expr%22%3A%22up%22%7D&orgId=1');
    expect(anchor?.outerHTML).toContain('&amp;orgId=1');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noreferrer noopener');
    expect(node.querySelectorAll('a')).toHaveLength(1);
    expect(node.body.textContent).toContain('Bad protocol');
    expect(node.body.textContent).toContain('Bad path');
    expect(node.querySelector('img')).toBeNull();
  });
});
