import type { DeductionRow } from '../../../server/domain/charges.ts';
import type { SetupView } from '../../../server/domain/reports.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { buildForm, dataTable, empty, money, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDateTime, kesOf } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings/index.ts';
import '../styles/pay.css';

const D = S.pay.deductions;

/** Deductions: explicit lines with a reason the worker can read. Proposed here, decided by a manager, taken by a pay run. */
export async function deductionsPage(): Promise<RenderResult> {
  const role = current()?.user.role;
  const canPropose = role === 'accountant' || role === 'manager';
  const [rows, setup] = await Promise.all([
    api.get<DeductionRow[]>('/api/deductions'),
    canPropose ? api.get<SetupView>('/api/setup') : Promise.resolve(null),
  ]);
  const form = setup
    ? buildForm({
        name: D.newTitle,
        fields: [
          {
            name: 'workerId',
            label: D.worker,
            kind: 'select',
            required: true,
            options: [
              { value: '', label: D.choose },
              ...setup.workers
                .filter((w) => w.active)
                .map((w) => ({
                  value: String(w.id),
                  label: `${w.workerNo} ${w.firstName}, ${w.siteName}`,
                })),
            ],
            validate: (v) => (v === '' ? S.errors.required : null),
          },
          {
            name: 'kind',
            label: D.kind,
            kind: 'select',
            required: true,
            value: 'tool_loss',
            options: Object.entries(D.kinds).map(([value, label]) => ({ value, label })),
          },
          {
            name: 'amountKes',
            label: D.amount,
            kind: 'kes',
            required: true,
            min: 1,
            max: 100000,
            enterkeyhint: 'next',
          },
          {
            name: 'reason',
            label: D.reason,
            hint: D.reasonHint,
            kind: 'textarea',
            required: true,
            maxlength: 200,
          },
        ],
        submitLabel: D.submit,
        onSubmit: async (v, key) => {
          await api.post(
            '/api/deductions',
            {
              workerId: Number(v.workerId),
              kind: v.kind,
              amountKes: kesOf(v.amountKes),
              reason: v.reason,
            },
            key,
          );
          toast(D.sent);
          refresh();
        },
      })
    : null;
  return pageOf(
    D.title,
    h(
      'div',
      { class: 'page-head' },
      h('div', null, h('h1', { id: 'page-title', tabindex: '-1' }, D.title), h('p', null, D.lead)),
    ),
    form
      ? h(
          'section',
          { class: 'panel stack', 'aria-labelledby': 'ded-new' },
          h('h2', { id: 'ded-new' }, D.newTitle),
          form.el,
        )
      : h('p', { class: 'muted' }, D.readOnly),
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'ded-list' },
      h('h2', { id: 'ded-list' }, D.listTitle),
      dataTable<DeductionRow>({
        caption: D.listTitle,
        hideCaption: true,
        cardsBelowRem: 48,
        empty: empty(D.none),
        columns: [
          { label: D.colWorker, rowHeader: true, cell: (d) => `${d.workerNo} ${d.firstName}` },
          { label: D.colKind, cell: (d) => D.kinds[d.kind] ?? d.kind },
          { label: D.colAmount, num: true, cell: (d) => money(d.amountKes) },
          { label: D.colReason, cell: (d) => d.reason },
          {
            label: D.colState,
            cell: (d) =>
              h(
                'span',
                null,
                status(
                  d.state === 'approved' ? 'ok' : d.state === 'rejected' ? 'bad' : 'info',
                  D.states[d.state] ?? d.state,
                ),
                d.state === 'approved'
                  ? h('small', { class: 'muted block' }, d.pending ? D.pending : D.taken)
                  : null,
              ),
          },
          {
            label: D.colBy,
            cell: (d) =>
              h(
                'span',
                null,
                d.proposedBy,
                h('small', { class: 'muted block' }, formatDateTime(d.proposedAt)),
              ),
          },
        ],
        rows,
      }),
    ),
  );
}
