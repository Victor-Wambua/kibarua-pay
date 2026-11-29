import { button } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';
import { current, signOut } from '../lib/session.ts';
import { navFor } from '../shell.ts';
import { S } from '../strings/index.ts';

const M = S.muster;

/** The pages that do not fit in the phone's bottom bar, and the account. */
export function morePage(): RenderResult {
  const me = current();
  const extra = me ? navFor(me.user.role).filter((i) => !i.primary) : [];
  return pageOf(
    M.moreTitle,
    h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        null,
        h('h1', { id: 'page-title', tabindex: '-1' }, M.moreTitle),
        h('p', null, M.moreLead),
      ),
    ),
    extra.length
      ? h(
          'section',
          { class: 'stack', 'aria-labelledby': 'more-pages' },
          h('h2', { id: 'more-pages' }, M.morePages),
          h(
            'ul',
            { class: 'plain big-links' },
            ...extra.map((i) =>
              h('li', null, h('a', { class: 'btn btn--block', href: `#${i.href}` }, i.label)),
            ),
          ),
        )
      : null,
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'more-account' },
      h('h2', { id: 'more-account' }, M.moreAccount),
      h(
        'p',
        null,
        h('strong', null, me?.user.name ?? ''),
        ' · ',
        S.roles[me?.user.role ?? ''] ?? '',
      ),
      button(S.top.signOut, {
        onclick: async () => {
          await signOut();
          location.hash = '#/';
          location.reload();
        },
      }),
    ),
  );
}
