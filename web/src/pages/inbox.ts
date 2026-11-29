import '../styles/manage.css';
import type { CorrectionRow } from '../../../server/domain/attendance.ts';
import type { AdvanceRow, DeductionRow } from '../../../server/domain/charges.ts';
import type { InboxRoll } from '../../../server/domain/muster.ts';
import type { DisputeRow } from '../../../server/domain/payslips.ts';
import { api } from '../lib/api.ts';
import { button, empty, money, pageHead, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDateTime, hoursText, shortDay } from '../lib/format.ts';
import { confirmDecision, markText, noteDecision, section } from '../lib/manage-ui.ts';
import { pageOf } from '../lib/page.ts';
import type { RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings/index.ts';

const M = S.manage.inbox;

/** The manager's queue: everything waiting for a decision, with the reason when a decision is not theirs to make. */
export async function inboxPage(): Promise<RenderResult> {
  const limit = current()?.advanceLimitKes ?? 0;
  const [rolls, advances, corrections, deductions, disputes] = await Promise.all([
    api.get<InboxRoll[]>('/api/muster/inbox'),
    api.get<AdvanceRow[]>('/api/advances'),
    api.get<CorrectionRow[]>('/api/corrections?state=requested'),
    api.get<DeductionRow[]>('/api/deductions?open=1'),
    api.get<DisputeRow[]>('/api/disputes'),
  ]);
  const pendingAdvances = advances.filter((a) => a.state === 'requested');
  const outstandingBy = new Map<string, number>();
  for (const a of advances)
    if (a.state === 'approved')
      outstandingBy.set(a.workerNo, (outstandingBy.get(a.workerNo) ?? 0) + a.outstandingKes);
  const openDisputes = disputes.filter((d) => d.state === 'open');
  const total =
    rolls.length +
    pendingAdvances.length +
    corrections.length +
    deductions.length +
    openDisputes.length;

  const list = (items: HTMLElement[], none: string) =>
    items.length ? h('ul', { class: 'qlist' }, ...items) : h('p', { class: 'muted' }, none);

  const rollItem = (r: InboxRoll) => {
    const day = shortDay(r.date);
    return h(
      'li',
      { class: 'qitem' },
      h(
        'div',
        { class: 'qitem-head' },
        h('h3', null, `${r.siteName}, ${day}`),
        r.version > 1 ? status('info', M.rolls.resent(r.version)) : null,
      ),
      h('p', { class: 'muted' }, M.rolls.by(r.submittedBy, formatDateTime(r.submittedAt))),
      h(
        'p',
        null,
        M.rolls.counts(r.present, r.half, r.late, r.absent),
        r.overtimeMinutes ? ` ${M.rolls.overtime(hoursText(r.overtimeMinutes))}` : '',
      ),
      h(
        'div',
        { class: 'qitem-actions' },
        h(
          'a',
          {
            class: 'btn',
            href: `#/muster?site=${r.siteId}&date=${r.date}`,
            'aria-label': `${M.rolls.open}: ${r.siteName}, ${day}`,
          },
          M.rolls.open,
        ),
        r.mine
          ? h('p', { class: 'qitem-why' }, M.rolls.mine)
          : [
              button(M.rolls.confirm, {
                kind: 'primary',
                ariaLabel: `${M.rolls.confirm}: ${r.siteName}, ${day}`,
                onclick: () =>
                  confirmDecision({
                    title: M.rolls.confirmTitle(r.siteName, day),
                    body: [h('p', null, M.rolls.confirmBody)],
                    label: M.rolls.confirm,
                    path: `/api/muster/${r.id}/decide`,
                    payload: { decision: 'confirmed' },
                    done: M.rolls.confirmed,
                  }),
              }),
              button(M.rolls.flag, {
                ariaLabel: `${M.rolls.flag}: ${r.siteName}, ${day}`,
                onclick: () =>
                  noteDecision({
                    title: M.rolls.flagTitle(r.siteName, day),
                    body: [h('p', null, M.rolls.flagBody)],
                    noteLabel: M.rolls.flagNote,
                    noteHint: M.rolls.flagHint,
                    noteRequired: true,
                    label: M.rolls.flagSubmit,
                    path: `/api/muster/${r.id}/decide`,
                    payload: (v) => ({ decision: 'flagged', note: v.note }),
                    done: M.rolls.flagged,
                  }),
              }),
            ],
      ),
    );
  };

  const advanceItem = (a: AdvanceRow) => {
    const who = `${a.workerNo} ${a.firstName}`;
    return h(
      'li',
      { class: 'qitem' },
      h(
        'div',
        { class: 'qitem-head' },
        h('h3', null, M.advances.line(a.workerNo, a.firstName, a.siteName)),
        h('strong', null, money(a.amountKes)),
      ),
      h('p', null, a.reason),
      h('p', { class: 'muted' }, M.advances.by(a.requestedBy, formatDateTime(a.requestedAt))),
      h('p', { class: 'qitem-why' }, M.advances.limit(limit, outstandingBy.get(a.workerNo) ?? 0)),
      a.mine
        ? h('p', { class: 'qitem-why' }, M.advances.mine)
        : h(
            'div',
            { class: 'qitem-actions' },
            button(M.advances.approve, {
              kind: 'primary',
              ariaLabel: `${M.advances.approve}: ${who}`,
              onclick: () =>
                confirmDecision({
                  title: M.advances.approveTitle(a.amountKes, who),
                  body: [h('p', null, M.advances.approveBody)],
                  label: M.advances.approve,
                  path: `/api/advances/${a.id}/decide`,
                  payload: { decision: 'approved' },
                  done: M.advances.approved,
                }),
            }),
            button(M.advances.refuse, {
              ariaLabel: `${M.advances.refuse}: ${who}`,
              onclick: () =>
                noteDecision({
                  title: M.advances.refuseTitle(who),
                  noteLabel: M.advances.refuseNote,
                  noteHint: M.advances.refuseHint,
                  noteRequired: true,
                  label: M.advances.refuseSubmit,
                  path: `/api/advances/${a.id}/decide`,
                  payload: (v) => ({ decision: 'rejected', note: v.note }),
                  done: M.advances.refused,
                }),
            }),
          ),
    );
  };

  const correctionItem = (c: CorrectionRow) => {
    const who = `${c.workerNo} ${c.firstName}`;
    return h(
      'li',
      { class: 'qitem' },
      h('h3', null, M.corrections.line(c.workerNo, c.firstName, c.siteName, shortDay(c.date))),
      h(
        'p',
        null,
        M.corrections.change(
          markText(c.from.status, c.from.minutes),
          markText(c.to.status, c.to.minutes),
        ),
      ),
      h('p', null, M.corrections.reason(c.reason)),
      h('p', { class: 'muted' }, M.corrections.by(c.requestedBy, formatDateTime(c.requestedAt))),
      c.mine
        ? h('p', { class: 'qitem-why' }, M.corrections.mine)
        : h(
            'div',
            { class: 'qitem-actions' },
            button(M.corrections.confirm, {
              kind: 'primary',
              ariaLabel: `${M.corrections.confirm}: ${who}, ${shortDay(c.date)}`,
              onclick: () =>
                confirmDecision({
                  title: M.corrections.confirmTitle,
                  body: [h('p', null, M.corrections.confirmBody)],
                  label: M.corrections.confirm,
                  path: `/api/corrections/${c.id}/decide`,
                  payload: { decision: 'confirmed' },
                  done: M.corrections.confirmed,
                }),
            }),
            button(M.corrections.reject, {
              ariaLabel: `${M.corrections.reject}: ${who}, ${shortDay(c.date)}`,
              onclick: () =>
                noteDecision({
                  title: M.corrections.rejectTitle,
                  noteLabel: M.corrections.rejectNote,
                  noteRequired: true,
                  label: M.corrections.rejectSubmit,
                  path: `/api/corrections/${c.id}/decide`,
                  payload: (v) => ({ decision: 'rejected', note: v.note }),
                  done: M.corrections.rejected,
                }),
            }),
          ),
    );
  };

  const deductionItem = (d: DeductionRow) => {
    const who = `${d.workerNo} ${d.firstName}`;
    return h(
      'li',
      { class: 'qitem' },
      h(
        'div',
        { class: 'qitem-head' },
        h('h3', null, M.deductions.line(d.workerNo, d.firstName, d.siteName)),
        h('strong', null, money(d.amountKes)),
      ),
      h('p', null, status('info', M.deductions.kind[d.kind] ?? d.kind), ' ', d.reason),
      h('p', { class: 'muted' }, M.deductions.by(d.proposedBy, formatDateTime(d.proposedAt))),
      d.mine
        ? h('p', { class: 'qitem-why' }, M.deductions.mine)
        : h(
            'div',
            { class: 'qitem-actions' },
            button(M.deductions.approve, {
              kind: 'primary',
              ariaLabel: `${M.deductions.approve}: ${who}`,
              onclick: () =>
                confirmDecision({
                  title: M.deductions.approveTitle(d.amountKes, who),
                  body: [h('p', null, M.deductions.approveBody)],
                  label: M.deductions.approve,
                  path: `/api/deductions/${d.id}/decide`,
                  payload: { decision: 'approved' },
                  done: M.deductions.approved,
                }),
            }),
            button(M.deductions.reject, {
              ariaLabel: `${M.deductions.reject}: ${who}`,
              onclick: () =>
                noteDecision({
                  title: M.deductions.rejectTitle(who),
                  noteLabel: M.deductions.rejectNote,
                  noteRequired: true,
                  label: M.deductions.rejectSubmit,
                  path: `/api/deductions/${d.id}/decide`,
                  payload: (v) => ({ decision: 'rejected', note: v.note }),
                  done: M.deductions.rejected,
                }),
            }),
          ),
    );
  };

  const disputeItem = (d: DisputeRow) => {
    const who = `${d.workerNo} ${d.firstName}`;
    return h(
      'li',
      { class: 'qitem' },
      h('h3', null, M.disputes.line(d.workerNo, d.firstName)),
      h('p', null, `“${d.message}”`),
      h(
        'p',
        { class: 'muted' },
        `${M.disputes.about(d.payslipNo, d.date ? shortDay(d.date) : null)} ${M.disputes.raised(formatDateTime(d.createdAt))}`,
      ),
      h(
        'div',
        { class: 'qitem-actions' },
        button(M.disputes.uphold, {
          kind: 'primary',
          ariaLabel: `${M.disputes.uphold}: ${who}`,
          onclick: () =>
            noteDecision({
              title: M.disputes.upholdTitle(who),
              body: [h('p', null, M.disputes.upholdBody)],
              extra: [
                {
                  name: 'amountKes',
                  label: M.disputes.amount,
                  hint: M.disputes.amountHint,
                  kind: 'kes',
                  required: true,
                  min: 1,
                },
              ],
              noteLabel: M.disputes.note,
              noteHint: M.disputes.noteHint,
              noteRequired: true,
              label: M.disputes.upholdSubmit,
              path: `/api/disputes/${d.id}/resolve`,
              payload: (v) => ({
                outcome: 'upheld',
                note: v.note,
                amountKes: Number((v.amountKes ?? '').replace(/\D/g, '')),
              }),
              done: M.disputes.upheld,
            }),
        }),
        button(M.disputes.decline, {
          ariaLabel: `${M.disputes.decline}: ${who}`,
          onclick: () =>
            noteDecision({
              title: M.disputes.declineTitle(who),
              noteLabel: M.disputes.note,
              noteHint: M.disputes.noteHint,
              noteRequired: true,
              label: M.disputes.declineSubmit,
              path: `/api/disputes/${d.id}/resolve`,
              payload: (v) => ({ outcome: 'declined', note: v.note }),
              done: M.disputes.declined,
            }),
        }),
      ),
    );
  };

  return pageOf(
    M.title,
    pageHead(M.title, M.lead),
    ...(total === 0
      ? [empty(M.nothing, M.nothingHint)]
      : [
          section('in-rolls', M.rolls.title, rolls.length, list(rolls.map(rollItem), M.rolls.none)),
          section(
            'in-adv',
            M.advances.title,
            pendingAdvances.length,
            list(pendingAdvances.map(advanceItem), M.advances.none),
          ),
          section(
            'in-cor',
            M.corrections.title,
            corrections.length,
            list(corrections.map(correctionItem), M.corrections.none),
          ),
          section(
            'in-ded',
            M.deductions.title,
            deductions.length,
            list(deductions.map(deductionItem), M.deductions.none),
          ),
          section(
            'in-dis',
            M.disputes.title,
            openDisputes.length,
            list(openDisputes.map(disputeItem), M.disputes.none),
          ),
        ]),
  );
}
