import { h } from '../lib/dom.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';

/** Placeholder until this screen is built. */
export function reviewPage(): RenderResult {
  return pageOf(
    'review',
    h('h1', { id: 'page-title', tabindex: '-1' }, 'review'),
    h('p', null, 'Not built yet.'),
  );
}
