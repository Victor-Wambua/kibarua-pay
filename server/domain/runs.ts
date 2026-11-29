import { A, type AccountId } from '../../shared/accounts.ts';
import { computeLine, isPayDay, type Item, type LineResult } from '../../shared/pay.ts';
import { formatKes } from '../../shared/money.ts';
import { addDays, isDate, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, scalar, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { effectiveDays } from './attendance.ts';
import { openAdvances } from './charges.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { post, reverse } from './journal.ts';
import { assertSite, requireUserId } from './scope.ts';
import { loadSettings } from './settings.ts';
import { statutoryOn } from './setup.ts';

export interface RunOptions {
  /** Approved deductions left out of this run, to be taken in a later one. */
  deferDeductionIds: number[];
  /** Adjustments left out of this run. */
  deferAdjustmentIds: number[];
  /** Days left out of this run (for example an unconfirmed day), to be paid in a later one. */
  excludeDates: string[];
  note: string;
}

export const NO_OPTIONS: RunOptions = {
  deferDeductionIds: [],
  deferAdjustmentIds: [],
  excludeDates: [],
  note: '',
};

const LIVE = `('prepared','approved')`;

function parseOptions(raw: string): RunOptions {
  return { ...NO_OPTIONS, ...(JSON.parse(raw) as Partial<RunOptions>) };
}

const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];

function dueNet(line: LineResult): string {
  const parts = line.items.filter(
    (i) => i.kind !== 'base' && i.kind !== 'overtime' && i.kind !== 'adjustment_plus',
  );
  const named = parts.map((i) => `${i.label} ${formatKes(i.amountKes)}`).join(', ');
  return `Pay ${formatKes(line.grossKes + line.adjustPlusKes)}, taken off ${formatKes(line.deductionsKes)}${named ? ` (${named})` : ''}.`;
}

interface PreparedLine {
  workerId: number;
  workerNo: string;
  firstName: string;
  roleName: string;
  result: LineResult;
}

/**
 * Prepare the pay run for a site and a pay week. This computes every worker's line from the confirmed days, takes
 * the days, adjustments and deductions it includes (so no other run can take them), and lists exceptions. A run
 * with a blocking exception cannot be approved. It never pays anything: approval and payout come later, from
 * someone else.
 */
