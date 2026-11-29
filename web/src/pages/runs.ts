import { h } from '../lib/dom.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';

/** Placeholder until this screen is built. */
export function runsPage(): RenderResult {
  return pageOf(
    'runs',
    h('h1', { id: 'page-title', tabindex: '-1' }, 'runs'),
    h('p', null, 'Not built yet.'),
  );
}
