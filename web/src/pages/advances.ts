import type { AdvanceRow } from '../../../server/domain/charges.ts';
import type { RosterView } from '../../../server/domain/muster.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { buildForm, dataTable, empty, money, status as statusChip } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDateTime, kesOf } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings/index.ts';

const M = S.muster;

/** A foreman asks for an advance for one of their workers; the manager decides. */
export async function advancesPage(): Promise<RenderResult> {
  const me = current();
  const siteId = me?.user.siteId ?? 0;
  const [roster, advances] = await Promise.all([
    api.get<RosterView>(`/api/muster?siteId=${siteId}&date=${me?.today}`),
    api.get<AdvanceRow[]>('/api/advances'),
  ]);
  const form = buildForm({
    name: 'Ask for an advance',
    fields: [
      {
        name: 'workerId',
        label: M.advWorker,
        kind: 'select',
        required: true,
        options: [
          { value: '', label: M.advChoose },
          ...roster.workers.map((w) => ({
            value: String(w.workerId),
            label: `${w.workerNo} ${w.firstName}`,
          })),
        ],
        validate: (v) => (v === '' ? S.errors.required : null),
      },
      {
        name: 'amountKes',
        label: M.advAmount,
        kind: 'kes',
        required: true,
        min: 1,
        max: me?.advanceLimitKes ?? 100000,
        enterkeyhint: 'next',
      },
      {
        name: 'reason',
        label: M.advReason,
        hint: M.advReasonHint,
        required: true,
        maxlength: 200,
        enterkeyhint: 'done',
      },
    ],
    submitLabel: M.advSubmit,
    onSubmit: async (v, key) => {
      await api.post(
        '/api/advances',
        { workerId: Number(v.workerId), amountKes: kesOf(v.amountKes), reason: v.reason },
        key,
      );
      toast(M.advSent);
      refresh();
    },
  });
  return pageOf(
    M.advancesTitle,
    h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        null,
        h('h1', { id: 'page-title', tabindex: '-1' }, M.advancesTitle),
        h('p', null, M.advancesLead(me?.advanceLimitKes ?? 0)),
      ),
    ),
    h(
      'section',
      { class: 'panel stack', 'aria-labelledby': 'adv-new' },
      h('h2', { id: 'adv-new' }, M.advSubmit),
      form.el,
    ),
    h('h2', null, M.advList),
    advances.length === 0
      ? empty(M.advNone)
      : dataTable<AdvanceRow>({
          caption: M.advList,
          hideCaption: true,
          cardsBelowRem: 34,
          columns: [
            { label: 'Worker', rowHeader: true, cell: (a) => `${a.workerNo} ${a.firstName}` },
            { label: 'Amount', num: true, cell: (a) => money(a.amountKes) },
            {
              label: 'Status',
              cell: (a) =>
                statusChip(
                  a.state === 'approved' ? 'ok' : a.state === 'rejected' ? 'bad' : 'info',
                  M.advState[a.state] as string,
                ),
            },
            { label: 'Asked', cell: (a) => formatDateTime(a.requestedAt) },
            {
              label: 'Note',
              cell: (a) =>
                a.state === 'approved' && a.outstandingKes
                  ? M.advOutstanding(a.outstandingKes)
                  : a.decisionNote || a.reason,
            },
          ],
          rows: advances,
        }),
  );
}
