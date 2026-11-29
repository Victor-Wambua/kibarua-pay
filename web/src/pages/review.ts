import '../styles/manage.css';
import type { DuplicatePair, GhostRow, WorkerBrief } from '../../../server/domain/review.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  askDialog,
  button,
  confirmDialog,
  dataTable,
  empty,
  kv,
  pageHead,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { shortDay } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { allowed, role } from '../lib/session.ts';
import { S } from '../strings/index.ts';

const M = S.manage.review;

const brief = (w: WorkerBrief) =>
  kv([
    [M.worker, `${w.workerNo} ${w.firstName}`],
    ['Role', w.roleName],
    ['Site', w.siteName],
    ['Phone', w.phoneMasked],
    ['Recent', M.days28(w.daysLast28)],
  ]);

/** Two checks that only suggest: possible duplicate workers, and workers who are paid without recent attendance. */
export async function reviewPage(): Promise<RenderResult> {
  const [pairs, ghosts] = await Promise.all([
    api.get<DuplicatePair[]>('/api/review/duplicates'),
    api.get<GhostRow[]>('/api/review/ghosts'),
  ]);
  const canDecide = allowed('review.decide') && role() === 'manager';

  const pairItem = (p: DuplicatePair) => {
    const names = `${p.a.workerNo} ${p.a.firstName} and ${p.b.workerNo} ${p.b.firstName}`;
    return h(
      'li',
      { class: 'qitem' },
      h('h3', null, names),
      h('p', { class: 'qitem-why' }, p.reasons.map((r) => M.reasons[r] ?? r).join('. ')),
      h('div', { class: 'pair' }, h('div', null, brief(p.a)), h('div', null, brief(p.b))),
      canDecide
        ? h(
            'div',
            { class: 'qitem-actions' },
            button(M.different, {
              ariaLabel: `${M.different}: ${names}`,
              onclick: () =>
                confirmDialog(
                  M.differentTitle,
                  [h('p', null, M.differentBody)],
                  M.different,
                  async () => {
                    await api.post('/api/review/duplicates', {
                      workerA: p.a.id,
                      workerB: p.b.id,
                      decision: 'different_people',
                      note: '',
                    });
                    toast(M.different_done);
                    refresh();
                  },
                ),
            }),
            button(M.same, {
              ariaLabel: `${M.same}: ${names}`,
              onclick: () =>
                askDialog({
                  title: M.sameTitle,
                  body: [h('p', null, M.sameBody)],
                  fields: [
                    {
                      name: 'retire',
                      label: M.retire,
                      kind: 'select',
                      required: true,
                      options: [
                        { value: '', label: M.retireChoose },
                        { value: String(p.a.id), label: `${p.a.workerNo} ${p.a.firstName}` },
                        { value: String(p.b.id), label: `${p.b.workerNo} ${p.b.firstName}` },
                      ],
                      validate: (v) => (v === '' ? S.errors.required : null),
                    },
                    {
                      name: 'note',
                      label: M.note,
                      hint: M.noteHint,
                      kind: 'textarea',
                      maxlength: 300,
                    },
                  ],
                  submitLabel: M.sameSubmit,
                  onSubmit: async (v, key) => {
                    await api.post(
                      '/api/review/duplicates',
                      {
                        workerA: p.a.id,
                        workerB: p.b.id,
                        decision: 'same_person',
                        retireWorkerId: Number(v.retire),
                        note: v.note ?? '',
                      },
                      key,
                    );
                    toast(M.same_done);
                    refresh();
                  },
                }),
            }),
          )
        : h('p', { class: 'qitem-why' }, M.dupReadOnly),
    );
  };

  return pageOf(
    M.title,
    pageHead(M.title, M.lead),
    h(
      'section',
      { class: 'qsection', 'aria-labelledby': 'rv-dup' },
      h('h2', { id: 'rv-dup' }, M.dupTitle, h('span', { class: 'qcount' }, `(${pairs.length})`)),
      h('p', { class: 'muted' }, M.dupLead),
      pairs.length ? h('ul', { class: 'qlist' }, ...pairs.map(pairItem)) : empty(M.dupNone),
    ),
    h(
      'section',
      { class: 'qsection', 'aria-labelledby': 'rv-ghost' },
      h(
        'h2',
        { id: 'rv-ghost' },
        M.ghostTitle,
        h('span', { class: 'qcount' }, `(${ghosts.length})`),
      ),
      h('p', { class: 'muted' }, M.ghostLead),
      dataTable<GhostRow>({
        caption: M.ghostTitle,
        hideCaption: true,
        cardsBelowRem: 40,
        empty: empty(M.ghostNone),
        columns: [
          { label: M.ghostWorker, rowHeader: true, cell: (g) => `${g.workerNo} ${g.firstName}` },
          { label: M.ghostSite, cell: (g) => g.siteName },
          {
            label: M.ghostLast,
            cell: (g) => (g.lastConfirmedDay ? shortDay(g.lastConfirmedDay) : M.ghostNever),
          },
          { label: M.ghostWhy, cell: (g) => g.reason },
        ],
        rows: ghosts,
      }),
    ),
  );
}
