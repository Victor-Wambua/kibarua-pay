import { h, type Child } from './dom.ts';
import type { RenderResult } from './router.ts';
import { notice } from './components.ts';
import { ApiError } from './api.ts';
import { S } from '../strings/index.ts';

/** What a screen function returns: the page title (for the tab and the history) and its content. */
export type Handler = (
  q: URLSearchParams,
  p: Record<string, string>,
) => Promise<RenderResult> | RenderResult;

/** A page: a vertical stack whose first child is the h1 that receives focus on arrival. */
export function pageOf(title: string, ...children: Child[]): RenderResult {
  return { title, node: h('div', { class: 'stack' }, ...children) };
}

/** A page's own load failure, shown where the page would be, with a way to try again. */
export function failure(e: unknown): RenderResult {
  const offline = e instanceof ApiError && e.code === 'network';
  return {
    title: S.errors.loadFailed,
    node: h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.loadFailed),
      notice(
        'bad',
        null,
        offline ? S.errors.network : e instanceof Error ? e.message : S.errors.loadFailedHint,
      ),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: () => window.dispatchEvent(new HashChangeEvent('hashchange')),
        },
        S.common.retry,
      ),
    ),
  };
}