export function prepareRun(
  ctx: Ctx,
  input: {
    siteId: number;
    periodEnd: string;
    options?: Partial<RunOptions>;
    idemKey: string;
    supersedes?: number;
  },
): { id: number; replayed: boolean } {
  requirePerm(ctx, 'run.prepare');
  const userId = requireUserId(ctx);
  assertSite(ctx, input.siteId);
  const prior = get<{ id: number }>(
    ctx.db,
    'SELECT id FROM pay_runs WHERE idem_key = ?',
    input.idemKey,
  );
  if (prior) return { id: prior.id, replayed: true };
  const settings = loadSettings(ctx.db);
  if (!isDate(input.periodEnd) || !isPayDay(input.periodEnd, settings.payDow))
    throw unprocessable(
      'A pay week ends on the pay day. Choose one of the listed weeks.',
      'periodEnd',
    );
  const today = nairobiDate(ctx.now());
  if (input.periodEnd > today) throw unprocessable('That pay week has not ended yet.', 'periodEnd');
  const options: RunOptions = {
    ...NO_OPTIONS,
    ...input.options,
    deferDeductionIds: uniq(input.options?.deferDeductionIds ?? []),
    deferAdjustmentIds: uniq(input.options?.deferAdjustmentIds ?? []),
    excludeDates: uniq(input.options?.excludeDates ?? []),
  };
  const start = addDays(input.periodEnd, -6);
  if (options.excludeDates.some((d) => !isDate(d) || d < start || d > input.periodEnd))
    throw unprocessable('A day left out must be inside the pay week.', 'excludeDates');

  return tx(ctx.db, () => {
    const live = get<{ id: number; state: string }>(
      ctx.db,
      `SELECT id, state FROM pay_runs WHERE site_id = ? AND period_end = ? AND kind = 'regular' AND state IN ${LIVE}`,
      input.siteId,
      input.periodEnd,
    );
    let version = 1;
    if (input.supersedes !== undefined) {
      if (!live || live.id !== input.supersedes || live.state !== 'prepared')
        throw conflict(
          'Only the current prepared run for this week can be rebuilt.',
          'not_rebuildable',
        );
      version =
        (get<{ v: number }>(ctx.db, 'SELECT version AS v FROM pay_runs WHERE id = ?', live.id)?.v ??
          0) + 1;
      run(
        ctx.db,
        `UPDATE pay_runs SET state = 'superseded' WHERE id = ? AND state = 'prepared'`,
        live.id,
      );
    } else if (live) {
      throw conflict(
        live.state === 'approved'
          ? 'This week already has an approved run. Reverse it first if it was wrong.'
          : 'This week already has a run waiting for approval. Open it, or rebuild it.',
        'run_exists',
      );
    }

    const claimedDays = new Set(
      all<{ ref_id: number }>(
        ctx.db,
        `SELECT c.ref_id FROM run_claims c JOIN pay_runs r ON r.id = c.run_id WHERE c.kind = 'day' AND r.state IN ${LIVE}`,
      ).map((r) => r.ref_id),
    );
    const excluded = new Set(options.excludeDates);
    const all_ = effectiveDays(ctx.db, {
      siteId: input.siteId,
      from: start,
      to: input.periodEnd,
    }).filter((d) => !excluded.has(d.date) && !claimedDays.has(d.entryId));
    // A worker twice on one date should be impossible; if it ever happens, neither day is paid until a person looks.
    const perKey = new Map<string, number>();
    for (const d of all_)
      perKey.set(`${d.workerId}|${d.date}`, (perKey.get(`${d.workerId}|${d.date}`) ?? 0) + 1);
    const dupKeys = new Set([...perKey].filter(([, n]) => n > 1).map(([k]) => k));
    const days = all_.filter((d) => !dupKeys.has(`${d.workerId}|${d.date}`));

    const unconfirmed = all<{ id: number; date: string; status: string; version: number }>(
      ctx.db,
      `SELECT s.id, s.date, s.status, s.version FROM muster_submissions s
        WHERE s.site_id = ? AND s.date BETWEEN ? AND ? AND (s.status = 'submitted'
           OR (s.status = 'flagged' AND NOT EXISTS (SELECT 1 FROM muster_submissions t WHERE t.site_id = s.site_id AND t.date = s.date AND t.version > s.version)))
        ORDER BY s.date`,
      input.siteId,
      start,
      input.periodEnd,
    ).filter((u) => !excluded.has(u.date));

    const adjRows = all<{ id: number; worker_id: number; amount_kes: number; reason: string }>(
      ctx.db,
      `SELECT a.id, a.worker_id, a.amount_kes, a.reason FROM adjustments a
        WHERE a.site_id = ? AND NOT EXISTS (SELECT 1 FROM run_claims c JOIN pay_runs r ON r.id = c.run_id WHERE c.kind = 'adjustment' AND c.ref_id = a.id AND r.state IN ${LIVE})
        ORDER BY a.id`,
      input.siteId,
    ).filter((a) => !options.deferAdjustmentIds.includes(a.id));
    const dedRows = all<{ id: number; worker_id: number; amount_kes: number; reason: string }>(
      ctx.db,
      `SELECT d.id, d.worker_id, d.amount_kes, d.reason FROM deductions d
        WHERE d.site_id = ? AND d.state = 'approved' AND NOT EXISTS (SELECT 1 FROM run_claims c JOIN pay_runs r ON r.id = c.run_id WHERE c.kind = 'deduction' AND c.ref_id = d.id AND r.state IN ${LIVE})
        ORDER BY d.id`,
      input.siteId,
    ).filter((d) => !options.deferDeductionIds.includes(d.id));

    const workerIds = uniq([
      ...days.map((d) => d.workerId),
      ...adjRows.map((a) => a.worker_id),
    ]).sort((a, b) => a - b);
    const statutory = statutoryOn(ctx.db, input.periodEnd);
    const lines: PreparedLine[] = [];
    const settledEmpty: number[] = [];
    for (const wid of workerIds) {
      const w = get<{ id: number; worker_no: string; first_name: string; role_name: string }>(
        ctx.db,
        `SELECT w.id, w.worker_no, w.first_name, r.name AS role_name FROM workers w JOIN job_roles r ON r.id = w.role_id WHERE w.id = ?`,
        wid,
      );
      if (!w) continue;
      const mine = adjRows.filter((a) => a.worker_id === wid);
      const result = computeLine({
        days: days
          .filter((d) => d.workerId === wid)
          .map((d) => ({
            entryId: d.entryId,
            date: d.date,
            status: d.status,
            minutes: d.minutes,
            rateKes: d.rateKes,
          })),
        adjustmentsPlus: mine
          .filter((a) => a.amount_kes > 0)
          .map((a) => ({ id: a.id, label: a.reason, amountKes: a.amount_kes })),
        adjustmentsMinus: mine
          .filter((a) => a.amount_kes < 0)
          .map((a) => ({ id: a.id, label: a.reason, amountKes: -a.amount_kes })),
        deductions: dedRows
          .filter((d) => d.worker_id === wid)
          .map((d) => ({ id: d.id, label: d.reason, amountKes: d.amount_kes })),
        advances: openAdvances(ctx.db, wid).map((a) => ({
          id: a.id,
          label: `Advance repaid (${a.reason})`,
          outstandingKes: a.outstandingKes,
        })),
        statutory,
        rules: settings.rules,
        recoveryCapBp: settings.recoveryCapBp,
      });
      // Someone who was only marked absent has nothing to pay or take off: no line and no payslip, but their days are still settled.
      if (result.items.length === 0) {
        settledEmpty.push(...result.days.map((d) => d.entryId));
        continue;
      }
      lines.push({
        workerId: w.id,
        workerNo: w.worker_no,
        firstName: w.first_name,
        roleName: w.role_name,
        result,
      });
    }
    if (lines.length === 0)
      throw unprocessable(
        unconfirmed.length
          ? `Nothing to pay yet: ${unconfirmed.length} day${unconfirmed.length === 1 ? ' is' : 's are'} waiting for the manager to confirm.`
          : settledEmpty.length
            ? 'Everyone was marked absent in that week, so there is nothing to pay.'
            : 'There are no confirmed days for this site in that week.',
        'periodEnd',
      );

    const gross = lines.reduce((s, l) => s + l.result.grossKes, 0);
    const adjust = lines.reduce((s, l) => s + l.result.adjustPlusKes, 0);
    const deductions = lines.reduce((s, l) => s + l.result.deductionsKes, 0);
    const runId = insert(
      ctx.db,
      `INSERT INTO pay_runs (site_id, period_start, period_end, kind, version, state, supersedes_run_id, prepared_by, prepared_at, options, rules,
                             gross_kes, adjust_kes, deductions_kes, net_kes, line_count, idem_key)
       VALUES (?,?,?,'regular',?,'prepared',?,?,?,?,?,?,?,?,?,?,?)`,
      input.siteId,
      start,
      input.periodEnd,
      version,
      input.supersedes ?? null,
      userId,
      ctx.now(),
      JSON.stringify(options),
      JSON.stringify({ ...settings.rules, recoveryCapBp: settings.recoveryCapBp, statutory }),
      gross,
      adjust,
      deductions,
      gross + adjust - deductions,
      lines.length,
      input.idemKey,
    );

    const claim = (kind: 'day' | 'adjustment' | 'deduction', ref: number) =>
      insert(
        ctx.db,
        'INSERT INTO run_claims (run_id, kind, ref_id) VALUES (?,?,?)',
        runId,
        kind,
        ref,
      );
    const exception = (e: {
      kind: 'negative_net' | 'unconfirmed_day' | 'duplicate_day' | 'advance_carried';
      severity: 'blocking' | 'info';
      workerId?: number;
      date?: string;
      amountKes?: number;
      detail: string;
      refType?: 'deduction' | 'adjustment' | 'submission';
      refId?: number;
    }) =>
      insert(
        ctx.db,
        `INSERT INTO run_exceptions (run_id, kind, severity, worker_id, date, amount_kes, detail, ref_type, ref_id) VALUES (?,?,?,?,?,?,?,?,?)`,
        runId,
        e.kind,
        e.severity,
        e.workerId ?? null,
        e.date ?? null,
        e.amountKes ?? null,
        e.detail.slice(0, 300),
        e.refType ?? null,
        e.refId ?? null,
      );

    for (const l of lines) {
      const r = l.result;
      const lineId = insert(
        ctx.db,
        `INSERT INTO pay_lines (run_id, worker_id, worker_no, first_name, role_name, regular_minutes, overtime_minutes, gross_kes, adjust_kes, deductions_kes, net_kes, carried_kes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        runId,
        l.workerId,
        l.workerNo,
        l.firstName,
        l.roleName,
        r.regularMinutes,
        r.overtimeMinutes,
        r.grossKes,
        r.adjustPlusKes,
        r.deductionsKes,
        r.netKes,
        r.carriedKes,
      );
      for (const i of r.items)
        insert(
          ctx.db,
          'INSERT INTO pay_line_items (line_id, kind, label, amount_kes, ref_type, ref_id) VALUES (?,?,?,?,?,?)',
          lineId,
          i.kind,
          i.label.slice(0, 200),
          i.amountKes,
          i.refType ?? null,
          i.refId ?? null,
        );
      for (const d of r.days) {
        insert(
          ctx.db,
          `INSERT INTO pay_line_days (line_id, entry_id, date, status, minutes, rate_kes, base_kes, overtime_kes) VALUES (?,?,?,?,?,?,?,?)`,
          lineId,
          d.entryId,
          d.date,
          d.status,
          d.minutes,
          d.rateKes,
          d.baseKes,
          d.overtimeKes,
        );
        claim('day', d.entryId);
      }
      for (const i of r.items) {
        if (i.refType === 'adjustment' && i.refId) claim('adjustment', i.refId);
        else if (i.refType === 'deduction' && i.refId) claim('deduction', i.refId);
        else if (i.refType === 'advance' && i.refId)
          insert(
            ctx.db,
            'INSERT INTO advance_recoveries (advance_id, run_id, amount_kes) VALUES (?,?,?)',
            i.refId,
            runId,
            i.amountKes,
          );
      }
      if (r.negative) {
        const manual = r.items.find(
          (i) => i.refType === 'deduction' || i.kind === 'adjustment_minus',
        );
        exception({
          kind: 'negative_net',
          severity: 'blocking',
          workerId: l.workerId,
          amountKes: r.netKes,
          detail: `${l.workerNo} ${l.firstName}: ${dueNet(r)} That is more than the pay, so the net is ${formatKes(r.netKes)}. Defer a deduction or leave something out.`,
          ...(manual?.refType && manual.refId
            ? {
                refType:
                  manual.refType === 'adjustment'
                    ? ('adjustment' as const)
                    : ('deduction' as const),
                refId: manual.refId,
              }
            : {}),
        });
      }
      if (r.carriedKes > 0)
        exception({
          kind: 'advance_carried',
          severity: 'info',
          workerId: l.workerId,
          amountKes: r.carriedKes,
          detail: `${l.workerNo} ${l.firstName}: ${formatKes(r.carriedKes)} of advances carried to the next run, so they are not left with nothing this week.`,
        });
    }
    for (const entryId of settledEmpty) claim('day', entryId);
    for (const u of unconfirmed)
      exception({
        kind: 'unconfirmed_day',
        severity: 'blocking',
        date: u.date,
        detail:
          u.status === 'submitted'
            ? `The roll for ${u.date} is waiting for the manager. Confirm it, or leave that day out of this run.`
            : `The roll for ${u.date} was flagged and has not been sent again. Leave that day out of this run, or have the foreman resend it.`,
        refType: 'submission',
        refId: u.id,
      });
    for (const k of dupKeys) {
      const [w, date] = k.split('|');
      exception({
        kind: 'duplicate_day',
        severity: 'blocking',
        workerId: Number(w),
        date: date ?? '',
        detail: `A worker appears twice on ${date}. Neither day is in this run until a person checks.`,
      });
    }

    const sumLines = get<{ g: number; a: number; d: number; n: number }>(
      ctx.db,
      'SELECT SUM(gross_kes) g, SUM(adjust_kes) a, SUM(deductions_kes) d, SUM(net_kes) n FROM pay_lines WHERE run_id = ?',
      runId,
    );
    if (
      sumLines?.g !== gross ||
      sumLines.a !== adjust ||
      sumLines.d !== deductions ||
      sumLines.n !== gross + adjust - deductions
    )
      throw new Error('Pay run lines do not add up to the run total');
    audit(ctx, 'run.prepare', 'pay_run', runId, {
      siteId: input.siteId,
      periodEnd: input.periodEnd,
      version,
      lines: lines.length,
      netKes: gross + adjust - deductions,
      supersedes: input.supersedes ?? null,
    });
    return { id: runId, replayed: false };
  });
}

/** Rebuild a prepared run with a change (defer a deduction, leave a day out). The old run is superseded, never edited. */
export function rebuildRun(
  ctx: Ctx,
  runId: number,
  change: Partial<RunOptions>,
  idemKey: string,
): { id: number; replayed: boolean } {
  requirePerm(ctx, 'run.prepare');
  const r = get<{
    id: number;
    site_id: number;
    period_end: string;
    options: string;
    state: string;
  }>(ctx.db, 'SELECT id, site_id, period_end, options, state FROM pay_runs WHERE id = ?', runId);
  if (!r) throw notFound('We could not find that run.');
  assertSite(ctx, r.site_id);
  const before = parseOptions(r.options);
  const merged: Partial<RunOptions> = {
    deferDeductionIds: [...before.deferDeductionIds, ...(change.deferDeductionIds ?? [])],
    deferAdjustmentIds: [...before.deferAdjustmentIds, ...(change.deferAdjustmentIds ?? [])],
    excludeDates: [...before.excludeDates, ...(change.excludeDates ?? [])],
    note: change.note ?? before.note,
  };
  const existing = get<{ id: number }>(
    ctx.db,
    'SELECT id FROM pay_runs WHERE idem_key = ?',
    idemKey,
  );
  if (existing) return { id: existing.id, replayed: true };
  return prepareRun(ctx, {
    siteId: r.site_id,
    periodEnd: r.period_end,
    options: merged,
    idemKey,
    supersedes: runId,
  });
}

/** Whether anything a prepared run counted has changed since (a correction was confirmed after it was prepared). */
function staleReason(db: Db, runId: number): string | null {
  const rows = all<{ entry_id: number; status: string; minutes: number }>(
    db,
    `SELECT d.entry_id, d.status, d.minutes FROM pay_line_days d JOIN pay_lines l ON l.id = d.line_id WHERE l.run_id = ?`,
    runId,
  );
  if (rows.length === 0) return null;
  const now = new Map(
    effectiveDays(db, { from: '2000-01-01', to: '2999-12-31' })
      .filter((d) => rows.some((r) => r.entry_id === d.entryId))
      .map((d) => [d.entryId, d]),
  );
  for (const r of rows) {
    const cur = now.get(r.entry_id);
    if (!cur || cur.status !== r.status || cur.minutes !== r.minutes)
      return 'A correction was confirmed after this run was prepared. Rebuild it so the new figures are used.';
  }
  return null;
}

/**
 * Approve a prepared run. The approver cannot be the preparer (checked here and by the database), the run must have
 * no blocking exceptions, and it must still match the confirmed days. Approval freezes the run, creates the payslips
 * and the payout list, and posts the labour cost to the journal. Nothing is paid yet.
 */
export function approveRun(ctx: Ctx, runId: number): void {
  requirePerm(ctx, 'run.approve');
  const userId = requireUserId(ctx);
  tx(ctx.db, () => {
    const r = get<{
      id: number;
      site_id: number;
      period_end: string;
      state: string;
      prepared_by: number;
      gross_kes: number;
      adjust_kes: number;
      net_kes: number;
    }>(
      ctx.db,
      'SELECT id, site_id, period_end, state, prepared_by, gross_kes, adjust_kes, net_kes FROM pay_runs WHERE id = ?',
      runId,
    );
    if (!r || r.state === 'reversal') throw notFound('We could not find that run.');
    assertSite(ctx, r.site_id);
    if (r.state !== 'prepared')
      throw conflict(
        r.state === 'approved'
          ? 'That run is already approved.'
          : 'That run was replaced by a newer one.',
        'not_prepared',
      );
    if (r.prepared_by === userId)
      throw forbidden('You prepared this run, so someone else has to approve it.');
    const open = scalar<number>(
      ctx.db,
      `SELECT COUNT(*) FROM run_exceptions WHERE run_id = ? AND severity = 'blocking'`,
      [runId],
      0,
    );
    if (open > 0)
      throw conflict(
        `This run has ${open} open exception${open === 1 ? '' : 's'}. Resolve ${open === 1 ? 'it' : 'them'} first.`,
        'open_exceptions',
      );
    const stale = staleReason(ctx.db, runId);
    if (stale) throw conflict(stale, 'run_stale');
    run(
      ctx.db,
      `UPDATE pay_runs SET state = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND state = 'prepared'`,
      userId,
      ctx.now(),
      runId,
    );
    const lines = all<{ id: number; worker_id: number; net_kes: number; worker_no: string }>(
      ctx.db,
      'SELECT id, worker_id, net_kes, worker_no FROM pay_lines WHERE run_id = ? ORDER BY worker_no',
      runId,
    );
    for (const l of lines) {
      const no = scalar<number>(
        ctx.db,
        `SELECT value + 1 FROM counters WHERE name = 'payslip'`,
        [],
        1,
      );
      run(ctx.db, `UPDATE counters SET value = ? WHERE name = 'payslip'`, no);
      insert(
        ctx.db,
        'INSERT INTO payslips (payslip_no, run_id, line_id, worker_id, created_at) VALUES (?,?,?,?,?)',
        `PS-${String(no).padStart(6, '0')}`,
        runId,
        l.id,
        l.worker_id,
        ctx.now(),
      );
      if (l.net_kes > 0) {
        const phone = get<{ phone_masked: string }>(
          ctx.db,
          'SELECT phone_masked FROM workers WHERE id = ?',
          l.worker_id,
        );
        insert(
          ctx.db,
          'INSERT INTO payouts (run_id, line_id, worker_id, amount_kes, phone_masked, reference, created_at) VALUES (?,?,?,?,?,?,?)',
          runId,
          l.id,
          l.worker_id,
          l.net_kes,
          phone?.phone_masked ?? '',
          `KP-${runId}-${l.worker_no}`,
          ctx.now(),
        );
      }
    }
    const sum = (kind: string) =>
      scalar<number>(
        ctx.db,
        `SELECT COALESCE(SUM(i.amount_kes),0) FROM pay_line_items i JOIN pay_lines l ON l.id = i.line_id WHERE l.run_id = ? AND i.kind = ?`,
        [runId, kind],
        0,
      );
    const statutory = sum('statutory');
    const advances = sum('advance_recovery');
    const other = sum('deduction') + sum('adjustment_minus');
    const journalLines: { account: AccountId; side: 'D' | 'C'; amount: number; siteId: number }[] =
      [
        { account: A.labour, side: 'D', amount: r.gross_kes + r.adjust_kes, siteId: r.site_id },
        { account: A.wages, side: 'C', amount: r.net_kes, siteId: r.site_id },
        { account: A.statutory, side: 'C', amount: statutory, siteId: r.site_id },
        { account: A.advances, side: 'C', amount: advances, siteId: r.site_id },
        { account: A.recoveries, side: 'C', amount: other, siteId: r.site_id },
      ].filter((l) => l.amount > 0) as {
        account: AccountId;
        side: 'D' | 'C';
        amount: number;
        siteId: number;
      }[];
    post(ctx, {
      kind: 'run.approve',
      refType: 'pay_run',
      refId: runId,
      bizDate: r.period_end,
      memo: `Pay run approved for week ending ${r.period_end}`,
      lines: journalLines,
    });
    audit(ctx, 'run.approve', 'pay_run', runId, { netKes: r.net_kes, lines: lines.length });
  });
}

/**
 * Reverse an approved run by a new reversal run. Allowed only before any payout line has been paid, and only when no
 * later correction or dispute has been recorded against its days. After a payment, a mistake is put right with an
 * adjustment in the next run.
 */
export function reverseRun(ctx: Ctx, runId: number, reason: string, idemKey: string): number {
  requirePerm(ctx, 'run.reverse');
  const userId = requireUserId(ctx);
  const prior = get<{ id: number }>(ctx.db, 'SELECT id FROM pay_runs WHERE idem_key = ?', idemKey);
  if (prior) return prior.id;
  if (reason.trim().length < 3) throw unprocessable('Give a reason for the reversal.', 'reason');
  return tx(ctx.db, () => {
    const r = get<{
      id: number;
      site_id: number;
      period_start: string;
      period_end: string;
      state: string;
      gross_kes: number;
      adjust_kes: number;
      deductions_kes: number;
      net_kes: number;
      line_count: number;
      rules: string;
    }>(ctx.db, 'SELECT * FROM pay_runs WHERE id = ?', runId);
    if (!r || r.state === 'reversal') throw notFound('We could not find that run.');
    assertSite(ctx, r.site_id);
    if (r.state !== 'approved')
      throw conflict('Only an approved run can be reversed.', 'not_approved');
    const paid = scalar<number>(
      ctx.db,
      `SELECT COUNT(*) FROM payout_attempts a JOIN payouts p ON p.id = a.payout_id WHERE p.run_id = ? AND a.outcome = 'paid'`,
      [runId],
      0,
    );
    if (paid > 0)
      throw conflict(
        'A line in this run has already been paid (simulated), so it cannot be reversed. Put it right with an adjustment in the next run.',
        'already_paid',
      );
    const later = scalar<number>(
      ctx.db,
      `SELECT COUNT(*) FROM adjustments a JOIN pay_line_days d ON d.entry_id = a.entry_id JOIN pay_lines l ON l.id = d.line_id WHERE l.run_id = ?`,
      [runId],
      0,
    );
    if (later > 0)
      throw conflict(
        'A correction has been recorded against days in this run, so it cannot be reversed. Carry the correction in the next run instead.',
        'has_adjustments',
      );
    const id = insert(
      ctx.db,
      `INSERT INTO pay_runs (site_id, period_start, period_end, kind, version, state, reverses_run_id, reason, prepared_by, prepared_at, options, rules,
                             gross_kes, adjust_kes, deductions_kes, net_kes, line_count, idem_key)
       VALUES (?,?,?,'reversal',1,'reversal',?,?,?,?,'{}',?,?,?,?,?,?,?)`,
      r.site_id,
      r.period_start,
      r.period_end,
      runId,
      reason.trim().slice(0, 300),
      userId,
      ctx.now(),
      r.rules,
      r.gross_kes,
      r.adjust_kes,
      r.deductions_kes,
      r.net_kes,
      r.line_count,
      idemKey,
    );
    run(
      ctx.db,
      `UPDATE pay_runs SET state = 'reversed' WHERE id = ? AND state = 'approved'`,
      runId,
    );
    const entry = get<{ id: number }>(
      ctx.db,
      `SELECT id FROM journal_entries WHERE kind = 'run.approve' AND ref_id = ? ORDER BY id LIMIT 1`,
      String(runId),
    );
    if (entry)
      reverse(
        ctx,
        entry.id,
        nairobiDate(ctx.now()),
        `Run ${runId} reversed: ${reason.trim().slice(0, 100)}`,
      );
    audit(ctx, 'run.reverse', 'pay_run', runId, {
      reversalRunId: id,
      reason: reason.trim().slice(0, 200),
    });
    return id;
  });
}

export interface RunLineView {
  id: number;
  workerId: number;
  workerNo: string;
  firstName: string;
  roleName: string;
  regularMinutes: number;
  overtimeMinutes: number;
  grossKes: number;
  adjustKes: number;
  deductionsKes: number;
  netKes: number;
  carriedKes: number;
  items: (Item & { id: number })[];
  days: {
    date: string;
    status: string;
    minutes: number;
    rateKes: number;
    baseKes: number;
    overtimeKes: number;
  }[];
  payout: PayoutView | null;
  payslipId: number | null;
  acknowledgedAt: number | null;
}

export interface PayoutView {
  id: number;
  reference: string;
  amountKes: number;
  phoneMasked: string;
  /** 'queued' until a payout is run; then the last attempt's outcome. */
  status: 'queued' | 'paid' | 'rejected';
  reasonCode: string;
  reason: string;
  attempts: number;
  simRef: string;
}

export interface ExceptionView {
  id: number;
  kind: string;
  severity: 'blocking' | 'info';
  workerId: number | null;
  date: string | null;
  amountKes: number | null;
  detail: string;
  refType: string | null;
  refId: number | null;
}

export interface RunView {
  run: {
    id: number;
    siteId: number;
    siteName: string;
    periodStart: string;
    periodEnd: string;
    kind: 'regular' | 'reversal';
    version: number;
    state: 'prepared' | 'approved' | 'superseded' | 'reversed' | 'reversal';
    grossKes: number;
    adjustKes: number;
    deductionsKes: number;
    netKes: number;
    lineCount: number;
    preparedBy: string;
    preparedAt: number;
    approvedBy: string | null;
    approvedAt: number | null;
    options: RunOptions;
    reason: string;
    supersedesRunId: number | null;
    reversesRunId: number | null;
    reversedByRunId: number | null;
    supersededByRunId: number | null;
  };
  lines: RunLineView[];
  exceptions: ExceptionView[];
  /** Whether this person could approve it now: right role, not the preparer, no blocking exception, state prepared. */
  canApprove: boolean;
  approveBlockedBy: string | null;
  stale: string | null;
}

export function payoutRows(db: Db, runId: number): Map<number, PayoutView> {
  const rows = all<{
    id: number;
    line_id: number;
    reference: string;
    amount_kes: number;
    phone_masked: string;
    attempts: number;
    outcome: 'paid' | 'rejected' | null;
    reason_code: string | null;
    reason: string | null;
    sim_ref: string | null;
  }>(
    db,
    `SELECT p.id, p.line_id, p.reference, p.amount_kes, p.phone_masked,
            (SELECT COUNT(*) FROM payout_attempts a WHERE a.payout_id = p.id) AS attempts,
            (SELECT a.outcome FROM payout_attempts a WHERE a.payout_id = p.id ORDER BY a.attempt_no DESC LIMIT 1) AS outcome,
            (SELECT a.reason_code FROM payout_attempts a WHERE a.payout_id = p.id ORDER BY a.attempt_no DESC LIMIT 1) AS reason_code,
            (SELECT a.reason FROM payout_attempts a WHERE a.payout_id = p.id ORDER BY a.attempt_no DESC LIMIT 1) AS reason,
            (SELECT a.sim_ref FROM payout_attempts a WHERE a.payout_id = p.id ORDER BY a.attempt_no DESC LIMIT 1) AS sim_ref
       FROM payouts p WHERE p.run_id = ?`,
    runId,
  );
  return new Map(
    rows.map((r) => [
      r.line_id,
      {
        id: r.id,
        reference: r.reference,
        amountKes: r.amount_kes,
        phoneMasked: r.phone_masked,
        status: r.outcome ?? 'queued',
        reasonCode: r.reason_code ?? '',
        reason: r.reason ?? '',
        attempts: r.attempts,
        simRef: r.sim_ref ?? '',
      },
    ]),
  );
}

export function runView(ctx: Ctx, runId: number): RunView {
  requirePerm(ctx, 'data.view');
  const r = get<{
    id: number;
    site_id: number;
    site_name: string;
    period_start: string;
    period_end: string;
    kind: 'regular' | 'reversal';
    version: number;
    state: RunView['run']['state'];
    gross_kes: number;
    adjust_kes: number;
    deductions_kes: number;
    net_kes: number;
    line_count: number;
    prep_name: string;
    prepared_by: number;
    prepared_at: number;
    appr_name: string | null;
    approved_at: number | null;
    options: string;
    reason: string;
    supersedes_run_id: number | null;
    reverses_run_id: number | null;
  }>(
    ctx.db,
    `SELECT r.id, r.site_id, si.name AS site_name, r.period_start, r.period_end, r.kind, r.version, r.state, r.gross_kes, r.adjust_kes, r.deductions_kes,
            r.net_kes, r.line_count, u.name AS prep_name, r.prepared_by, r.prepared_at, a.name AS appr_name, r.approved_at, r.options, r.reason,
            r.supersedes_run_id, r.reverses_run_id
       FROM pay_runs r JOIN sites si ON si.id = r.site_id JOIN users u ON u.id = r.prepared_by LEFT JOIN users a ON a.id = r.approved_by WHERE r.id = ?`,
    runId,
  );
  if (!r) throw notFound('We could not find that run.');
  const payouts = payoutRows(ctx.db, runId);
  const lines = all<{
    id: number;
    worker_id: number;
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
    slip_id: number | null;
    ack_at: number | null;
  }>(
    ctx.db,
    `SELECT l.id, l.worker_id, l.worker_no, l.first_name, l.role_name, l.regular_minutes, l.overtime_minutes, l.gross_kes, l.adjust_kes,
            l.deductions_kes, l.net_kes, l.carried_kes, p.id AS slip_id, k.at AS ack_at
       FROM pay_lines l LEFT JOIN payslips p ON p.line_id = l.id LEFT JOIN acknowledgements k ON k.payslip_id = p.id
      WHERE l.run_id = ? ORDER BY l.worker_no`,
    runId,
  ).map((l): RunLineView => ({
    id: l.id,
    workerId: l.worker_id,
    workerNo: l.worker_no,
    firstName: l.first_name,
    roleName: l.role_name,
    regularMinutes: l.regular_minutes,
    overtimeMinutes: l.overtime_minutes,
    grossKes: l.gross_kes,
    adjustKes: l.adjust_kes,
    deductionsKes: l.deductions_kes,
    netKes: l.net_kes,
    carriedKes: l.carried_kes,
    items: all<{
      id: number;
      kind: Item['kind'];
      label: string;
      amount_kes: number;
      ref_type: Item['refType'] | null;
      ref_id: number | null;
    }>(
      ctx.db,
      'SELECT id, kind, label, amount_kes, ref_type, ref_id FROM pay_line_items WHERE line_id = ? ORDER BY id',
      l.id,
    ).map((i) => ({
      id: i.id,
      kind: i.kind,
      label: i.label,
      amountKes: i.amount_kes,
      ...(i.ref_type ? { refType: i.ref_type } : {}),
      ...(i.ref_id ? { refId: i.ref_id } : {}),
    })),
    days: all<{
      date: string;
      status: string;
      minutes: number;
      rate_kes: number;
      base_kes: number;
      overtime_kes: number;
    }>(
      ctx.db,
      'SELECT date, status, minutes, rate_kes, base_kes, overtime_kes FROM pay_line_days WHERE line_id = ? ORDER BY date',
      l.id,
    ).map((d) => ({
      date: d.date,
      status: d.status,
      minutes: d.minutes,
      rateKes: d.rate_kes,
      baseKes: d.base_kes,
      overtimeKes: d.overtime_kes,
    })),
    payout: payouts.get(l.id) ?? null,
    payslipId: l.slip_id,
    acknowledgedAt: l.ack_at,
  }));
  const exceptions = all<{
    id: number;
    kind: string;
    severity: 'blocking' | 'info';
    worker_id: number | null;
    date: string | null;
    amount_kes: number | null;
    detail: string;
    ref_type: string | null;
    ref_id: number | null;
  }>(
    ctx.db,
    'SELECT id, kind, severity, worker_id, date, amount_kes, detail, ref_type, ref_id FROM run_exceptions WHERE run_id = ? ORDER BY severity, id',
    runId,
  ).map((e) => ({
    id: e.id,
    kind: e.kind,
    severity: e.severity,
    workerId: e.worker_id,
    date: e.date,
    amountKes: e.amount_kes,
    detail: e.detail,
    refType: e.ref_type,
    refId: e.ref_id,
  }));
  const blocking = exceptions.filter((e) => e.severity === 'blocking').length;
  const stale = r.state === 'prepared' ? staleReason(ctx.db, runId) : null;
  let approveBlockedBy: string | null = null;
  if (r.state !== 'prepared') approveBlockedBy = null;
  else if (r.prepared_by === ctx.actor.id)
    approveBlockedBy = 'You prepared this run, so someone else has to approve it.';
  else if (blocking > 0)
    approveBlockedBy = `${blocking} open exception${blocking === 1 ? '' : 's'} must be resolved first.`;
  else if (stale) approveBlockedBy = stale;
  return {
    run: {
      id: r.id,
      siteId: r.site_id,
      siteName: r.site_name,
      periodStart: r.period_start,
      periodEnd: r.period_end,
      kind: r.kind,
      version: r.version,
      state: r.state,
      grossKes: r.gross_kes,
      adjustKes: r.adjust_kes,
      deductionsKes: r.deductions_kes,
      netKes: r.net_kes,
      lineCount: r.line_count,
      preparedBy: r.prep_name,
      preparedAt: r.prepared_at,
      approvedBy: r.appr_name,
      approvedAt: r.approved_at,
      options: parseOptions(r.options),
      reason: r.reason,
      supersedesRunId: r.supersedes_run_id,
      reversesRunId: r.reverses_run_id,
      reversedByRunId:
        get<{ id: number }>(ctx.db, 'SELECT id FROM pay_runs WHERE reverses_run_id = ?', r.id)
          ?.id ?? null,
      supersededByRunId:
        get<{ id: number }>(ctx.db, 'SELECT id FROM pay_runs WHERE supersedes_run_id = ?', r.id)
          ?.id ?? null,
    },
    lines,
    exceptions,
    canApprove:
      r.state === 'prepared' &&
      ['accountant', 'manager'].includes(ctx.actor.role) &&
      approveBlockedBy === null,
    approveBlockedBy,
    stale,
  };
}

export interface RunSummary {
  id: number;
  siteId: number;
  siteName: string;
  periodEnd: string;
  kind: 'regular' | 'reversal';
  version: number;
  state: RunView['run']['state'];
  netKes: number;
  lineCount: number;
  blocking: number;
  preparedBy: string;
  approvedBy: string | null;
  paid: number;
  rejected: number;
  queued: number;
}

export function listRuns(ctx: Ctx): RunSummary[] {
  requirePerm(ctx, 'data.view');
  return all<{
    id: number;
    site_id: number;
    site_name: string;
    period_end: string;
    kind: 'regular' | 'reversal';
    version: number;
    state: RunView['run']['state'];
    net_kes: number;
    line_count: number;
    blocking: number;
    prep_name: string;
    appr_name: string | null;
  }>(
    ctx.db,
    `SELECT r.id, r.site_id, si.name AS site_name, r.period_end, r.kind, r.version, r.state, r.net_kes, r.line_count,
            (SELECT COUNT(*) FROM run_exceptions x WHERE x.run_id = r.id AND x.severity = 'blocking') AS blocking,
            u.name AS prep_name, a.name AS appr_name
       FROM pay_runs r JOIN sites si ON si.id = r.site_id JOIN users u ON u.id = r.prepared_by LEFT JOIN users a ON a.id = r.approved_by
      ORDER BY r.period_end DESC, r.id DESC LIMIT 60`,
  ).map((r) => {
    const payouts = [...payoutRows(ctx.db, r.id).values()];
    return {
      id: r.id,
      siteId: r.site_id,
      siteName: r.site_name,
      periodEnd: r.period_end,
      kind: r.kind,
      version: r.version,
      state: r.state,
      netKes: r.net_kes,
      lineCount: r.line_count,
      blocking: r.blocking,
      preparedBy: r.prep_name,
      approvedBy: r.appr_name,
      paid: payouts.filter((p) => p.status === 'paid').length,
      rejected: payouts.filter((p) => p.status === 'rejected').length,
      queued: payouts.filter((p) => p.status === 'queued').length,
    };
  });
}

export interface PeriodRow {
  siteId: number;
  siteName: string;
  periodStart: string;
  periodEnd: string;
  runId: number | null;
  state: 'none' | 'prepared' | 'approved';
  confirmedDays: number;
  waitingRolls: number;
}

/** The last pay weeks that have ended, for each site, with whether a run exists and what is still waiting. */
export function periodsView(ctx: Ctx, weeks = 4): PeriodRow[] {
  requirePerm(ctx, 'run.prepare');
  const settings = loadSettings(ctx.db);
  const today = nairobiDate(ctx.now());
  let end = today;
  while (!isPayDay(end, settings.payDow)) end = addDays(end, -1);
  const sites = all<{ id: number; name: string }>(
    ctx.db,
    'SELECT id, name FROM sites WHERE active = 1 ORDER BY id',
  );
  const out: PeriodRow[] = [];
  for (let i = 0; i < weeks; i += 1) {
    const periodEnd = addDays(end, -7 * i);
    const periodStart = addDays(periodEnd, -6);
    for (const s of sites) {
      const live = get<{ id: number; state: 'prepared' | 'approved' }>(
        ctx.db,
        `SELECT id, state FROM pay_runs WHERE site_id = ? AND period_end = ? AND kind = 'regular' AND state IN ${LIVE}`,
        s.id,
        periodEnd,
      );
      out.push({
        siteId: s.id,
        siteName: s.name,
        periodStart,
        periodEnd,
        runId: live?.id ?? null,
        state: live?.state ?? 'none',
        confirmedDays: scalar<number>(
          ctx.db,
          `SELECT COUNT(*) FROM attendance_entries e JOIN muster_submissions m ON m.id = e.submission_id AND m.status = 'confirmed' WHERE e.site_id = ? AND e.date BETWEEN ? AND ? AND e.status != 'absent'`,
          [s.id, periodStart, periodEnd],
          0,
        ),
        waitingRolls: scalar<number>(
          ctx.db,
          `SELECT COUNT(*) FROM muster_submissions WHERE site_id = ? AND date BETWEEN ? AND ? AND status = 'submitted'`,
          [s.id, periodStart, periodEnd],
          0,
        ),
      });
    }
  }
  return out;
}
