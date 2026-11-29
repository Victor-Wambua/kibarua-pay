import type { ExceptionView, RunLineView, RunView } from '../../../server/domain/runs.ts';
import { api, ApiError } from '../lib/api.ts';
import { announce, toast } from '../lib/announce.ts';
import {
  askDialog,
  buildForm,
  button,
  confirmDialog,
  dataTable,
  empty,
  kv,
  money,
  notice,
  status,
} from '../lib/components.ts';
import { h, type Child } from '../lib/dom.ts';
import { formatDateTime, hoursText, shortDay, weekText } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import {
  downloadText,
  payoutChip,
  revealAfterRender,
  runPendingReveal,
  stateChip,
} from '../lib/pay-ui.ts';
import { go, refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings/index.ts';
import '../styles/pay.css';

const P = S.pay.run;
const PO = S.pay;

const when = (who: string, at: number | null): Child =>
  at === null ? P.notYet : P.on(who, formatDateTime(at));

/** One run: its totals, exceptions, approval, lines, and after approval the simulated payout. */
export async function runPage(id: number): Promise<RenderResult> {
  const role = current()?.user.role;
  const canAct = role === 'accountant' || role === 'manager';
  const view = await api.get<RunView>(`/api/runs/${id}`);
  const run = view.run;
  const week = weekText(run.periodEnd);
  const title = P.title(run.siteName, week);
  const payouts = view.lines.flatMap((l) => (l.payout ? [{ line: l, payout: l.payout }] : []));
  const count = (s: string) => payouts.filter((p) => p.payout.status === s).length;
  const blocking = view.exceptions.filter((e) => e.severity === 'blocking');

  // ---- status panel: the one place that says where the run stands -----------------------------------------------------
  const stateText =
    run.state === 'prepared'
      ? P.statusPrepared
      : run.state === 'approved'
        ? P.statusApproved
        : run.state === 'superseded'
          ? P.statusSuperseded
          : run.state === 'reversed'
            ? P.statusReversed
            : P.statusReversal;
  const links: Child[] = [];
  if (run.supersededByRunId)
    links.push(h('a', { href: `#/run/${run.supersededByRunId}` }, P.replacedBy));
  if (run.reversedByRunId)
    links.push(h('a', { href: `#/run/${run.reversedByRunId}` }, P.reversedBy));
  if (run.reversesRunId) links.push(h('a', { href: `#/run/${run.reversesRunId}` }, P.reverses));
  if (run.supersedesRunId)
    links.push(h('a', { href: `#/run/${run.supersedesRunId}` }, P.supersedes));
  const opts = run.options;
  const optionNotes: Child[] = [];
  if (opts.deferDeductionIds.length)
    optionNotes.push(h('li', null, P.optionsDeferred(opts.deferDeductionIds.length)));
  if (opts.excludeDates.length)
    optionNotes.push(h('li', null, P.optionsExcluded(opts.excludeDates.map(shortDay).join(', '))));
  const statusPanel = h(
    'section',
    {
      id: 'run-status',
      class: 'panel stack run-status',
      tabindex: '-1',
      'aria-labelledby': 'run-status-h',
    },
    h('h2', { id: 'run-status-h' }, P.statusTitle),
    h('p', null, stateChip(run.state), ' ', stateText),
    run.kind === 'reversal' && run.reason ? h('p', null, run.reason) : null,
    kv([
      [P.site, run.siteName],
      [P.week, h('span', { class: 'nowrap' }, week)],
      [P.version, String(run.version)],
      [P.preparedBy, when(run.preparedBy, run.preparedAt)],
      [P.approvedBy, run.state === 'reversal' ? '' : when(run.approvedBy ?? '', run.approvedAt)],
      [P.workers, String(run.lineCount)],
      [P.gross, money(run.grossKes)],
      ...(run.adjustKes ? ([[P.adjust, money(run.adjustKes)]] as [string, Child][]) : []),
      [P.deductions, money(run.deductionsKes)],
      [P.net, h('strong', null, money(run.netKes))],
      ...(run.state === 'approved'
        ? ([
            [
              S.pay.run.payoutTitle,
              S.pay.run.payoutCounts(count('paid'), count('rejected'), count('queued')),
            ],
          ] as [string, Child][])
        : []),
    ]),
    optionNotes.length ? h('ul', null, ...optionNotes) : null,
    links.length ? h('p', { class: 'cluster' }, ...links) : null,
  );

  // ---- exceptions ---------------------------------------------------------------------------------------------------------
  const rebuildWith =
    (change: Record<string, unknown>, okToast: string) => async (): Promise<void> => {
      const r = await api.post<{ id: number }>(`/api/runs/${run.id}/rebuild`, change);
      toast(okToast);
      go(`/run/${r.id}`);
    };
  const nextStep = (e: ExceptionView): string =>
    e.kind === 'negative_net'
      ? P.nextNegative
      : e.kind === 'unconfirmed_day'
        ? P.nextUnconfirmed
        : e.kind === 'duplicate_day'
          ? P.nextDuplicate
          : '';
  const actions = (e: ExceptionView): Child[] => {
    if (run.state !== 'prepared' || !canAct) return [];
    const out: Child[] = [];
    if (e.kind === 'negative_net' && e.refType === 'deduction' && e.refId)
      out.push(
        button(P.defer, {
          small: true,
          onclick: () =>
            confirmDialog(
              P.deferTitle,
              [h('p', null, P.deferBody)],
              P.deferOk,
              rebuildWith({ deferDeductionIds: [e.refId] }, P.rebuilt),
            ),
        }),
      );
    if (e.kind === 'unconfirmed_day' && e.date) {
      const date = e.date;
      out.push(
        button(P.leaveOut, {
          small: true,
          onclick: () =>
            confirmDialog(
              P.leaveOutTitle,
              [h('p', null, P.leaveOutBody)],
              P.leaveOutOk,
              rebuildWith({ excludeDates: [date] }, P.rebuilt),
            ),
        }),
        h(
          'a',
          { class: 'btn btn--small', href: `#/muster?site=${run.siteId}&date=${date}` },
          P.openRoll,
        ),
      );
    }
    return out;
  };
  const exceptionsBox =
    run.state === 'prepared' || view.exceptions.length
      ? h(
          'section',
          { class: 'stack', 'aria-labelledby': 'ex-h' },
          h('h2', { id: 'ex-h' }, P.exceptionsTitle),
          blocking.length
            ? notice('warn', null, P.blockingCount(blocking.length))
            : run.state === 'prepared'
              ? notice('ok', null, P.exceptionsNone)
              : null,
          view.stale ? notice('warn', P.stale, view.stale) : null,
          view.exceptions.length
            ? h(
                'ul',
                { class: 'plain exceptions' },
                ...view.exceptions.map((e) =>
                  h(
                    'li',
                    { class: 'exception stack-s' },
                    h(
                      'p',
                      null,
                      e.severity === 'blocking'
                        ? status('bad', P.blocking)
                        : status('info', P.info),
                    ),
                    h('p', null, e.detail),
                    e.severity === 'blocking' && nextStep(e)
                      ? h('p', { class: 'muted' }, nextStep(e))
                      : null,
                    actions(e).length ? h('div', { class: 'cluster' }, ...actions(e)) : null,
                  ),
                ),
              )
            : null,
        )
      : null;

  // ---- approval -------------------------------------------------------------------------------------------------------------
  const result = h('div', { 'aria-live': 'assertive' });
  const approveBtn = button(P.approve, { kind: 'primary', block: false });
  approveBtn.addEventListener('click', () => {
    approveBtn.disabled = true;
    approveBtn.textContent = P.approving;
    result.replaceChildren();
    api
      .post(`/api/runs/${run.id}/approve`, {})
      .then(() => {
        revealAfterRender('run-status', P.approved);
        toast(P.approved);
        refresh();
      })
      .catch((e: unknown) => {
        const msg = e instanceof ApiError || e instanceof Error ? e.message : String(e);
        const n = notice('bad', P.approveRefused, msg);
        n.setAttribute('tabindex', '-1');
        result.replaceChildren(n);
        n.focus();
        announce(`${P.approveRefused}. ${msg}`);
        approveBtn.disabled = false;
        approveBtn.textContent = P.approve;
      });
  });
  const approveBox =
    run.state === 'prepared' && (role === 'accountant' || role === 'manager')
      ? h(
          'section',
          { class: 'panel stack', 'aria-labelledby': 'ap-h' },
          h('h2', { id: 'ap-h' }, P.approveTitle),
          h('p', null, P.approveLead),
          view.approveBlockedBy
            ? h(
                'p',
                { class: 'hint' },
                h('strong', null, `${P.approveHint}: `),
                view.approveBlockedBy,
              )
            : null,
          h(
            'div',
            { class: 'cluster' },
            approveBtn,
            button(P.rebuild, {
              onclick: () =>
                confirmDialog(
                  P.rebuildTitle,
                  [h('p', null, P.rebuildBody)],
                  P.rebuildOk,
                  rebuildWith({}, P.rebuilt),
                ),
            }),
          ),
          result,
        )
      : null;

  // ---- lines ---------------------------------------------------------------------------------------------------------------
  const daysText = (l: RunLineView): string =>
    `${l.days.filter((d) => d.status !== 'absent').length} days, ${hoursText(l.regularMinutes + l.overtimeMinutes)}`;
  const lineDetails = (l: RunLineView): HTMLElement =>
    h(
      'details',
      { class: 'how' },
      h('summary', null, P.howWorked),
      h(
        'div',
        { class: 'stack-s' },
        h(
          'ul',
          { class: 'plain how-list how-totals' },
          h(
            'li',
            null,
            `${P.colOvertime}: `,
            h('span', { class: 'nowrap' }, hoursText(l.overtimeMinutes)),
          ),
          h('li', null, `${P.colGross}: `, money(l.grossKes + l.adjustKes)),
          h('li', null, `${P.colDeductions}: `, money(l.deductionsKes)),
          l.payslipId
            ? h('li', null, h('a', { href: `#/payslip/${l.payslipId}` }, `${P.payslip}`))
            : null,
        ),
        l.days.length ? h('h3', null, P.daysHead) : null,
        l.days.length
          ? h(
              'ul',
              { class: 'plain how-list' },
              ...l.days.map((d) =>
                h(
                  'li',
                  null,
                  h('span', { class: 'nowrap' }, shortDay(d.date)),
                  ' ',
                  S.status[d.status] ?? d.status,
                  ', ',
                  h('span', { class: 'nowrap' }, hoursText(d.minutes)),
                  ', ',
                  money(d.baseKes + d.overtimeKes),
                ),
              ),
            )
          : null,
        h('h3', null, P.itemsHead),
        h(
          'ul',
          { class: 'plain how-list' },
          ...l.items.map((i) =>
            h(
              'li',
              null,
              `${PO.slip.kindLabels[i.kind] ?? i.kind}: ${i.label}, `,
              money(i.amountKes),
            ),
          ),
        ),
        l.carriedKes ? h('p', { class: 'muted' }, P.carried(l.carriedKes)) : null,
      ),
    );
  const approved = run.state === 'approved';
  const linesTable = dataTable<RunLineView>({
    caption: P.linesTitle,
    hideCaption: true,
    compact: true,
    empty: empty(P.nothingToPay),
    columns: [
      {
        label: P.colWorker,
        rowHeader: true,
        cell: (l) =>
          h(
            'div',
            null,
            h('span', { class: 'mono nowrap' }, l.workerNo),
            ' ',
            h('strong', null, l.firstName),
            h('small', { class: 'muted block' }, l.roleName),
            h('small', { class: 'muted block sub-days' }, daysText(l)),
            lineDetails(l),
          ),
      },
      {
        label: P.colDays,
        cell: (l) => h('span', { class: 'nowrap' }, daysText(l)),
      },
      {
        label: P.colOvertime,
        num: true,
        cell: (l) =>
          l.overtimeMinutes ? h('span', { class: 'nowrap' }, hoursText(l.overtimeMinutes)) : '',
      },
      { label: P.colGross, num: true, cell: (l) => money(l.grossKes + l.adjustKes) },
      { label: P.colDeductions, num: true, cell: (l) => money(l.deductionsKes) },
      {
        label: P.colNet,
        num: true,
        cell: (l) =>
          h(
            'span',
            { class: 'net' },
            h('strong', null, money(l.netKes)),
            l.netKes < 0
              ? status('bad', P.negative)
              : l.netKes === 0
                ? h('small', { class: 'muted' }, P.nothingToPay)
                : null,
          ),
      },
      ...(approved || view.lines.some((l) => l.payslipId)
        ? [
            {
              label: P.colPayslip,
              cell: (l: RunLineView): Child =>
                l.payslipId
                  ? h(
                      'a',
                      {
                        href: `#/payslip/${l.payslipId}`,
                        'aria-label': `${P.payslip} ${l.workerNo} ${l.firstName}`,
                      },
                      P.payslip,
                    )
                  : '',
            },
          ]
        : []),
    ],
    rows: view.lines,
  });

  // ---- payout (simulated) ---------------------------------------------------------------------------------------------
  const payoutBox = approved ? payoutPanel(view, payouts, role) : null;

  // ---- reverse -----------------------------------------------------------------------------------------------------------
  const reverseBox =
    approved && role === 'manager'
      ? h(
          'section',
          { class: 'stack', 'aria-labelledby': 'rv-h' },
          h('h2', { id: 'rv-h' }, P.reverse),
          h('p', { class: 'muted' }, P.reverseBody),
          button(P.reverse, {
            kind: 'danger',
            onclick: () =>
              askDialog({
                title: P.reverseTitle,
                body: [h('p', null, P.reverseBody)],
                fields: [
                  {
                    name: 'reason',
                    label: P.reverseReason,
                    hint: P.reverseReasonHint,
                    kind: 'textarea',
                    required: true,
                    maxlength: 300,
                  },
                ],
                submitLabel: P.reverseOk,
                onSubmit: async (v, key) => {
                  await api.post(`/api/runs/${run.id}/reverse`, { reason: v.reason }, key);
                  revealAfterRender('run-status', P.reversed);
                  toast(P.reversed);
                  refresh();
                },
              }),
          }),
        )
      : null;

  runPendingReveal();
  return pageOf(
    title,
    h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        null,
        h('h1', { id: 'page-title', tabindex: '-1' }, title),
        h('p', null, h('a', { href: '#/runs' }, `← ${P.back}`)),
      ),
    ),
    statusPanel,
    exceptionsBox,
    approveBox,
    h(
      'section',
      { class: 'stack lines-table', 'aria-labelledby': 'ln-h' },
      h('h2', { id: 'ln-h' }, P.linesTitle),
      view.lines.length ? linesTable : empty(P.nothingToPay),
    ),
    payoutBox,
    reverseBox,
  );
}

