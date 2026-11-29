import type { PayoutException } from '../../../server/domain/payouts.ts';
import type { PeriodRow, RunSummary } from '../../../server/domain/runs.ts';
import { api, ApiError } from '../lib/api.ts';
import { announce, toast } from '../lib/announce.ts';
import { button, dataTable, empty, money, notice } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDate, weekText } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import { payoutChip, stateChip } from '../lib/pay-ui.ts';
import { go, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings/index.ts';
import '../styles/pay.css';

const P = S.pay.runs;

/** Pay weeks that have ended, every run, and the payout lines waiting for a person. */
export async function runsPage(): Promise<RenderResult> {
  const role = current()?.user.role;
  const canPrepare = role === 'accountant' || role === 'manager';
  const [periods, runs, queue] = await Promise.all([
    canPrepare ? api.get<PeriodRow[]>('/api/runs/periods') : Promise.resolve([] as PeriodRow[]),
    api.get<RunSummary[]>('/api/runs'),
    api.get<PayoutException[]>('/api/payouts/exceptions'),
  ]);
  const problem = h('div', { 'aria-live': 'assertive' });

  const prepare = (row: PeriodRow, btn: HTMLButtonElement): void => {
    btn.disabled = true;
    btn.textContent = P.preparing;
    problem.replaceChildren();
    api
      .post<{ id: number }>('/api/runs/prepare', { siteId: row.siteId, periodEnd: row.periodEnd })
      .then((r) => {
        toast(P.prepared);
        go(`/run/${r.id}`);
      })
      .catch((e: unknown) => {
        const n = notice(
          'bad',
          P.prepareFailed,
          e instanceof ApiError || e instanceof Error ? e.message : String(e),
        );
        n.setAttribute('tabindex', '-1');
        problem.replaceChildren(n);
        n.focus();
        announce(`${P.prepareFailed}. ${e instanceof Error ? e.message : ''}`);
        btn.disabled = false;
        btn.textContent = P.prepare;
      });
  };

  const weeks = canPrepare
    ? h(
        'section',
        { class: 'stack', 'aria-labelledby': 'weeks-h' },
        h('h2', { id: 'weeks-h' }, P.weeksTitle),
        h('p', { class: 'muted' }, P.weeksLead),
        problem,
        dataTable<PeriodRow>({
          caption: P.weeksTitle,
          hideCaption: true,
          cardsBelowRem: 44,
          empty: empty(P.weeksNone),
          columns: [
            {
              label: P.colWeek,
              rowHeader: true,
              cell: (r) => h('span', { class: 'nowrap' }, weekText(r.periodEnd)),
            },
            { label: P.colSite, cell: (r) => r.siteName },
            { label: P.colDays, num: true, cell: (r) => P.daysCount(r.confirmedDays) },
            { label: P.colWaiting, cell: (r) => P.waiting(r.waitingRolls) },
            {
              label: P.colState,
              cell: (r) =>
                h(
                  'div',
                  { class: 'stack-s' },
                  stateChip(r.state),
                  r.runId !== null
                    ? h(
                        'a',
                        {
                          class: 'btn btn--small',
                          href: `#/run/${r.runId}`,
                          'aria-label': P.openFor(r.siteName, weekText(r.periodEnd)),
                        },
                        P.open,
                      )
                    : button(P.prepare, {
                        small: true,
                        kind: 'primary',
                        ariaLabel: P.prepareFor(r.siteName, weekText(r.periodEnd)),
                        onclick: (e) => prepare(r, e.currentTarget as HTMLButtonElement),
                      }),
                ),
            },
          ],
          rows: periods.filter(
            (r) => r.runId !== null || r.confirmedDays > 0 || r.waitingRolls > 0,
          ),
        }),
      )
    : null;

  const list = h(
    'section',
    { class: 'stack', 'aria-labelledby': 'runs-h' },
    h('h2', { id: 'runs-h' }, P.listTitle),
    dataTable<RunSummary>({
      caption: P.listTitle,
      hideCaption: true,
      cardsBelowRem: 56,
      empty: empty(P.listNone),
      columns: [
        {
          label: P.colWeek,
          rowHeader: true,
          cell: (r) => h('a', { class: 'nowrap', href: `#/run/${r.id}` }, weekText(r.periodEnd)),
        },
        { label: P.colSite, cell: (r) => r.siteName },
        {
          label: P.colVersion,
          num: true,
          cell: (r) => (r.kind === 'reversal' ? '' : String(r.version)),
        },
        { label: P.colState, cell: (r) => stateChip(r.state) },
        { label: P.colNet, num: true, cell: (r) => money(r.netKes) },
        { label: P.colLines, num: true, cell: (r) => String(r.lineCount) },
        {
          label: P.colExceptions,
          num: true,
          cell: (r) => (r.state === 'prepared' ? P.exceptionsCount(r.blocking) : ''),
        },
        {
          label: P.colPayout,
          cell: (r) =>
            r.state === 'approved' ? P.payoutCounts(r.paid, r.rejected, r.queued) : P.payoutNone,
        },
      ],
      rows: runs,
    }),
  );

  const queueBox = h(
    'section',
    { class: 'stack', 'aria-labelledby': 'queue-h' },
    h('h2', { id: 'queue-h' }, P.queueTitle),
    h('p', { class: 'muted' }, P.queueLead),
    dataTable<PayoutException>({
      caption: P.queueTitle,
      hideCaption: true,
      cardsBelowRem: 44,
      empty: empty(P.queueNone),
      columns: [
        { label: P.queueWorker, rowHeader: true, cell: (q) => `${q.workerNo} ${q.firstName}` },
        {
          label: P.queueRun,
          cell: (q) =>
            h('a', { href: `#/run/${q.runId}` }, `${q.siteName}, ${formatDate(q.periodEnd)}`),
        },
        { label: P.queueAmount, num: true, cell: (q) => money(q.amountKes) },
        { label: P.queuePhone, cell: (q) => h('span', { class: 'mono nowrap' }, q.phoneMasked) },
        {
          label: P.queueReason,
          cell: (q) => h('span', null, payoutChip('rejected'), ' ', q.reason),
        },
      ],
      rows: queue,
    }),
  );

  return pageOf(
    P.title,
    h(
      'div',
      { class: 'page-head' },
      h('div', null, h('h1', { id: 'page-title', tabindex: '-1' }, P.title), h('p', null, P.lead)),
    ),
    weeks,
    list,
    queueBox,
  );
}
