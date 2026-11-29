import { h } from '../lib/dom.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';

/** Placeholder until this screen is built. */
export function auditPage(_q: URLSearchParams): RenderResult {
  return pageOf(
    'audit',
    h('h1', { id: 'page-title', tabindex: '-1' }, 'audit'),
    h('p', null, 'Not built yet.'),
  );
}