type Payouts = { line: RunLineView; payout: NonNullable<RunLineView['payout']> }[];

function payoutPanel(view: RunView, payouts: Payouts, role: string | undefined): HTMLElement {
  const PR = S.pay.run;
  const run = view.run;
  const paid = payouts.filter((p) => p.payout.status === 'paid').length;
  const rejected = payouts.filter((p) => p.payout.status === 'rejected');
  const queued = payouts.filter((p) => p.payout.status === 'queued').length;
  const runBtn = button(PR.payoutRun, { kind: 'primary', disabled: queued === 0 });
  const msg = h('div', { 'aria-live': 'assertive' });
  runBtn.addEventListener('click', () => {
    runBtn.disabled = true;
    runBtn.textContent = PR.payoutRunning;
    msg.replaceChildren();
    api
      .post<{ paid: number; rejected: number }>(`/api/runs/${run.id}/payout`, {})
      .then((r) => {
        const text = PR.payoutDone(r.paid, r.rejected);
        revealAfterRender('payout-status', text);
        toast(text);
        refresh();
      })
      .catch((e: unknown) => {
        const n = notice('bad', PR.payoutTitle, e instanceof Error ? e.message : String(e));
        msg.replaceChildren(n);
        runBtn.disabled = false;
        runBtn.textContent = PR.payoutRun;
      });
  });

  const fixForm = (p: Payouts[number]): HTMLElement => {
    if (role !== 'accountant') return h('p', { class: 'hint' }, PR.phoneNeedsAccountant);
    const form = buildForm({
      name: `New number for ${p.line.workerNo}`,
      fields: [
        {
          name: 'phone',
          label: `${PR.phone}, ${p.line.workerNo} ${p.line.firstName}`,
          kind: 'tel',
          hint: PR.phoneHint,
          required: true,
          autocomplete: 'off',
          maxlength: 20,
          enterkeyhint: 'go',
        },
      ],
      submitLabel: PR.phoneSubmit,
      onSubmit: async (v, key) => {
        await api.post(`/api/workers/${p.line.workerId}/phone`, { phone: v.phone }, key);
        const r = await api.post<{ outcome: string }>(`/api/payouts/${p.payout.id}/retry`, {});
        const text = PR.retried(p.line.firstName, r.outcome);
        revealAfterRender('payout-status', text);
        toast(text);
        refresh();
      },
    });
    return form.el;
  };

  return h(
    'section',
    { id: 'payout-status', class: 'panel stack payout', tabindex: '-1', 'aria-labelledby': 'po-h' },
    h('h2', { id: 'po-h' }, PR.payoutTitle),
    notice('info', S.pay.simulatedNote, PR.payoutLead),
    payouts.length === 0
      ? h('p', null, PR.payoutNoLines)
      : h(
          'div',
          { class: 'stack' },
          h('p', null, h('strong', null, PR.payoutCounts(paid, rejected.length, queued))),
          role === 'accountant'
            ? queued === 0
              ? h('p', { class: 'hint' }, PR.payoutNoneToRun)
              : h('div', { class: 'cluster' }, runBtn)
            : h('p', { class: 'hint' }, PR.payoutRole),
          msg,
          h(
            'details',
            { class: 'payout-lines', ...(payouts.length <= 5 ? { open: true } : {}) },
            h('summary', null, PR.showLines(payouts.length)),
            dataTable({
              caption: PR.payoutTitle,
              hideCaption: true,
              compact: true,
              columns: [
                {
                  label: PR.payoutWorker,
                  rowHeader: true,
                  cell: (p: Payouts[number]) => `${p.line.workerNo} ${p.line.firstName}`,
                },
                {
                  label: PR.payoutAmount,
                  num: true,
                  cell: (p: Payouts[number]) => money(p.payout.amountKes),
                },
                {
                  label: PR.payoutNumber,
                  cell: (p: Payouts[number]) =>
                    h('span', { class: 'mono nowrap' }, p.payout.phoneMasked),
                },
                {
                  label: PR.payoutStatus,
                  cell: (p: Payouts[number]) => payoutChip(p.payout.status),
                },
                {
                  label: PR.payoutRef,
                  cell: (p: Payouts[number]) =>
                    h('span', { class: 'mono nowrap' }, p.payout.reference),
                },
              ],
              rows: payouts,
            }),
          ),
        ),
    rejected.length
      ? h(
          'div',
          { class: 'stack' },
          h('h3', null, PR.rejectedTitle),
          h('p', { class: 'muted' }, PR.rejectedLead),
          ...rejected.map((p) =>
            h(
              'div',
              { class: 'panel stack rejected' },
              h(
                'p',
                null,
                h('strong', null, `${p.line.workerNo} ${p.line.firstName}`),
                ' ',
                payoutChip('rejected'),
                ' ',
                money(p.payout.amountKes),
              ),
              h(
                'p',
                null,
                p.payout.reason,
                ' ',
                h('span', { class: 'mono nowrap' }, p.payout.phoneMasked),
              ),
              fixForm(p),
            ),
          ),
        )
      : null,
    role === 'accountant' || role === 'manager'
      ? h(
          'div',
          { class: 'stack' },
          h('h3', null, PR.fileTitle),
          h('p', { class: 'muted' }, PR.fileLead),
          button(PR.fileDownload, {
            onclick: async () => {
              try {
                const f = await api.get<{ filename: string; csv: string }>(
                  `/api/runs/${run.id}/payout-file`,
                );
                downloadText(f.filename, f.csv);
                toast(PR.fileDone(f.filename));
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e));
              }
            },
          }),
        )
      : null,
  );
}
