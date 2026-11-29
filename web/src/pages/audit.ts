import '../styles/manage.css';
import type { BookCheck } from '../../../server/domain/books.ts';
import type { TrialBalanceRow } from '../../../server/domain/journal.ts';
import type { AuditRow } from '../../../server/domain/reports.ts';
import { api } from '../lib/api.ts';
import { dataTable, empty, pageHead, status, tabBar } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatAmount, formatDateTime } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import { go, type RenderResult } from '../lib/router.ts';
import { S } from '../strings/index.ts';

const M = S.manage.audit;
const PAGE = 50;

const detailText = (d: Record<string, unknown>): string =>
  Object.entries(d)
    .map(([k, v]) => `${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}`)
    .join(', ');

async function logTab(q: URLSearchParams): Promise<HTMLElement> {
  const action = q.get('action') ?? '';
  const before = q.get('before') ?? '';
  const rows = await api.get<AuditRow[]>(
    `/api/audit?${new URLSearchParams({ ...(action ? { action } : {}), ...(before ? { before } : {}) })}`,
  );
  const select = h(
    'select',
    { id: 'audit-action', name: 'action' },
    h('option', { value: '' }, M.filterAll),
    ...M.filters.map(([v, label]) =>
      h('option', { value: v, ...(v === action ? { selected: true } : {}) }, label),
    ),
  );
  const form = h(
    'form',
    {
      class: 'audit-filter no-print',
      onsubmit: (e: Event) => {
        e.preventDefault();
        go(`/audit?tab=log${select.value ? `&action=${select.value}` : ''}`);
      },
    },
    h('div', { class: 'field' }, h('label', { for: 'audit-action' }, M.filter), select),
    h('button', { class: 'btn', type: 'submit' }, M.filterGo),
  );
  const last = rows[rows.length - 1];
  const actionPart = action ? `&action=${action}` : '';
  return h(
    'div',
    { class: 'stack' },
    form,
    dataTable<AuditRow>({
      caption: M.title,
      hideCaption: true,
      wide: true,
      empty: empty(M.none),
      columns: [
        { label: M.colTime, rowHeader: true, cell: (r) => formatDateTime(r.at) },
        { label: M.colWho, cell: (r) => `${r.actor}, ${S.roles[r.role] ?? r.role}` },
        { label: M.colAction, cell: (r) => h('span', { class: 'mono' }, r.action) },
        { label: M.colAbout, cell: (r) => M.about(r.entity, r.entityId) },
        {
          label: M.colDetail,
          cell: (r) => h('span', { class: 'audit-detail' }, detailText(r.detail)),
        },
      ],
      rows,
    }),
    h(
      'nav',
      { class: 'pager no-print', 'aria-label': 'Pages of the log' },
      before ? h('a', { class: 'btn', href: `#/audit?tab=log${actionPart}` }, M.newest) : null,
      rows.length === PAGE && last
        ? h('a', { class: 'btn', href: `#/audit?tab=log${actionPart}&before=${last.id}` }, M.older)
        : null,
    ),
  );
}

async function booksTab(): Promise<HTMLElement> {
  const d = await api.get<{ checks: BookCheck[]; trialBalance: TrialBalanceRow[] }>('/api/books');
  const debit = d.trialBalance.reduce((s, r) => s + r.debit, 0);
  const credit = d.trialBalance.reduce((s, r) => s + r.credit, 0);
  return h(
    'div',
    { class: 'stack-l' },
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'bk-checks' },
      h('h2', { id: 'bk-checks' }, M.booksTitle),
      h('p', { class: 'muted' }, M.booksLead),
      dataTable<BookCheck>({
        caption: M.booksTitle,
        hideCaption: true,
        cardsBelowRem: 40,
        columns: [
          { label: M.colCheck, rowHeader: true, cell: (c) => c.label },
          { label: M.colResult, cell: (c) => status(c.ok ? 'ok' : 'bad', c.ok ? M.pass : M.fail) },
          { label: M.colExplain, cell: (c) => c.detail },
        ],
        rows: d.checks,
      }),
    ),
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'bk-trial' },
      h('h2', { id: 'bk-trial' }, M.trialTitle),
      h('p', { class: 'muted' }, M.trialLead),
      dataTable<TrialBalanceRow>({
        caption: M.trialTitle,
        hideCaption: true,
        compact: true,
        empty: empty(M.none),
        columns: [
          { label: M.colAccount, rowHeader: true, cell: (r) => `${r.account} ${r.name}` },
          { label: M.colDebit, num: true, cell: (r) => formatAmount(r.debit) },
          { label: M.colCredit, num: true, cell: (r) => formatAmount(r.credit) },
        ],
        rows: d.trialBalance,
        footer: [
          h(
            'tr',
            { class: 'is-total' },
            h('th', { scope: 'row' }, M.totalRow),
            h('td', { class: 'num' }, formatAmount(debit)),
            h('td', { class: 'num' }, formatAmount(credit)),
          ),
        ],
      }),
    ),
  );
}

/** The append-only audit log, and the independent check that the books still add up. */
export async function auditPage(q: URLSearchParams): Promise<RenderResult> {
  const tab = q.get('tab') === 'books' ? 'books' : 'log';
  return pageOf(
    M.title,
    pageHead(M.title, M.lead),
    tabBar('/audit', M.tabs, tab),
    tab === 'books' ? await booksTab() : await logTab(q),
  );
}
