import '../styles/manage.css';
import type { Dashboard, WeekCost } from '../../../server/domain/reports.ts';
import { api } from '../lib/api.ts';
import { dataTable, empty, money, pageHead } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatKes, percentText, weekText } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';
import { role } from '../lib/session.ts';
import { S } from '../strings/index.ts';

const M = S.manage.dashboard;

/** Which roles can open the screen an attention item points to. */
const OPENS: Record<string, string[]> = {
  '#/inbox': ['manager'],
  '#/runs': ['owner', 'manager', 'accountant', 'auditor'],
  '#/review': ['manager', 'auditor'],
};

/** A bar whose width is set through the style object, which a strict content policy allows, and which is hidden from screen readers because the figure is beside it. */
function bar(value: number, max: number): HTMLElement {
  const fill = h('span', { class: 'bar-fill' });
  fill.style.setProperty(
    'width',
    `${max > 0 ? Math.max(value > 0 ? 2 : 0, Math.round((value * 100) / max)) : 0}%`,
  );
  return h('span', { class: 'bar', 'aria-hidden': 'true' }, fill);
}

const runWord = (s: WeekCost['runState']) =>
  s === 'approved' ? M.runApproved : s === 'prepared' ? M.runPrepared : M.runNone;

export async function dashboardPage(): Promise<RenderResult> {
  const d = await api.get<Dashboard>('/api/dashboard');
  const mine = role() ?? '';
  const max = Math.max(0, ...d.weeks.map((w) => w.grossKes));

  const attention = d.attention.length
    ? h(
        'ul',
        { class: 'attention' },
        ...d.attention.map((a) =>
          h(
            'li',
            null,
            (OPENS[a.where] ?? []).includes(mine)
              ? h('a', { href: a.where }, a.label)
              : h('span', null, a.label),
            h('span', { class: 'n' }, String(a.count)),
          ),
        ),
      )
    : empty(M.attentionNone);

  const siteIds = [...new Set(d.weeks.map((w) => w.siteId))];
  const costTables = siteIds.map((id) => {
    const rows = d.weeks
      .filter((w) => w.siteId === id)
      .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
    const total = d.siteTotals.find((s) => s.siteId === id);
    const name = rows[0]?.siteName ?? '';
    return h(
      'div',
      { class: 'cost-table-group stack-s' },
      h('h3', null, M.total(name)),
      total
        ? h(
            'p',
            { class: 'muted' },
            M.totalLine(total.grossKes, percentText(total.overtimeShareBp)),
          )
        : null,
      dataTable<WeekCost>({
        caption: name,
        hideCaption: true,
        cardsBelowRem: 34,
        columns: [
          { label: M.colWeek, rowHeader: true, cell: (w) => weekText(w.periodEnd) },
          { label: M.colDays, num: true, cell: (w) => String(w.workerDays) },
          {
            label: M.colWages,
            num: true,
            cell: (w) => h('span', { class: 'cost-cell' }, money(w.grossKes), bar(w.grossKes, max)),
          },
          {
            label: M.colOvertime,
            num: true,
            cell: (w) =>
              percentText(
                w.regularMinutes + w.overtimeMinutes === 0
                  ? 0
                  : Math.round(
                      (w.overtimeMinutes * 10_000) / (w.regularMinutes + w.overtimeMinutes),
                    ),
              ),
          },
          { label: M.colRun, cell: (w) => runWord(w.runState) },
        ],
        rows,
      }),
    );
  });

  return pageOf(
    M.title,
    pageHead(M.title, M.lead),
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'd-att' },
      h('h2', { id: 'd-att' }, M.attention),
      attention,
    ),
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'd-glance' },
      h('h2', { id: 'd-glance' }, M.glance),
      h(
        'dl',
        { class: 'glance' },
        h(
          'div',
          null,
          h('dt', null, M.advances),
          h('dd', null, formatKes(d.advancesOutstandingKes)),
        ),
        h('div', null, h('dt', null, M.disputes), h('dd', null, String(d.openDisputes))),
        h(
          'div',
          null,
          h('dt', null, M.runsWaiting),
          h('dd', null, String(d.runsByState.find((r) => r.state === 'prepared')?.count ?? 0)),
        ),
      ),
      h('h3', null, M.runs),
      d.runsByState.length
        ? h(
            'ul',
            { class: 'plain muted' },
            ...d.runsByState.map((r) =>
              h('li', null, `${r.count} ${M.runState[r.state] ?? r.state}`),
            ),
          )
        : h('p', { class: 'muted' }, M.runsNone),
    ),
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'd-cost' },
      h('h2', { id: 'd-cost' }, M.cost),
      h('p', { class: 'muted' }, M.costLead),
      ...costTables,
    ),
  );
}
