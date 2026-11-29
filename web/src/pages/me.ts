import type { DisputeRow, HomeView } from '../../../server/domain/payslips.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { askDialog, button, dataTable, empty, money, notice, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDate, hoursText, shortDay, weekText } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings/index.ts';
import '../styles/pay.css';

const M = S.pay.me;

/** What a worker sees: their own days, advances, payslips and what they told the manager. Nothing about anyone else. */
export async function mePage(): Promise<RenderResult> {
  const home = await api.get<HomeView>('/api/me/home');
  const w = home.worker;
  const today = current()?.today ?? home.today;
  const disputeState = (d: DisputeRow) =>
    d.state === 'open'
      ? status('info', M.disputeOpen)
      : d.state === 'upheld'
        ? status('ok', M.disputeUpheld)
        : status('bad', M.disputeDeclined);

  const week = h(
    'section',
    { class: 'stack', 'aria-labelledby': 'wk-h' },
    h('h2', { id: 'wk-h' }, M.weekTitle),
    h(
      'p',
      { class: 'muted' },
      M.weekLead(`${shortDay(home.week.start)} to ${shortDay(home.week.end)}`),
    ),
    dataTable<HomeView['week']['days'][number]>({
      caption: M.weekTitle,
      hideCaption: true,
      compact: true,
      empty: empty(M.noDays),
      columns: [
        {
          label: M.colDay,
          rowHeader: true,
          cell: (d) => h('span', { class: 'nowrap' }, shortDay(d.date)),
        },
        {
          label: M.colStatus,
          cell: (d) =>
            h(
              'span',
              null,
              S.status[d.status] ?? d.status,
              d.confirmed ? null : h('small', { class: 'muted block' }, M.waitingConfirm),
            ),
        },
        {
          label: M.colHours,
          num: true,
          cell: (d) => h('span', { class: 'nowrap' }, hoursText(d.minutes)),
        },
        { label: M.colPay, num: true, cell: (d) => (d.payKes === null ? '' : money(d.payKes)) },
      ],
      rows: home.week.days,
    }),
    h(
      'p',
      { class: 'estimate' },
      h('span', null, M.estimate),
      ' ',
      h('strong', { class: 'nowrap' }, money(home.week.estimatedGrossKes)),
    ),
    notice('info', null, M.estimateNote),
    home.week.waitingDays
      ? h('p', { class: 'muted' }, M.waitingCount(home.week.waitingDays))
      : null,
    button(M.missing, {
      onclick: () =>
        askDialog({
          title: M.missingTitle,
          body: [h('p', null, M.missingLead)],
          fields: [
            { name: 'date', label: M.missingDate, kind: 'date', required: true, value: today },
            {
              name: 'message',
              label: M.missingMessage,
              hint: M.missingHint,
              kind: 'textarea',
              required: true,
              maxlength: 400,
            },
          ],
          submitLabel: M.missingSubmit,
          onSubmit: async (v, key) => {
            await api.post('/api/disputes', { date: v.date, message: v.message }, key);
            toast(M.missingDone);
            refresh();
          },
        }),
    }),
  );

  const advances = h(
    'section',
    { class: 'stack', 'aria-labelledby': 'adv-h' },
    h('h2', { id: 'adv-h' }, M.advancesTitle),
    home.advances.length === 0
      ? h('p', null, M.advancesNone)
      : h(
          'div',
          { class: 'stack-s' },
          h('p', null, M.advanceOutstanding(home.advanceOutstandingKes)),
          h(
            'ul',
            null,
            ...home.advances.map((a) =>
              h('li', null, M.advanceLine(a.amountKes, a.outstandingKes, a.reason)),
            ),
          ),
        ),
  );

  const slips = h(
    'section',
    { class: 'stack', 'aria-labelledby': 'sl-h' },
    h('h2', { id: 'sl-h' }, M.slipsTitle),
    dataTable<HomeView['payslips'][number]>({
      caption: M.slipsTitle,
      hideCaption: true,
      cardsBelowRem: 36,
      empty: empty(M.slipsNone),
      columns: [
        {
          label: M.colWeek,
          rowHeader: true,
          cell: (s) => h('span', { class: 'nowrap' }, weekText(s.periodEnd)),
        },
        { label: M.colSite, cell: (s) => s.siteName },
        { label: M.colNet, num: true, cell: (s) => money(s.netKes) },
        {
          label: M.colState,
          cell: (s) =>
            s.state === 'withdrawn'
              ? status('bad', M.withdrawn)
              : s.acknowledgedAt
                ? status('ok', M.acked)
                : status('warn', M.notAcked),
        },
        {
          label: M.colOpen,
          cell: (s) =>
            h(
              'a',
              {
                class: 'btn btn--small',
                href: `#/payslip/${s.id}`,
                'aria-label': M.openFor(weekText(s.periodEnd)),
              },
              M.open,
            ),
        },
      ],
      rows: home.payslips,
    }),
  );

  const disputes = h(
    'section',
    { class: 'stack', 'aria-labelledby': 'dp-h' },
    h('h2', { id: 'dp-h' }, M.disputesTitle),
    home.disputes.length === 0
      ? h('p', null, M.disputesNone)
      : h(
          'ul',
          { class: 'plain stack-s' },
          ...home.disputes.map((d) =>
            h(
              'li',
              { class: 'panel stack-s' },
              h(
                'p',
                null,
                disputeState(d),
                ' ',
                h(
                  'small',
                  { class: 'muted' },
                  M.disputeOn(d.payslipNo, d.date ? formatDate(d.date) : null),
                ),
              ),
              h('p', null, d.message),
              d.resolutionNote
                ? h(
                    'p',
                    null,
                    h('strong', null, d.resolvedBy ? `${d.resolvedBy}: ` : ''),
                    d.resolutionNote,
                  )
                : null,
              d.adjustmentKes ? h('p', null, M.disputeAdjust(d.adjustmentKes)) : null,
            ),
          ),
        ),
  );

  return pageOf(
    M.title,
    h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        null,
        h('h1', { id: 'page-title', tabindex: '-1' }, M.title),
        h('p', null, M.lead(w.workerNo, w.firstName, w.roleName, w.siteName)),
        h('p', null, M.rate(w.rateKes)),
        h('p', { class: 'muted' }, M.phoneHeld(w.phoneMasked)),
      ),
    ),
    week,
    advances,
    slips,
    disputes,
  );
}
