import { A } from '../../shared/accounts.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, scalar, tx } from '../db/core.ts';
import { conflict, notFound } from '../lib/errors.ts';
import { simulateTransfer } from '../payout/simulator.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { post } from './journal.ts';
import { assertSite, requireUserId } from './scope.ts';

interface PayoutRow {
  id: number;
  run_id: number;
  worker_id: number;
  amount_kes: number;
  phone_masked: string;
  reference: string;
}

function attemptOne(
  ctx: Ctx,
  p: PayoutRow,
  phoneMasked: string,
  userId: number,
): 'paid' | 'rejected' {
  const attempt =
    scalar<number>(
      ctx.db,
      'SELECT COALESCE(MAX(attempt_no),0) FROM payout_attempts WHERE payout_id = ?',
      [p.id],
      0,
    ) + 1;
  const result = simulateTransfer({
    payoutId: p.id,
    attempt,
    amountKes: p.amount_kes,
    phoneMasked,
  });
  insert(
    ctx.db,
    `INSERT INTO payout_attempts (payout_id, attempt_no, outcome, reason_code, reason, sim_ref, phone_masked, at, by_user) VALUES (?,?,?,?,?,?,?,?,?)`,
    p.id,
    attempt,
    result.outcome,
    result.reasonCode,
    result.reason,
    result.simRef,
    phoneMasked,
    ctx.now(),
    userId,
  );
  if (result.outcome === 'paid') {
    const run = get<{ site_id: number; period_end: string }>(
      ctx.db,
      'SELECT site_id, period_end FROM pay_runs WHERE id = ?',
      p.run_id,
    );
    post(ctx, {
      kind: 'payout',
      refType: 'payout',
      refId: p.id,
      bizDate: nairobiDate(ctx.now()),
      memo: `Simulated payout ${p.reference}`,
      lines: [
        {
          account: A.wages,
          side: 'D',
          amount: p.amount_kes,
          workerId: p.worker_id,
          siteId: run?.site_id ?? null,
        },
        {
          account: A.cash,
          side: 'C',
          amount: p.amount_kes,
          workerId: p.worker_id,
          siteId: run?.site_id ?? null,
        },
      ],
    });
  }
  return result.outcome;
}

/**
 * Run the simulated payout for an approved run: every line not yet attempted gets one attempt. A line already paid
 * or already rejected is left alone, so running it twice does nothing the second time. A rejected line waits in the
 * exceptions queue for a person to fix the number and retry it.
 */
export function runPayouts(
  ctx: Ctx,
  runId: number,
): { paid: number; rejected: number; skipped: number } {
  requirePerm(ctx, 'payout.run');
  const userId = requireUserId(ctx);
  return tx(ctx.db, () => {
    const r = get<{ site_id: number; state: string }>(
      ctx.db,
      'SELECT site_id, state FROM pay_runs WHERE id = ?',
      runId,
    );
    if (!r) throw notFound('We could not find that run.');
    assertSite(ctx, r.site_id);
    if (r.state !== 'approved')
      throw conflict('Only an approved run can be paid out.', 'not_approved');
    const rows = all<PayoutRow & { attempts: number }>(
      ctx.db,
      `SELECT p.id, p.run_id, p.worker_id, p.amount_kes, p.phone_masked, p.reference,
              (SELECT COUNT(*) FROM payout_attempts a WHERE a.payout_id = p.id) AS attempts
         FROM payouts p WHERE p.run_id = ? ORDER BY p.reference`,
      runId,
    );
    let paid = 0;
    let rejected = 0;
    let skipped = 0;
    for (const p of rows) {
      if (p.attempts > 0) {
        skipped += 1;
        continue;
      }
      const phone = get<{ phone_masked: string }>(
        ctx.db,
        'SELECT phone_masked FROM workers WHERE id = ?',
        p.worker_id,
      );
      if (attemptOne(ctx, p, phone?.phone_masked ?? p.phone_masked, userId) === 'paid') paid += 1;
      else rejected += 1;
    }
    audit(ctx, 'payout.run', 'pay_run', runId, { paid, rejected, skipped });
    return { paid, rejected, skipped };
  });
}

