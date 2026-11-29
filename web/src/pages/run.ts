import { h } from '../lib/dom.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';

/** Placeholder until this screen is built. */
export function runPage(_id: number): RenderResult {
  return pageOf(
    'run',
    h('h1', { id: 'page-title', tabindex: '-1' }, 'run'),
    h('p', null, 'Not built yet.'),
  );
}
