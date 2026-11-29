import type { PayslipView } from '../../../server/domain/payslips.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { askDialog, button, copyText, dataTable, money, notice } from '../lib/components.ts';
import { h, type Child } from '../lib/dom.ts';
import { formatDateTime, hoursText, shortDay, weekText } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import { payoutChip, revealAfterRender, runPendingReveal } from '../lib/pay-ui.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings/index.ts';
import '../styles/pay.css';

const L = S.pay.slip;
const hrs = (minutes: number): string => (minutes === 0 ? '0 h' : hoursText(minutes));

/** A payslip a worker can read on a phone and print on A5: no ID number, no bank detail, nothing hidden. */
export async function payslipPage(id: number): Promise<RenderResult> {
  const role = current()?.user.role;
  const isWorker = role === 'worker';
  const p = await api.get<PayslipView>(`/api/payslips/${id}`);
  const week = weekText(p.periodEnd);
  const title = L.title(p.payslipNo);
  const hasStatutory = p.deductions.some((d) => d.kind === 'statutory');

  const share = async (): Promise<void> => {
    const text = L.summary({
      no: p.payslipNo,
      week,
      worker: `${p.workerNo} ${p.firstName}`,
      site: p.siteName,
      gross: p.grossKes + p.adjustKes,
      ded: p.deductionsKes,
      net: p.netKes,
    });
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title, text });
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
    toast((await copyText(text)) ? L.shareDone : L.shareFailed);
  };

  const ackBox = isWorker
    ? h(
        'section',
        {
          id: 'ack-status',
          class: 'panel stack no-print',
          tabindex: '-1',
          'aria-labelledby': 'ack-h',
        },
        h('h2', { id: 'ack-h' }, L.ackTitle),
        p.state === 'withdrawn'
          ? null
          : p.acknowledgedAt !== null
            ? notice('ok', null, L.acked(formatDateTime(p.acknowledgedAt)))
            : null,
        p.state === 'withdrawn'
          ? null
          : h(
              'div',
              { class: 'cluster' },
              p.acknowledgedAt === null
                ? button(L.ack, {
                    kind: 'primary',
                    onclick: async (e) => {
                      const b = e.currentTarget as HTMLButtonElement;
                      b.disabled = true;
                      try {
                        await api.post(`/api/payslips/${p.id}/acknowledge`, {});
                        revealAfterRender('ack-status', L.ackDone);
                        toast(L.ackDone);
                        refresh();
                      } catch (err) {
                        toast(err instanceof Error ? err.message : String(err));
                        b.disabled = false;
                      }
                    },
                  })
                : null,
              button(L.wrong, {
                onclick: () =>
                  askDialog({
                    title: L.wrongTitle,
                    body: [h('p', null, L.wrongLead)],
                    fields: [
                      {
                        name: 'message',
                        label: L.wrongMessage,
                        hint: L.wrongHint,
                        kind: 'textarea',
                        required: true,
                        maxlength: 400,
                      },
                    ],
                    submitLabel: L.wrongSubmit,
                    onSubmit: async (v, key) => {
                      await api.post('/api/disputes', { payslipId: p.id, message: v.message }, key);
                      toast(L.wrongDone);
                    },
                  }),
              }),
            ),
      )
    : null;

  const row = (label: string, value: Child): HTMLElement =>
    h('div', { class: 'slip-row' }, h('dt', null, label), h('dd', null, value));
  const payoutBlock = p.payout
    ? h(
        'div',
        { class: 'stack-s' },
        h('h3', null, L.payoutTitle),
        h(
          'dl',
          { class: 'slip-kv' },
          row(L.payoutRef, h('span', { class: 'mono nowrap' }, p.payout.reference)),
          row(L.payoutStatus, payoutChip(p.payout.status)),
        ),
        h('p', { class: 'muted' }, L.payoutNote),
      )
    : h(
        'div',
        { class: 'stack-s' },
        h('h3', null, L.payoutTitle),
        h('p', null, L.payoutNone),
        h('p', { class: 'muted' }, L.payoutNote),
      );

  const doc = h(
    'article',
    { class: 'payslip', 'aria-labelledby': 'page-title' },
    h(
      'header',
      { class: 'slip-head' },
      h('p', { class: 'slip-brand' }, 'Kibarua Pay'),
      h('h1', { id: 'page-title', tabindex: '-1' }, title),
      p.state === 'withdrawn' ? notice('bad', null, L.withdrawn) : null,
    ),
    h(
      'dl',
      { class: 'slip-kv' },
      row(L.worker, `${p.workerNo} ${p.firstName}`),
      row(L.role, p.roleName),
      row(L.site, p.siteName),
      row(L.week, h('span', { class: 'nowrap' }, week)),
      row(L.rate, p.rateKes === null ? '' : money(p.rateKes)),
      row(L.slipNo, h('span', { class: 'mono' }, p.payslipNo)),
    ),
    h('h2', null, L.daysTitle),
    p.days.length
      ? dataTable({
          caption: L.daysTitle,
          hideCaption: true,
          cardsBelowRem: 28,
          columns: [
            {
              label: L.colDay,
              rowHeader: true,
              cell: (d: PayslipView['days'][number]) =>
                h('span', { class: 'nowrap' }, shortDay(d.date)),
            },
            {
              label: L.colStatus,
              cell: (d: PayslipView['days'][number]) => S.status[d.status] ?? d.status,
            },
            {
              label: L.colHours,
              num: true,
              cell: (d: PayslipView['days'][number]) =>
                h('span', { class: 'nowrap' }, hrs(d.minutes)),
            },
            {
              label: L.colPay,
              num: true,
              cell: (d: PayslipView['days'][number]) => money(d.payKes),
            },
          ],
          rows: p.days,
        })
      : h('p', { class: 'muted' }, L.noDays),
    h(
      'p',
      { class: 'muted' },
      `${L.regular}: ${hrs(p.regularMinutes)}. ${L.overtime}: ${hrs(p.overtimeMinutes)}.`,
    ),
    h('h2', null, L.earningsTitle),
    h(
      'dl',
      { class: 'slip-kv money-list' },
      ...p.earnings.map((e) =>
        row(
          e.kind === 'adjustment_plus'
            ? `${L.kindLabels[e.kind]}: ${e.label}`
            : (L.kindLabels[e.kind] ?? e.label),
          money(e.amountKes),
        ),
      ),
      row(L.grossWithAdj, h('strong', null, money(p.grossKes + p.adjustKes))),
    ),
    h('h2', null, L.deductionsTitle),
    p.deductions.length
      ? h(
          'dl',
          { class: 'slip-kv money-list' },
          ...p.deductions.map((d) =>
            row(`${L.kindLabels[d.kind] ?? d.kind}: ${d.label}`, money(d.amountKes)),
          ),
          row(L.totalDeductions, h('strong', null, money(p.deductionsKes))),
        )
      : h('p', null, L.noDeductions),
    hasStatutory ? h('p', { class: 'muted' }, L.statutoryNote) : null,
    h(
      'p',
      { class: 'slip-net' },
      h('span', null, L.net),
      h('strong', { class: 'nowrap' }, money(p.netKes)),
    ),
    p.carriedKes > 0 ? h('p', { class: 'muted' }, L.carried(p.carriedKes)) : null,
    payoutBlock,
    h('p', { class: 'print-only muted' }, L.printNote),
  );

  runPendingReveal();
  return pageOf(
    title,
    h('p', { class: 'no-print' }, h('a', { href: isWorker ? '#/' : '#/runs' }, `← ${L.back}`)),
    doc,
    h(
      'div',
      { class: 'cluster no-print' },
      button(L.print, { onclick: () => window.print() }),
      button(L.share, { onclick: () => void share() }),
    ),
    ackBox,
  );
}