/** Try a rejected line again, with the worker's current number. A line that is paid cannot be tried again. */
export function retryPayout(ctx: Ctx, payoutId: number): 'paid' | 'rejected' {
  requirePerm(ctx, 'payout.run');
  const userId = requireUserId(ctx);
  return tx(ctx.db, () => {
    const p = get<PayoutRow & { site_id: number; state: string }>(
      ctx.db,
      `SELECT p.id, p.run_id, p.worker_id, p.amount_kes, p.phone_masked, p.reference, r.site_id, r.state
         FROM payouts p JOIN pay_runs r ON r.id = p.run_id WHERE p.id = ?`,
      payoutId,
    );
    if (!p) throw notFound('We could not find that payout line.');
    assertSite(ctx, p.site_id);
    if (p.state !== 'approved')
      throw conflict('Only an approved run can be paid out.', 'not_approved');
    const last = get<{ outcome: string }>(
      ctx.db,
      'SELECT outcome FROM payout_attempts WHERE payout_id = ? ORDER BY attempt_no DESC LIMIT 1',
      payoutId,
    );
    if (!last)
      throw conflict('This line has not been tried yet. Run the payout first.', 'not_attempted');
    if (last.outcome === 'paid')
      throw conflict('This line was already paid (simulated).', 'already_paid');
    const phone = get<{ phone_masked: string }>(
      ctx.db,
      'SELECT phone_masked FROM workers WHERE id = ?',
      p.worker_id,
    );
    const outcome = attemptOne(ctx, p, phone?.phone_masked ?? p.phone_masked, userId);
    audit(ctx, 'payout.retry', 'payout', payoutId, { outcome });
    return outcome;
  });
}

export interface PayoutException {
  payoutId: number;
  runId: number;
  siteName: string;
  periodEnd: string;
  reference: string;
  workerId: number;
  workerNo: string;
  firstName: string;
  amountKes: number;
  phoneMasked: string;
  reasonCode: string;
  reason: string;
  attempts: number;
}

/** Lines whose last attempt was rejected: the payout exceptions queue. */
export function payoutExceptions(ctx: Ctx): PayoutException[] {
  requirePerm(ctx, 'data.view');
  return all<{
    id: number;
    run_id: number;
    site_name: string;
    period_end: string;
    reference: string;
    worker_id: number;
    worker_no: string;
    first_name: string;
    amount_kes: number;
    phone_masked: string;
    reason_code: string;
    reason: string;
    attempts: number;
  }>(
    ctx.db,
    `SELECT p.id, p.run_id, si.name AS site_name, r.period_end, p.reference, p.worker_id, w.worker_no, w.first_name, p.amount_kes,
            a.phone_masked, a.reason_code, a.reason, (SELECT COUNT(*) FROM payout_attempts x WHERE x.payout_id = p.id) AS attempts
       FROM payouts p JOIN pay_runs r ON r.id = p.run_id AND r.state = 'approved' JOIN sites si ON si.id = r.site_id JOIN workers w ON w.id = p.worker_id
       JOIN payout_attempts a ON a.payout_id = p.id AND a.attempt_no = (SELECT MAX(attempt_no) FROM payout_attempts y WHERE y.payout_id = p.id)
      WHERE a.outcome = 'rejected' ORDER BY r.period_end DESC, p.reference`,
  ).map((r) => ({
    payoutId: r.id,
    runId: r.run_id,
    siteName: r.site_name,
    periodEnd: r.period_end,
    reference: r.reference,
    workerId: r.worker_id,
    workerNo: r.worker_no,
    firstName: r.first_name,
    amountKes: r.amount_kes,
    phoneMasked: r.phone_masked,
    reasonCode: r.reason_code,
    reason: r.reason,
    attempts: r.attempts,
  }));
}

const csvCell = (v: string | number): string => {
  const s = String(v);
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * The payout list in a generic bulk-payment layout (one row per worker). It holds the masked number only, so it is
 * a demonstration of the layout; a real file would need full numbers, held encrypted and handled under the employer's
 * data-protection duties. Cells that start with a formula character are neutralised.
 */
export function payoutFile(ctx: Ctx, runId: number): { filename: string; csv: string } {
  requirePerm(ctx, 'run.approve');
  const r = get<{ site_id: number; state: string; period_end: string; site_name: string }>(
    ctx.db,
    'SELECT r.site_id, r.state, r.period_end, si.name AS site_name FROM pay_runs r JOIN sites si ON si.id = r.site_id WHERE r.id = ?',
    runId,
  );
  if (!r) throw notFound('We could not find that run.');
  assertSite(ctx, r.site_id);
  if (r.state !== 'approved')
    throw conflict('Only an approved run has a payout file.', 'not_approved');
  const rows = all<{
    reference: string;
    worker_no: string;
    first_name: string;
    phone_masked: string;
    amount_kes: number;
  }>(
    ctx.db,
    `SELECT p.reference, w.worker_no, w.first_name, p.phone_masked, p.amount_kes FROM payouts p JOIN workers w ON w.id = p.worker_id WHERE p.run_id = ? ORDER BY w.worker_no`,
    runId,
  );
  const head = 'reference,worker_no,first_name,phone_masked,amount_kes,currency,narrative';
  const body = rows.map((x) =>
    [
      x.reference,
      x.worker_no,
      x.first_name,
      x.phone_masked,
      x.amount_kes,
      'KES',
      `Wages week ending ${r.period_end}`,
    ]
      .map(csvCell)
      .join(','),
  );
  audit(ctx, 'payout.file', 'pay_run', runId, { rows: rows.length });
  return {
    filename: `payout-${r.period_end}-run-${runId}.csv`,
    csv: [head, ...body].join('\n') + '\n',
  };
}
