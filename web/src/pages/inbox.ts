import { h } from '../lib/dom.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';

/** Placeholder until this screen is built. */
export function inboxPage(): RenderResult {
  return pageOf(
    'inbox',
    h('h1', { id: 'page-title', tabindex: '-1' }, 'inbox'),
    h('p', null, 'Not built yet.'),
  );
}
