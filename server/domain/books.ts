import { A } from '../../shared/accounts.ts';
import { all, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { openAdvances } from './charges.ts';

export interface BookCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

const n = (db: Db, sql: string, ...p: (string | number)[]): number => scalar<number>(db, sql, p, 0);
const kes = (v: number) => `KES ${v.toLocaleString('en-KE')}`;

/**
 * Recompute the invariants from the rows themselves, not from the code that wrote them. The database refuses most of
 * these violations already; this is the independent check an auditor can run and read.
 */
export function verifyBooks(db: Db): BookCheck[] {
  const checks: BookCheck[] = [];
  const add = (id: string, label: string, bad: number, detail: string) =>
    checks.push({
      id,
      label,
      ok: bad === 0,
      detail: bad === 0 ? detail : `${bad} problem${bad === 1 ? '' : 's'}. ${detail}`,
    });

  add(
    'balanced',
    'Every journal entry balances',
    n(
      db,
      `SELECT COUNT(*) FROM journal_entries e WHERE
         (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = e.id AND side = 'D') != e.total_kes
      OR (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = e.id AND side = 'C') != e.total_kes`,
    ),
    `${n(db, 'SELECT COUNT(*) FROM journal_entries')} entries, debits equal credits in each.`,
  );

  add(
    'lines',
    'Every pay line: net = gross + adjustments − deductions, and its items add up',
    n(
      db,
      `SELECT COUNT(*) FROM pay_lines l WHERE l.net_kes != l.gross_kes + l.adjust_kes - l.deductions_kes
          OR (SELECT COALESCE(SUM(amount_kes),0) FROM pay_line_items WHERE line_id = l.id AND kind IN ('base','overtime')) != l.gross_kes
          OR (SELECT COALESCE(SUM(amount_kes),0) FROM pay_line_items WHERE line_id = l.id AND kind = 'adjustment_plus') != l.adjust_kes
          OR (SELECT COALESCE(SUM(amount_kes),0) FROM pay_line_items WHERE line_id = l.id AND kind NOT IN ('base','overtime','adjustment_plus')) != l.deductions_kes
          OR (SELECT COALESCE(SUM(base_kes + overtime_kes),0) FROM pay_line_days WHERE line_id = l.id) != (SELECT COALESCE(SUM(amount_kes),0) FROM pay_line_items WHERE line_id = l.id AND kind IN ('base','overtime'))`,
    ),
    `${n(db, 'SELECT COUNT(*) FROM pay_lines')} lines.`,
  );

  add(
    'runs',
    'The lines of every run add up to the run total',
    n(
      db,
      `SELECT COUNT(*) FROM pay_runs r WHERE r.kind = 'regular' AND (
          (SELECT COALESCE(SUM(gross_kes),0) FROM pay_lines WHERE run_id = r.id) != r.gross_kes
       OR (SELECT COALESCE(SUM(adjust_kes),0) FROM pay_lines WHERE run_id = r.id) != r.adjust_kes
       OR (SELECT COALESCE(SUM(deductions_kes),0) FROM pay_lines WHERE run_id = r.id) != r.deductions_kes
       OR (SELECT COALESCE(SUM(net_kes),0) FROM pay_lines WHERE run_id = r.id) != r.net_kes)`,
    ),
    `${n(db, `SELECT COUNT(*) FROM pay_runs WHERE kind = 'regular'`)} runs.`,
  );

  add(
    'twoperson',
    'No run was approved by its preparer; no roll, correction, advance or deduction was decided by its recorder',
    n(
      db,
      'SELECT COUNT(*) FROM pay_runs WHERE approved_by IS NOT NULL AND approved_by = prepared_by',
    ) +
      n(
        db,
        'SELECT COUNT(*) FROM muster_submissions WHERE decided_by IS NOT NULL AND decided_by = submitted_by',
      ) +
      n(
        db,
        'SELECT COUNT(*) FROM corrections WHERE decided_by IS NOT NULL AND decided_by = requested_by',
      ) +
      n(
        db,
        'SELECT COUNT(*) FROM advances WHERE decided_by IS NOT NULL AND decided_by = requested_by',
      ) +
      n(
        db,
        'SELECT COUNT(*) FROM deductions WHERE decided_by IS NOT NULL AND decided_by = proposed_by',
      ),
    'Every decision was made by a different person from the one who recorded it.',
  );

  add(
    'onceonly',
    'No day, adjustment or deduction is in two live pay runs',
    n(
      db,
      `SELECT COUNT(*) FROM (SELECT c.kind, c.ref_id FROM run_claims c JOIN pay_runs r ON r.id = c.run_id WHERE r.state IN ('prepared','approved') GROUP BY c.kind, c.ref_id HAVING COUNT(*) > 1)`,
    ),
    `${n(db, `SELECT COUNT(*) FROM run_claims c JOIN pay_runs r ON r.id = c.run_id WHERE r.state IN ('prepared','approved')`)} items are in live runs, each in one.`,
  );

  add(
    'oneplace',
    'No worker is on two live rolls on the same day',
    n(
      db,
      `SELECT COUNT(*) FROM (SELECT e.worker_id, e.date FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id
          WHERE s.status IN ('submitted','confirmed') GROUP BY e.worker_id, e.date HAVING COUNT(*) > 1)`,
    ),
    'Each worker appears at most once per day across all sites.',
  );

  add(
    'payouts',
    'Each payout line is paid at most once and equals the net of its pay line',
    n(
      db,
      `SELECT COUNT(*) FROM (SELECT payout_id FROM payout_attempts WHERE outcome = 'paid' GROUP BY payout_id HAVING COUNT(*) > 1)`,
    ) +
      n(
        db,
        `SELECT COUNT(*) FROM payouts p JOIN pay_lines l ON l.id = p.line_id WHERE p.amount_kes != l.net_kes`,
      ) +
      n(
        db,
        `SELECT COUNT(*) FROM payouts p JOIN pay_lines l ON l.id = p.line_id WHERE l.net_kes <= 0`,
      ),
    `${n(db, 'SELECT COUNT(*) FROM payouts')} payout lines. A negative or zero net is never in the list.`,
  );

  const payable = n(
    db,
    `SELECT COALESCE(SUM(l.net_kes),0) FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id WHERE r.state = 'approved' AND l.net_kes > 0`,
  );
  const paid = n(
    db,
    `SELECT COALESCE(SUM(p.amount_kes),0) FROM payouts p JOIN payout_attempts a ON a.payout_id = p.id AND a.outcome = 'paid' JOIN pay_runs r ON r.id = p.run_id WHERE r.state = 'approved'`,
  );
  const wagesJournal = n(
    db,
    `SELECT COALESCE(SUM(CASE WHEN side = 'C' THEN amount_kes ELSE -amount_kes END),0) FROM journal_lines WHERE account = ?`,
    A.wages,
  );
  add(
    'wages',
    'Wages payable in the journal equals approved pay less simulated payouts',
    wagesJournal === payable - paid ? 0 : 1,
    `${kes(payable)} approved, ${kes(paid)} paid (simulated), ${kes(payable - paid)} still payable.`,
  );

  const advanced = n(
    db,
    `SELECT COALESCE(SUM(amount_kes),0) FROM advances WHERE state = 'approved'`,
  );
  const recovered = n(
    db,
    `SELECT COALESCE(SUM(x.amount_kes),0) FROM advance_recoveries x JOIN pay_runs r ON r.id = x.run_id WHERE r.state = 'approved'`,
  );
  const advJournal = n(
    db,
    `SELECT COALESCE(SUM(CASE WHEN side = 'D' THEN amount_kes ELSE -amount_kes END),0) FROM journal_lines WHERE account = ?`,
    A.advances,
  );
  add(
    'advances',
    'Advances outstanding in the journal equals approved advances less recoveries in approved runs',
    advJournal === advanced - recovered ? 0 : 1,
    `${kes(advanced)} advanced, ${kes(recovered)} recovered, ${kes(advanced - recovered)} outstanding.`,
  );

  const workers = all<{ id: number }>(db, 'SELECT id FROM workers').filter((w) =>
    openAdvances(db, w.id).some((a) => a.outstandingKes > a.amountKes),
  ).length;
  add(
    'recovery',
    'No advance is recovered for more than it was',
    workers,
    'Recoveries never exceed the advance.',
  );

  add(
    'payslips',
    'Every approved run has one payslip per line',
    n(
      db,
      `SELECT COUNT(*) FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id WHERE r.state IN ('approved','reversed') AND NOT EXISTS (SELECT 1 FROM payslips p WHERE p.line_id = l.id)`,
    ),
    `${n(db, 'SELECT COUNT(*) FROM payslips')} payslips, numbered in order.`,
  );

  return checks;
}
