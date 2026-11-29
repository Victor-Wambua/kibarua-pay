import { h } from '../lib/dom.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';

/** Placeholder until this screen is built. */
export function payslipPage(_id: number): RenderResult {
  return pageOf(
    'payslip',
    h('h1', { id: 'page-title', tabindex: '-1' }, 'payslip'),
    h('p', null, 'Not built yet.'),
  );
}
