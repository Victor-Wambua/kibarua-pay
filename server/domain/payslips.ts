import { dayPay, periodFor, type AttendanceStatus } from '../../shared/pay.ts';
import { daysBetween, isDate, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { effectiveDays } from './attendance.ts';
import { openAdvances } from './charges.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { payoutRows, type PayoutView } from './runs.ts';
import { requireWorker, requireUserId } from './scope.ts';
import { loadSettings } from './settings.ts';
import { rateOn } from './setup.ts';

export interface SlipLine {
  kind: string;
  label: string;
  amountKes: number;
}

export interface PayslipView {
  id: number;
  payslipNo: string;
  workerNo: string;
  firstName: string;
  roleName: string;
  siteName: string;
  periodStart: string;
  periodEnd: string;
  /** 'withdrawn' when the run it came from was reversed. */
  state: 'issued' | 'withdrawn';
  rateKes: number | null;
  regularMinutes: number;
  overtimeMinutes: number;
  days: { date: string; status: AttendanceStatus; minutes: number; payKes: number }[];
  earnings: SlipLine[];
  deductions: SlipLine[];
  grossKes: number;
  adjustKes: number;
  deductionsKes: number;
  netKes: number;
  carriedKes: number;
  payout: PayoutView | null;
  acknowledgedAt: number | null;
  runId: number;
}

/** One payslip: the worker's own, or any for a staff member who can see pay. No ID number, no bank details. */
export function payslipView(ctx: Ctx, payslipId: number): PayslipView {
  const p = get<{
    id: number;
    payslip_no: string;
    run_id: number;
    line_id: number;
    worker_id: number;
    state: string;
    period_start: string;
    period_end: string;
    site_name: string;
    site_id: number;
    worker_no: string;
    first_name: string;
    role_name: string;
    regular_minutes: number;
    overtime_minutes: number;
    gross_kes: number;
    adjust_kes: number;
    deductions_kes: number;
    net_kes: number;
    carried_kes: number;
    ack_at: number | null;
    role_id: number;
  }>(
    ctx.db,
    `SELECT p.id, p.payslip_no, p.run_id, p.line_id, p.worker_id, r.state, r.period_start, r.period_end, si.name AS site_name, r.site_id,
            l.worker_no, l.first_name, l.role_name, l.regular_minutes, l.overtime_minutes, l.gross_kes, l.adjust_kes, l.deductions_kes, l.net_kes,
            l.carried_kes, k.at AS ack_at, w.role_id
       FROM payslips p JOIN pay_runs r ON r.id = p.run_id JOIN sites si ON si.id = r.site_id JOIN pay_lines l ON l.id = p.line_id
       JOIN workers w ON w.id = p.worker_id LEFT JOIN acknowledgements k ON k.payslip_id = p.id WHERE p.id = ?`,
    payslipId,
  );
  if (!p) throw notFound('We could not find that payslip.');
  if (ctx.actor.role === 'worker') {
    if (ctx.actor.workerId !== p.worker_id) throw notFound('We could not find that payslip.');
  } else requirePerm(ctx, 'data.view');
  const items = all<{ kind: string; label: string; amount_kes: number }>(
    ctx.db,
    'SELECT kind, label, amount_kes FROM pay_line_items WHERE line_id = ? ORDER BY id',
    p.line_id,
  );
  const earning = (k: string) => ['base', 'overtime', 'adjustment_plus'].includes(k);
  return {
    id: p.id,
    payslipNo: p.payslip_no,
    workerNo: p.worker_no,
    firstName: p.first_name,
    roleName: p.role_name,
    siteName: p.site_name,
    periodStart: p.period_start,
    periodEnd: p.period_end,
    state: p.state === 'approved' ? 'issued' : 'withdrawn',
    rateKes: rateOn(ctx.db, p.role_id, p.period_end),
    regularMinutes: p.regular_minutes,
    overtimeMinutes: p.overtime_minutes,
    days: all<{
      date: string;
      status: AttendanceStatus;
      minutes: number;
      base_kes: number;
      overtime_kes: number;
    }>(
      ctx.db,
      'SELECT date, status, minutes, base_kes, overtime_kes FROM pay_line_days WHERE line_id = ? ORDER BY date',
      p.line_id,
    ).map((d) => ({
      date: d.date,
      status: d.status,
      minutes: d.minutes,
      payKes: d.base_kes + d.overtime_kes,
    })),
    earnings: items
      .filter((i) => earning(i.kind))
      .map((i) => ({ kind: i.kind, label: i.label, amountKes: i.amount_kes })),
    deductions: items
      .filter((i) => !earning(i.kind))
      .map((i) => ({ kind: i.kind, label: i.label, amountKes: i.amount_kes })),
    grossKes: p.gross_kes,
    adjustKes: p.adjust_kes,
    deductionsKes: p.deductions_kes,
    netKes: p.net_kes,
    carriedKes: p.carried_kes,
    payout: payoutRows(ctx.db, p.run_id).get(p.line_id) ?? null,
    acknowledgedAt: p.ack_at,
    runId: p.run_id,
  };
}

/** "I received this." Recorded once; a second tap changes nothing. Only the worker it is for can do it. */
export function acknowledgePayslip(ctx: Ctx, payslipId: number): number {
  const workerId = requireWorker(ctx);
  return tx(ctx.db, () => {
    const p = get<{ id: number; worker_id: number; state: string }>(
      ctx.db,
      'SELECT p.id, p.worker_id, r.state FROM payslips p JOIN pay_runs r ON r.id = p.run_id WHERE p.id = ?',
      payslipId,
    );
    if (!p || p.worker_id !== workerId) throw notFound('We could not find that payslip.');
    if (p.state !== 'approved') throw conflict('This payslip was withdrawn.', 'withdrawn');
    const prior = get<{ at: number }>(
      ctx.db,
      'SELECT at FROM acknowledgements WHERE payslip_id = ?',
      payslipId,
    );
    if (prior) return prior.at;
    const at = ctx.now();
    insert(
      ctx.db,
      'INSERT INTO acknowledgements (payslip_id, worker_id, at) VALUES (?,?,?)',
      payslipId,
      workerId,
      at,
    );
    audit(ctx, 'payslip.acknowledge', 'payslip', payslipId, {});
    return at;
  });
}

export interface HomeView {
  worker: {
    id: number;
    workerNo: string;
    firstName: string;
    roleName: string;
    siteName: string;
    phoneMasked: string;
    rateKes: number | null;
  };
  today: string;
  week: {
    start: string;
    end: string;
    days: {
      date: string;
      status: AttendanceStatus;
      minutes: number;
      confirmed: boolean;
      payKes: number | null;
    }[];
    estimatedGrossKes: number;
    waitingDays: number;
  };
  advances: { id: number; amountKes: number; outstandingKes: number; reason: string; at: number }[];
  advanceOutstandingKes: number;
  payslips: {
    id: number;
    payslipNo: string;
    siteName: string;
    periodEnd: string;
    netKes: number;
    state: 'issued' | 'withdrawn';
    acknowledgedAt: number | null;
  }[];
  disputes: DisputeRow[];
}

export function workerHome(ctx: Ctx): HomeView {
  const workerId = requireWorker(ctx);
  const w = get<{
    id: number;
    worker_no: string;
    first_name: string;
    role_name: string;
    role_id: number;
    site_name: string;
    phone_masked: string;
  }>(
    ctx.db,
    `SELECT w.id, w.worker_no, w.first_name, r.name AS role_name, w.role_id, si.name AS site_name, w.phone_masked
       FROM workers w JOIN job_roles r ON r.id = w.role_id JOIN sites si ON si.id = w.site_id WHERE w.id = ?`,
    workerId,
  );
  if (!w) throw notFound();
  const settings = loadSettings(ctx.db);
  const today = nairobiDate(ctx.now());
  const { start, end } = periodFor(today, settings.payDow);
  const confirmed = effectiveDays(ctx.db, { workerId, from: start, to: end });
  const waiting = all<{
    date: string;
    status: AttendanceStatus;
    minutes: number;
    rate_kes: number;
  }>(
    ctx.db,
    `SELECT e.date, e.status, e.minutes, e.rate_kes FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id AND s.status = 'submitted'
      WHERE e.worker_id = ? AND e.date BETWEEN ? AND ? ORDER BY e.date`,
    workerId,
    start,
    end,
  );
  const days = [
    ...confirmed.map((d) => ({
      date: d.date,
      status: d.status,
      minutes: d.minutes,
      confirmed: true,
      payKes: dayPay(d.rateKes, d.minutes, settings.rules).totalKes,
    })),
    ...waiting.map((d) => ({
      date: d.date,
      status: d.status,
      minutes: d.minutes,
      confirmed: false,
      payKes: null as number | null,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const advances = openAdvances(ctx.db, workerId);
  const slips = all<{
    id: number;
    payslip_no: string;
    site_name: string;
    period_end: string;
    net_kes: number;
    state: string;
    ack_at: number | null;
  }>(
    ctx.db,
    `SELECT p.id, p.payslip_no, si.name AS site_name, r.period_end, l.net_kes, r.state, k.at AS ack_at
       FROM payslips p JOIN pay_runs r ON r.id = p.run_id JOIN sites si ON si.id = r.site_id JOIN pay_lines l ON l.id = p.line_id
       LEFT JOIN acknowledgements k ON k.payslip_id = p.id WHERE p.worker_id = ? ORDER BY r.period_end DESC, p.id DESC LIMIT 20`,
    workerId,
  );
  return {
    worker: {
      id: w.id,
      workerNo: w.worker_no,
      firstName: w.first_name,
      roleName: w.role_name,
      siteName: w.site_name,
      phoneMasked: w.phone_masked,
      rateKes: rateOn(ctx.db, w.role_id, today),
    },
    today,
    week: {
      start,
      end,
      days,
      estimatedGrossKes: days.reduce((s, d) => s + (d.payKes ?? 0), 0),
      waitingDays: waiting.length,
    },
    advances: advances.map((a) => ({
      id: a.id,
      amountKes: a.amountKes,
      outstandingKes: a.outstandingKes,
      reason: a.reason,
      at: a.decidedAt,
    })),
    advanceOutstandingKes: advances.reduce((s, a) => s + a.outstandingKes, 0),
    payslips: slips.map((s) => ({
      id: s.id,
      payslipNo: s.payslip_no,
      siteName: s.site_name,
      periodEnd: s.period_end,
      netKes: s.net_kes,
      state: s.state === 'approved' ? ('issued' as const) : ('withdrawn' as const),
      acknowledgedAt: s.ack_at,
    })),
    disputes: listDisputes(ctx),
  };
}

export interface DisputeRow {
  id: number;
  workerNo: string;
  firstName: string;
  payslipNo: string | null;
  date: string | null;
  message: string;
  state: 'open' | 'upheld' | 'declined';
  resolutionNote: string;
  adjustmentKes: number | null;
  createdAt: number;
  resolvedBy: string | null;
}

/** A worker's dispute is a request. It names a payslip or a day and a few words; it never changes a record. */
export function raiseDispute(
  ctx: Ctx,
  input: { payslipId?: number; date?: string; message: string; idemKey: string },
): number {
  const workerId = requireWorker(ctx);
  const prior = get<{ id: number }>(
    ctx.db,
    'SELECT id FROM disputes WHERE idem_key = ?',
    input.idemKey,
  );
  if (prior) return prior.id;
  const message = input.message.trim();
  if (message.length < 3) throw unprocessable('Say what is wrong, in a few words.', 'message');
  if (message.length > 400) throw unprocessable('Use at most 400 characters.', 'message');
  if ((input.payslipId === undefined) === (input.date === undefined))
    throw unprocessable('Name a payslip or a day, not both.', 'payslipId');
  if (input.payslipId !== undefined) {
    const p = get<{ worker_id: number }>(
      ctx.db,
      'SELECT worker_id FROM payslips WHERE id = ?',
      input.payslipId,
    );
    if (!p || p.worker_id !== workerId) throw notFound('We could not find that payslip.');
  } else {
    if (!isDate(input.date)) throw unprocessable('Use a date like 2026-11-28.', 'date');
    const today = nairobiDate(ctx.now());
    if (input.date > today || daysBetween(input.date, today) > 60)
      throw unprocessable('Choose a day in the last 60 days.', 'date');
  }
  return tx(ctx.db, () => {
    const id = insert(
      ctx.db,
      `INSERT INTO disputes (worker_id, payslip_id, date, message, state, created_at, idem_key) VALUES (?,?,?,?,'open',?,?)`,
      workerId,
      input.payslipId ?? null,
      input.date ?? null,
      message,
      ctx.now(),
      input.idemKey,
    );
    audit(ctx, 'dispute.raise', 'dispute', id, {
      payslipId: input.payslipId ?? null,
      date: input.date ?? null,
    });
    return id;
  });
}

export function listDisputes(ctx: Ctx): DisputeRow[] {
  const own = ctx.actor.role === 'worker';
  if (own) requireWorker(ctx);
  else requirePerm(ctx, 'data.view');
  return all<{
    id: number;
    worker_no: string;
    first_name: string;
    payslip_no: string | null;
    date: string | null;
    message: string;
    state: DisputeRow['state'];
    resolution_note: string;
    amount: number | null;
    created_at: number;
    res_name: string | null;
  }>(
    ctx.db,
    `SELECT d.id, w.worker_no, w.first_name, p.payslip_no, d.date, d.message, d.state, d.resolution_note, a.amount_kes AS amount, d.created_at, u.name AS res_name
       FROM disputes d JOIN workers w ON w.id = d.worker_id LEFT JOIN payslips p ON p.id = d.payslip_id
       LEFT JOIN adjustments a ON a.id = d.adjustment_id LEFT JOIN users u ON u.id = d.resolved_by
      ${own ? 'WHERE d.worker_id = ?' : ''} ORDER BY CASE d.state WHEN 'open' THEN 0 ELSE 1 END, d.id DESC LIMIT 100`,
    ...(own ? [ctx.actor.workerId as number] : []),
  ).map((r) => ({
    id: r.id,
    workerNo: r.worker_no,
    firstName: r.first_name,
    payslipNo: r.payslip_no,
    date: r.date,
    message: r.message,
    state: r.state,
    resolutionNote: r.resolution_note,
    adjustmentKes: r.amount,
    createdAt: r.created_at,
    resolvedBy: r.res_name,
  }));
}

/**
 * Resolve a dispute. Upholding it records an adjustment for the next run (a positive amount owed to the worker); it
 * never edits a day, a run or a payslip. Declining needs a note the worker can read.
 */
export function resolveDispute(
  ctx: Ctx,
  disputeId: number,
  input: { outcome: 'upheld' | 'declined'; note: string; amountKes?: number },
): { adjustmentId: number | null } {
  requirePerm(ctx, 'dispute.resolve');
  const userId = requireUserId(ctx);
  return tx(ctx.db, () => {
    const d = get<{ id: number; worker_id: number; state: string; site_id: number }>(
      ctx.db,
      'SELECT d.id, d.worker_id, d.state, w.site_id FROM disputes d JOIN workers w ON w.id = d.worker_id WHERE d.id = ?',
      disputeId,
    );
    if (!d) throw notFound('We could not find that dispute.');
    if (d.state !== 'open')
      throw conflict('That dispute was already resolved.', 'already_resolved');
    if (input.note.trim().length < 3)
      throw unprocessable('Write a short answer the worker can read.', 'note');
    let adjustmentId: number | null = null;
    if (input.outcome === 'upheld') {
      const amount = input.amountKes;
      if (amount === undefined || !Number.isInteger(amount) || amount < 1 || amount > 100_000)
        throw unprocessable('Enter the amount owed, in whole shillings.', 'amountKes');
      adjustmentId = insert(
        ctx.db,
        `INSERT INTO adjustments (worker_id, site_id, amount_kes, reason, source, source_id, created_by, created_at) VALUES (?,?,?,?,'dispute',?,?,?)`,
        d.worker_id,
        d.site_id,
        amount,
        `Dispute resolved in the worker's favour`,
        disputeId,
        userId,
        ctx.now(),
      );
    }
    run(
      ctx.db,
      `UPDATE disputes SET state = ?, resolution_note = ?, adjustment_id = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND state = 'open'`,
      input.outcome,
      input.note.trim().slice(0, 300),
      adjustmentId,
      userId,
      ctx.now(),
      disputeId,
    );
    audit(
      ctx,
      input.outcome === 'upheld' ? 'dispute.uphold' : 'dispute.decline',
      'dispute',
      disputeId,
      { adjustmentId },
    );
    return { adjustmentId };
  });
}
