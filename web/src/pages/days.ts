import type { DaySummary } from '../../../server/domain/muster.ts';
import { api } from '../lib/api.ts';
import { dataTable, status as statusChip } from '../lib/components.ts';
import { outbox } from '../lib/draft.ts';
import { h } from '../lib/dom.ts';
import { hoursText, shortDay } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings/index.ts';

const M = S.muster;

/** The last two weeks at the foreman's site, with what became of each roll. */
export async function daysPage(): Promise<RenderResult> {
  const me = current();
  const siteId = me?.user.siteId ?? 0;
  const days = await api.get<DaySummary[]>(`/api/muster/recent?siteId=${siteId}`);
  const unsent = new Set(
    outbox()
      .filter((q) => q.siteId === siteId)
      .map((q) => q.date),
  );
  const kind = (s: string) =>
    s === 'confirmed' ? 'ok' : s === 'flagged' ? 'bad' : s === 'submitted' ? 'info' : 'warn';
  return pageOf(
    M.daysTitle,
    h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        null,
        h('h1', { id: 'page-title', tabindex: '-1' }, M.daysTitle),
        h('p', null, M.daysLead),
      ),
    ),
    dataTable<DaySummary>({
      caption: M.daysTitle,
      hideCaption: true,
      cardsBelowRem: 30,
      columns: [
        {
          label: 'Day',
          rowHeader: true,
          cell: (d) => h('a', { href: `#/muster?date=${d.date}` }, shortDay(d.date)),
        },
        {
          label: 'Roll',
          cell: (d) =>
            unsent.has(d.date)
              ? statusChip('warn', M.daysUnsent)
              : d.status === 'none'
                ? h('span', { class: 'muted' }, M.daysNone)
                : statusChip(kind(d.status), S.status[d.status] as string),
        },
        { label: 'Present', num: true, cell: (d) => String(d.present + d.late) },
        { label: 'Half', num: true, cell: (d) => String(d.half) },
        { label: 'Absent', num: true, cell: (d) => String(d.absent) },
        {
          label: 'Overtime',
          num: true,
          cell: (d) => (d.overtimeMinutes ? hoursText(d.overtimeMinutes) : ''),
        },
      ],
      rows: days,
    }),
  );
}
