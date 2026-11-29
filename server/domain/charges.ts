import { all, get, insert, run, scalar, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { A } from '../../shared/accounts.ts';
import { nairobiDate } from '../../shared/time.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { post } from './journal.ts';
import { assertSite, requireUserId } from './scope.ts';
import { loadSettings } from './settings.ts';

interface WorkerRef {
  id: number;
  worker_no: string;
  first_name: string;
  site_id: number;
  active: number;
}

function workerFor(ctx: Ctx, workerId: number): WorkerRef {
  const w = get<WorkerRef>(
    ctx.db,
    'SELECT id, worker_no, first_name, site_id, active FROM workers WHERE id = ?',
    workerId,
  );
  if (!w) throw notFound('We could not find that worker.');
  assertSite(ctx, w.site_id);
  if (w.active !== 1)
    throw unprocessable(`${w.worker_no} ${w.first_name} is not active.`, 'workerId');
  return w;
}

/** What a worker still owes from approved advances: each advance less what live pay runs have recovered. */
export function openAdvances(
  db: Db,
  workerId: number,
): { id: number; amountKes: number; outstandingKes: number; decidedAt: number; reason: string }[] {
  return all<{
    id: number;
    amount_kes: number;
    recovered: number;
    decided_at: number;
    reason: string;
  }>(
    db,
    `SELECT a.id, a.amount_kes, a.decided_at, a.reason,
            COALESCE((SELECT SUM(x.amount_kes) FROM advance_recoveries x JOIN pay_runs r ON r.id = x.run_id
                       WHERE x.advance_id = a.id AND r.state IN ('prepared','approved')), 0) AS recovered
       FROM advances a WHERE a.worker_id = ? AND a.state = 'approved' ORDER BY a.id`,
    workerId,
  )
    .map((a) => ({
      id: a.id,
      amountKes: a.amount_kes,
      outstandingKes: a.amount_kes - a.recovered,
      decidedAt: a.decided_at,
      reason: a.reason,
    }))
    .filter((a) => a.outstandingKes > 0);
}

export const outstandingFor = (db: Db, workerId: number): number =>
  openAdvances(db, workerId).reduce((s, a) => s + a.outstandingKes, 0);

export function requestAdvance(
  ctx: Ctx,
  input: { workerId: number; amountKes: number; reason: string; idemKey: string },
): number {
  requirePerm(ctx, 'advance.request');
  const userId = requireUserId(ctx);
  const prior = get<{ id: number }>(
    ctx.db,
    'SELECT id FROM advances WHERE idem_key = ?',
    input.idemKey,
  );
  if (prior) return prior.id;
  const w = workerFor(ctx, input.workerId);
  if (input.reason.trim().length < 3)
    throw unprocessable('Give a reason for the advance.', 'reason');
  const limit = loadSettings(ctx.db).advanceLimitKes;
  const outstanding = outstandingFor(ctx.db, w.id);
  if (outstanding + input.amountKes > limit)
    throw unprocessable(
      `That would take ${w.worker_no} ${w.first_name} over the advance limit of KES ${limit.toLocaleString('en-KE')}. KES ${outstanding.toLocaleString('en-KE')} is still outstanding.`,
      'amountKes',
      'over_limit',
    );
  const id = insert(
    ctx.db,
    `INSERT INTO advances (worker_id, site_id, amount_kes, reason, requested_by, requested_at, state, idem_key) VALUES (?,?,?,?,?,?,'requested',?)`,
    w.id,
    w.site_id,
    input.amountKes,
    input.reason.trim(),
    userId,
    ctx.now(),
    input.idemKey,
  );
  audit(ctx, 'advance.request', 'advance', id, { workerId: w.id, amountKes: input.amountKes });
  return id;
}

/**
 * Approve or reject an advance. Approval re-checks the limit against what is outstanding now, and posts the advance
 * to the journal. The requester cannot decide their own request.
 */
export function decideAdvance(
  ctx: Ctx,
  advanceId: number,
  decision: 'approved' | 'rejected',
  note: string,
): void {
  requirePerm(ctx, 'advance.decide');
  const userId = requireUserId(ctx);
  tx(ctx.db, () => {
    const a = get<{
      id: number;
      worker_id: number;
      site_id: number;
      amount_kes: number;
      state: string;
      requested_by: number;
    }>(
      ctx.db,
      'SELECT id, worker_id, site_id, amount_kes, state, requested_by FROM advances WHERE id = ?',
      advanceId,
    );
    if (!a) throw notFound('We could not find that advance.');
    if (a.state !== 'requested')
      throw conflict('That advance was already decided.', 'already_decided');
    if (a.requested_by === userId)
      throw forbidden('You asked for this advance, so someone else has to decide it.');
    if (decision === 'rejected' && note.trim().length < 3)
      throw unprocessable('Say why it was refused.', 'note');
    if (decision === 'approved') {
      const limit = loadSettings(ctx.db).advanceLimitKes;
      const outstanding = outstandingFor(ctx.db, a.worker_id);
      if (outstanding + a.amount_kes > limit)
        throw unprocessable(
          `That is over the advance limit of KES ${limit.toLocaleString('en-KE')}; KES ${outstanding.toLocaleString('en-KE')} is outstanding.`,
          'amountKes',
          'over_limit',
        );
    }
    run(
      ctx.db,
      `UPDATE advances SET state = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND state = 'requested'`,
      decision,
      userId,
      ctx.now(),
      note.trim().slice(0, 300),
      advanceId,
    );
    if (decision === 'approved')
      post(ctx, {
        kind: 'advance',
        refType: 'advance',
        refId: advanceId,
        bizDate: nairobiDate(ctx.now()),
        memo: 'Advance approved (hand-over simulated)',
        lines: [
          {
            account: A.advances,
            side: 'D',
            amount: a.amount_kes,
            workerId: a.worker_id,
            siteId: a.site_id,
          },
          {
            account: A.cash,
            side: 'C',
            amount: a.amount_kes,
            workerId: a.worker_id,
            siteId: a.site_id,
          },
        ],
      });
    audit(
      ctx,
      decision === 'approved' ? 'advance.approve' : 'advance.reject',
      'advance',
      advanceId,
      {
        workerId: a.worker_id,
        amountKes: a.amount_kes,
      },
    );
  });
}

export interface AdvanceRow {
  id: number;
  workerNo: string;
  firstName: string;
  siteName: string;
  amountKes: number;
  outstandingKes: number;
  reason: string;
  state: 'requested' | 'approved' | 'rejected';
  requestedBy: string;
  requestedAt: number;
  decidedBy: string | null;
  decisionNote: string;
  mine: boolean;
}

export function listAdvances(ctx: Ctx, onlyOpen = false): AdvanceRow[] {
  if (ctx.actor.role === 'worker') throw forbidden();
  const rows = all<{
    id: number;
    worker_id: number;
    worker_no: string;
    first_name: string;
    site_name: string;
    site_id: number;
    amount_kes: number;
    reason: string;
    state: AdvanceRow['state'];
    req_name: string;
    requested_by: number;
    requested_at: number;
    dec_name: string | null;
    decision_note: string;
  }>(
    ctx.db,
    `SELECT a.id, a.worker_id, w.worker_no, w.first_name, si.name AS site_name, a.site_id, a.amount_kes, a.reason, a.state, u.name AS req_name,
            a.requested_by, a.requested_at, d.name AS dec_name, a.decision_note
       FROM advances a JOIN workers w ON w.id = a.worker_id JOIN sites si ON si.id = a.site_id JOIN users u ON u.id = a.requested_by
       LEFT JOIN users d ON d.id = a.decided_by
      ${onlyOpen ? `WHERE a.state = 'requested'` : ''} ORDER BY a.id DESC LIMIT 100`,
  );
  return rows
    .filter((r) => ctx.actor.role !== 'foreman' || r.site_id === ctx.actor.siteId)
    .map((r) => ({
      id: r.id,
      workerNo: r.worker_no,
      firstName: r.first_name,
      siteName: r.site_name,
      amountKes: r.amount_kes,
      outstandingKes:
        r.state === 'approved'
          ? (openAdvances(ctx.db, r.worker_id).find((a) => a.id === r.id)?.outstandingKes ?? 0)
          : 0,
      reason: r.reason,
      state: r.state,
      requestedBy: r.req_name,
      requestedAt: r.requested_at,
      decidedBy: r.dec_name,
      decisionNote: r.decision_note,
      mine: r.requested_by === ctx.actor.id,
    }));
}

export const DEDUCTION_KINDS = ['tool_loss', 'damage', 'other'] as const;
export type DeductionKind = (typeof DEDUCTION_KINDS)[number];

export function proposeDeduction(
  ctx: Ctx,
  input: {
    workerId: number;
    kind: DeductionKind;
    amountKes: number;
    reason: string;
    idemKey: string;
  },
): number {
  requirePerm(ctx, 'deduction.propose');
  const userId = requireUserId(ctx);
  const prior = get<{ id: number }>(
    ctx.db,
    'SELECT id FROM deductions WHERE idem_key = ?',
    input.idemKey,
  );
  if (prior) return prior.id;
  const w = workerFor(ctx, input.workerId);
  if (!DEDUCTION_KINDS.includes(input.kind))
    throw unprocessable('Choose a kind of deduction.', 'kind');
  if (input.reason.trim().length < 3)
    throw unprocessable('Give the reason, so the worker can see it on the payslip.', 'reason');
  const id = insert(
    ctx.db,
    `INSERT INTO deductions (worker_id, site_id, kind, amount_kes, reason, proposed_by, proposed_at, state, idem_key) VALUES (?,?,?,?,?,?,?,'proposed',?)`,
    w.id,
    w.site_id,
    input.kind,
    input.amountKes,
    input.reason.trim(),
    userId,
    ctx.now(),
    input.idemKey,
  );
  audit(ctx, 'deduction.propose', 'deduction', id, {
    workerId: w.id,
    kind: input.kind,
    amountKes: input.amountKes,
  });
  return id;
}

export function decideDeduction(
  ctx: Ctx,
  deductionId: number,
  decision: 'approved' | 'rejected',
  note: string,
): void {
  requirePerm(ctx, 'deduction.decide');
  const userId = requireUserId(ctx);
  tx(ctx.db, () => {
    const d = get<{
      id: number;
      worker_id: number;
      amount_kes: number;
      state: string;
      proposed_by: number;
    }>(
      ctx.db,
      'SELECT id, worker_id, amount_kes, state, proposed_by FROM deductions WHERE id = ?',
      deductionId,
    );
    if (!d) throw notFound('We could not find that deduction.');
    if (d.state !== 'proposed')
      throw conflict('That deduction was already decided.', 'already_decided');
    if (d.proposed_by === userId)
      throw forbidden('You proposed this deduction, so someone else has to decide it.');
    if (decision === 'rejected' && note.trim().length < 3)
      throw unprocessable('Say why it was refused.', 'note');
    run(
      ctx.db,
      `UPDATE deductions SET state = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND state = 'proposed'`,
      decision,
      userId,
      ctx.now(),
      note.trim().slice(0, 300),
      deductionId,
    );
    audit(
      ctx,
      decision === 'approved' ? 'deduction.approve' : 'deduction.reject',
      'deduction',
      deductionId,
      {
        workerId: d.worker_id,
        amountKes: d.amount_kes,
      },
    );
  });
}

export interface DeductionRow {
  id: number;
  workerNo: string;
  firstName: string;
  siteName: string;
  kind: DeductionKind;
  amountKes: number;
  reason: string;
  state: 'proposed' | 'approved' | 'rejected';
  proposedBy: string;
  proposedAt: number;
  decidedBy: string | null;
  decisionNote: string;
  /** Approved and not yet taken by a live pay run. */
  pending: boolean;
  mine: boolean;
}

export function listDeductions(ctx: Ctx, onlyOpen = false): DeductionRow[] {
  requirePerm(ctx, 'data.view');
  return all<{
    id: number;
    worker_no: string;
    first_name: string;
    site_name: string;
    kind: DeductionKind;
    amount_kes: number;
    reason: string;
    state: DeductionRow['state'];
    prop_name: string;
    proposed_by: number;
    proposed_at: number;
    dec_name: string | null;
    decision_note: string;
    claimed: number;
  }>(
    ctx.db,
    `SELECT d.id, w.worker_no, w.first_name, si.name AS site_name, d.kind, d.amount_kes, d.reason, d.state, u.name AS prop_name,
            d.proposed_by, d.proposed_at, x.name AS dec_name, d.decision_note,
            (SELECT COUNT(*) FROM run_claims c JOIN pay_runs r ON r.id = c.run_id WHERE c.kind = 'deduction' AND c.ref_id = d.id AND r.state IN ('prepared','approved')) AS claimed
       FROM deductions d JOIN workers w ON w.id = d.worker_id JOIN sites si ON si.id = d.site_id JOIN users u ON u.id = d.proposed_by
       LEFT JOIN users x ON x.id = d.decided_by
      ${onlyOpen ? `WHERE d.state = 'proposed'` : ''} ORDER BY d.id DESC LIMIT 100`,
  ).map((r) => ({
    id: r.id,
    workerNo: r.worker_no,
    firstName: r.first_name,
    siteName: r.site_name,
    kind: r.kind,
    amountKes: r.amount_kes,
    reason: r.reason,
    state: r.state,
    proposedBy: r.prop_name,
    proposedAt: r.proposed_at,
    decidedBy: r.dec_name,
    decisionNote: r.decision_note,
    pending: r.state === 'approved' && r.claimed === 0,
    mine: r.proposed_by === ctx.actor.id,
  }));
}

export const countOf = (db: Db, sql: string, ...p: (string | number)[]): number =>
  scalar<number>(db, sql, p, 0);
