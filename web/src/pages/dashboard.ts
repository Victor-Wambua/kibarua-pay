import { h } from '../lib/dom.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';

/** Placeholder until this screen is built. */
export function dashboardPage(): RenderResult {
  return pageOf(
    'dashboard',
    h('h1', { id: 'page-title', tabindex: '-1' }, 'dashboard'),
    h('p', null, 'Not built yet.'),
  );
}
