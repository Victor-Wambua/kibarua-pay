import { dayPay, minutesFor, STATUSES, type AttendanceStatus } from '../../shared/pay.ts';
import { all, get, insert, run, scalar, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { assertSite, requireUserId } from './scope.ts';
import { loadSettings } from './settings.ts';

export interface EffectiveDay {
  entryId: number;
  date: string;
  workerId: number;
  siteId: number;
  roleId: number;
  status: AttendanceStatus;
  minutes: number;
  rateKes: number;
  corrected: boolean;
}

/**
 * The days that count for pay: entries on confirmed rolls, with the latest confirmed correction laid over each.
 * An unconfirmed day is not here. Nothing is edited; the correction is a separate row.
 */
export function effectiveDays(
  db: Db,
  filter: { siteId?: number; workerId?: number; from: string; to: string },
): EffectiveDay[] {
  const where = ['e.date BETWEEN ? AND ?'];
  const params: (string | number)[] = [filter.from, filter.to];
  if (filter.siteId !== undefined) {
    where.push('e.site_id = ?');
    params.push(filter.siteId);
  }
  if (filter.workerId !== undefined) {
    where.push('e.worker_id = ?');
    params.push(filter.workerId);
  }
  return all<{
    id: number;
    date: string;
    worker_id: number;
    site_id: number;
    role_id: number;
    status: AttendanceStatus;
    minutes: number;
    rate_kes: number;
    corrected: number;
  }>(
    db,
    `SELECT e.id, e.date, e.worker_id, e.site_id, e.role_id, e.rate_kes,
            COALESCE(c.new_status, e.status) AS status, COALESCE(c.new_minutes, e.minutes) AS minutes,
            CASE WHEN c.id IS NULL THEN 0 ELSE 1 END AS corrected
       FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id AND s.status = 'confirmed'
       LEFT JOIN corrections c ON c.id = (SELECT c2.id FROM corrections c2 WHERE c2.entry_id = e.id AND c2.state = 'confirmed' ORDER BY c2.id DESC LIMIT 1)
      WHERE ${where.join(' AND ')} ORDER BY e.date, e.id`,
    ...params,
  ).map((r) => ({
    entryId: r.id,
    date: r.date,
    workerId: r.worker_id,
    siteId: r.site_id,
    roleId: r.role_id,
    status: r.status,
    minutes: r.minutes,
    rateKes: r.rate_kes,
    corrected: r.corrected === 1,
  }));
}

/** What the entry is worth now, with the latest confirmed correction applied. */
function currentOf(db: Db, entryId: number) {
  return effectiveDays(db, { from: '2000-01-01', to: '2999-12-31' }).find(
    (d) => d.entryId === entryId,
  );
}

export function requestCorrection(
  ctx: Ctx,
  input: {
    entryId: number;
    status: AttendanceStatus;
    minutes?: number;
    reason: string;
    idemKey: string;
  },
): number {
  requirePerm(ctx, 'correction.request');
  const userId = requireUserId(ctx);
  const prior = get<{ id: number }>(
    ctx.db,
    'SELECT id FROM corrections WHERE idem_key = ?',
    input.idemKey,
  );
  if (prior) return prior.id;
  const entry = get<{ id: number; site_id: number; date: string; worker_id: number }>(
    ctx.db,
    'SELECT id, site_id, date, worker_id FROM attendance_entries WHERE id = ?',
    input.entryId,
  );
  if (!entry) throw notFound('We could not find that day.');
  assertSite(ctx, entry.site_id);
  if (!STATUSES.includes(input.status))
    throw unprocessable('Choose present, half day, late or absent.', 'status');
  const minutes = minutesFor(input.status, input.minutes, loadSettings(ctx.db).rules);
  if (minutes === null)
    throw unprocessable('That number of hours does not fit the status.', 'minutes');
  if (input.reason.trim().length < 3)
    throw unprocessable('Give a reason for the correction.', 'reason');
  return tx(ctx.db, () => {
    const now = currentOf(ctx.db, input.entryId);
    if (!now) throw conflict('Only a confirmed day can be corrected.', 'not_confirmed');
    if (now.status === input.status && now.minutes === minutes)
      throw unprocessable('That is what the day already says.', 'status');
    if (
      get(
        ctx.db,
        `SELECT id FROM corrections WHERE entry_id = ? AND state = 'requested'`,
        input.entryId,
      )
    )
      throw conflict(
        'A correction for this day is already waiting for the manager.',
        'correction_open',
      );
    const id = insert(
      ctx.db,
      `INSERT INTO corrections (entry_id, worker_id, site_id, date, new_status, new_minutes, reason, requested_by, requested_at, state, idem_key)
       VALUES (?,?,?,?,?,?,?,?,?,'requested',?)`,
      entry.id,
      entry.worker_id,
      entry.site_id,
      entry.date,
      input.status,
      minutes,
      input.reason.trim(),
      userId,
      ctx.now(),
      input.idemKey,
    );
    audit(ctx, 'correction.request', 'correction', id, { entryId: entry.id, date: entry.date });
    return id;
  });
}

interface Claimed {
  runId: number;
  state: 'prepared' | 'approved';
  payKes: number;
}

function claimOf(db: Db, entryId: number): Claimed | undefined {
  // A day that was only ever marked absent is claimed by a run without having a pay line: it was paid nothing.
  const r = get<{ run_id: number; state: 'prepared' | 'approved'; pay: number }>(
    db,
    `SELECT r.id AS run_id, r.state,
            COALESCE((SELECT SUM(d.base_kes + d.overtime_kes) FROM pay_line_days d JOIN pay_lines l ON l.id = d.line_id WHERE d.entry_id = c.ref_id AND l.run_id = r.id), 0) AS pay
       FROM run_claims c JOIN pay_runs r ON r.id = c.run_id
      WHERE c.kind = 'day' AND c.ref_id = ? AND r.state IN ('prepared','approved')`,
    entryId,
  );
  return r ? { runId: r.run_id, state: r.state, payKes: r.pay } : undefined;
}

/**
 * Decide a correction. Confirming it lays the new figures over the day. If the day was already paid in an approved
 * run, the difference becomes an adjustment that the next run carries, so history is never edited. The requester
 * cannot decide their own correction.
 */
export function decideCorrection(
  ctx: Ctx,
  correctionId: number,
  decision: 'confirmed' | 'rejected',
  note: string,
): { adjustmentId: number | null } {
  requirePerm(ctx, 'correction.decide');
  const userId = requireUserId(ctx);
  return tx(ctx.db, () => {
    const c = get<{
      id: number;
      entry_id: number;
      worker_id: number;
      site_id: number;
      date: string;
      new_status: AttendanceStatus;
      new_minutes: number;
      requested_by: number;
      state: string;
    }>(ctx.db, 'SELECT * FROM corrections WHERE id = ?', correctionId);
    if (!c) throw notFound('We could not find that correction.');
    if (c.state !== 'requested')
      throw conflict('That correction was already decided.', 'already_decided');
    if (c.requested_by === userId)
      throw forbidden('You asked for this correction, so someone else has to decide it.');
    if (decision === 'rejected' && note.trim().length < 3)
      throw unprocessable('Say why it was refused.', 'note');
    run(
      ctx.db,
      `UPDATE corrections SET state = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND state = 'requested'`,
      decision,
      userId,
      ctx.now(),
      note.trim().slice(0, 300),
      correctionId,
    );
    let adjustmentId: number | null = null;
    if (decision === 'confirmed') {
      const claim = claimOf(ctx.db, c.entry_id);
      if (claim?.state === 'approved') {
        const entry = get<{ rate_kes: number }>(
          ctx.db,
          'SELECT rate_kes FROM attendance_entries WHERE id = ?',
          c.entry_id,
        );
        const entitled = dayPay(
          entry?.rate_kes ?? 0,
          c.new_minutes,
          loadSettings(ctx.db).rules,
        ).totalKes;
        const adjusted = scalar<number>(
          ctx.db,
          `SELECT COALESCE(SUM(amount_kes),0) FROM adjustments WHERE entry_id = ?`,
          [c.entry_id],
          0,
        );
        const delta = entitled - (claim.payKes + adjusted);
        if (delta !== 0) {
          adjustmentId = insert(
            ctx.db,
            `INSERT INTO adjustments (worker_id, site_id, amount_kes, reason, source, source_id, entry_id, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
            c.worker_id,
            c.site_id,
            delta,
            `Correction to ${c.date}`,
            'correction',
            c.id,
            c.entry_id,
            userId,
            ctx.now(),
          );
        }
      }
    }
    audit(
      ctx,
      decision === 'confirmed' ? 'correction.confirm' : 'correction.reject',
      'correction',
      correctionId,
      {
        entryId: c.entry_id,
        date: c.date,
        adjustmentId,
      },
    );
    return { adjustmentId };
  });
}

export interface CorrectionRow {
  id: number;
  entryId: number;
  workerNo: string;
  firstName: string;
  siteName: string;
  date: string;
  from: { status: AttendanceStatus; minutes: number };
  to: { status: AttendanceStatus; minutes: number };
  reason: string;
  state: 'requested' | 'confirmed' | 'rejected';
  requestedBy: string;
  requestedAt: number;
  decidedBy: string | null;
  decisionNote: string;
  mine: boolean;
}

export function listCorrections(ctx: Ctx, state?: 'requested'): CorrectionRow[] {
  const staff = ['owner', 'manager', 'accountant', 'auditor'].includes(ctx.actor.role);
  if (!staff && ctx.actor.role !== 'foreman') throw forbidden();
  const rows = all<{
    id: number;
    entry_id: number;
    worker_no: string;
    first_name: string;
    site_name: string;
    site_id: number;
    date: string;
    new_status: AttendanceStatus;
    new_minutes: number;
    reason: string;
    state: CorrectionRow['state'];
    req_name: string;
    requested_by: number;
    requested_at: number;
    dec_name: string | null;
    decision_note: string;
    e_status: AttendanceStatus;
    e_minutes: number;
  }>(
    ctx.db,
    `SELECT c.id, c.entry_id, w.worker_no, w.first_name, si.name AS site_name, c.site_id, c.date, c.new_status, c.new_minutes, c.reason, c.state,
            u.name AS req_name, c.requested_by, c.requested_at, d.name AS dec_name, c.decision_note, e.status AS e_status, e.minutes AS e_minutes
       FROM corrections c JOIN workers w ON w.id = c.worker_id JOIN sites si ON si.id = c.site_id JOIN users u ON u.id = c.requested_by
       JOIN attendance_entries e ON e.id = c.entry_id LEFT JOIN users d ON d.id = c.decided_by
      ${state ? `WHERE c.state = 'requested'` : ''} ORDER BY c.id DESC LIMIT 100`,
  );
  return rows
    .filter((r) => ctx.actor.role !== 'foreman' || r.site_id === ctx.actor.siteId)
    .map((r) => ({
      id: r.id,
      entryId: r.entry_id,
      workerNo: r.worker_no,
      firstName: r.first_name,
      siteName: r.site_name,
      date: r.date,
      from: { status: r.e_status, minutes: r.e_minutes },
      to: { status: r.new_status, minutes: r.new_minutes },
      reason: r.reason,
      state: r.state,
      requestedBy: r.req_name,
      requestedAt: r.requested_at,
      decidedBy: r.dec_name,
      decisionNote: r.decision_note,
      mine: r.requested_by === ctx.actor.id,
    }));
}
