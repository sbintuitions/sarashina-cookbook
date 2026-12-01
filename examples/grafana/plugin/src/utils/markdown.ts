import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { appSubUrl } from './constants';

export function exploreUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw, document.location.origin);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return undefined;
    }
    const prefix = appSubUrl();
    const explorePath = `${prefix}/explore`;
    const pathname = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
    if (pathname !== '/explore' && pathname !== explorePath) {
      return undefined;
    }
    return `${explorePath}${url.search}${url.hash}`;
  } catch {
    return undefined;
  }
}

export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false, gfm: true, breaks: true });
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'iframe', 'img', 'video', 'audio', 'object', 'embed'],
  });
  const node = new DOMParser().parseFromString(clean, 'text/html');
  node.querySelectorAll('a').forEach((anchor) => {
    const safe = exploreUrl(anchor.getAttribute('href') || '');
    if (!safe) {
      anchor.replaceWith(node.createTextNode(anchor.textContent || ''));
      return;
    }
    anchor.setAttribute('href', safe);
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noreferrer noopener');
  });
  return node.body.innerHTML;
}
