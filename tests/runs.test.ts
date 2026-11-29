import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { all, get } from '../server/db/core.ts';
import { decideCorrection, requestCorrection } from '../server/domain/attendance.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { decideDeduction, proposeDeduction } from '../server/domain/charges.ts';
import { decideMuster } from '../server/domain/muster.ts';
import { retryPayout, runPayouts } from '../server/domain/payouts.ts';
import {
  approveRun,
  periodsView,
  prepareRun,
  rebuildRun,
  reverseRun,
  runView,
} from '../server/domain/runs.ts';
import { HttpError } from '../server/lib/errors.ts';
import { dayPay, DEFAULT_RULES } from '../shared/pay.ts';
import { key, openWorld, WEEK, WEEK_END, type Marks, type World } from './helpers.ts';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return e.code;
    throw e;
  }
  return undefined;
};

/** Mon to Fri 23 to 27 Nov at site A: Kamau (KES 1,000) five full days; Achieng (KES 700) four full days and one ten-hour day. */
async function standardWeek(): Promise<World> {
  const w = await openWorld();
  for (const d of ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'])
    w.day('a', d, { m1: 'present', h1: d === '2026-11-27' ? ['present', 600] : 'present' });
  return w;
}

const prepare = (
  w: World,
  who: 'accountant' | 'accountant2' | 'manager' = 'accountant',
  options = {},
) => prepareRun(w.as(who), { siteId: w.siteA, periodEnd: WEEK_END, idemKey: key('run'), options });

describe('pay run: preparing', () => {
  it('works out every worker from the confirmed days, with exact figures', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    const v = runView(w.as('accountant'), id);
    assert.equal(v.run.state, 'prepared');
    assert.equal(v.run.periodStart, '2026-11-21');
    assert.equal(v.lines.length, 2);
    const kamau = v.lines.find((l) => l.firstName === 'Kamau');
    const achieng = v.lines.find((l) => l.firstName === 'Achieng');
    // Kamau: 5 x 1,000 = 5,000. Example lines: 6 % = 300, 2.75 % = 137.5 -> 138, 1.5 % = 75.
    assert.deepEqual([kamau?.grossKes, kamau?.deductionsKes, kamau?.netKes], [5000, 513, 4487]);
    // Achieng: 4 x 700 + (700 + 120 min at 1.5 = 262.5 -> 263) = 3,763.
    assert.equal(dayPay(700, 600, DEFAULT_RULES).totalKes, 963);
    assert.deepEqual([achieng?.grossKes, achieng?.netKes], [3763, 3763 - 226 - 103 - 56]);
    assert.equal(achieng?.overtimeMinutes, 120);
    assert.deepEqual(
      achieng?.items.filter((i) => i.kind === 'overtime').map((i) => i.amountKes),
      [263],
    );
    assert.equal(v.run.grossKes, 5000 + 3763);
    assert.equal(
      v.run.netKes,
      v.lines.reduce((s, l) => s + l.netKes, 0),
    );
    assert.equal(v.exceptions.filter((e) => e.severity === 'blocking').length, 0);
    assert.equal(
      verifyBooks(w.db).every((c) => c.ok),
      true,
    );
  });

  it('the same idempotency key prepares one run', async () => {
    const w = await standardWeek();
    const k = key('same');
    const a = prepareRun(w.as('accountant'), { siteId: w.siteA, periodEnd: WEEK_END, idemKey: k });
    const b = prepareRun(w.as('accountant'), { siteId: w.siteA, periodEnd: WEEK_END, idemKey: k });
    assert.equal(a.id, b.id);
    assert.equal(b.replayed, true);
  });

  it('refuses a second live run for the same site and week, with a plain reason', async () => {
    const w = await standardWeek();
    prepare(w);
    assert.equal(
      code(() => prepare(w, 'accountant2')),
      'run_exists',
    );
  });

  it('only a pay day that has ended can be prepared, and only by accountant or manager', async () => {
    const w = await standardWeek();
    assert.equal(
      code(() =>
        prepareRun(w.as('accountant'), {
          siteId: w.siteA,
          periodEnd: '2026-11-26',
          idemKey: key(),
        }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        prepareRun(w.as('accountant'), {
          siteId: w.siteA,
          periodEnd: '2026-12-04',
          idemKey: key(),
        }),
      ),
      'unprocessable',
    );
    for (const k of ['fa', 'auditor', 'owner'] as const)
      assert.equal(
        code(() => prepareRun(w.as(k), { siteId: w.siteA, periodEnd: WEEK_END, idemKey: key() })),
        'forbidden',
        k,
      );
  });

  it('a week with nothing confirmed says why instead of making an empty run', async () => {
    const w = await openWorld();
    w.submit('a', '2026-11-27', { m1: 'present' });
    try {
      prepare(w);
      assert.fail('should refuse');
    } catch (e) {
      assert.match((e as HttpError).message, /waiting for the manager/);
    }
    assert.equal(
      code(() =>
        prepareRun(w.as('accountant'), { siteId: w.siteB, periodEnd: WEEK_END, idemKey: key() }),
      ),
      'unprocessable',
    );
  });

  it('a day not confirmed is a blocking exception; leaving it out clears it and keeps the day for a later run', async () => {
    const w = await standardWeek();
    const waiting = w.submit('a', '2026-11-22', { m1: 'present', h1: 'present' });
    const { id } = prepare(w);
    let v = runView(w.as('accountant'), id);
    const ex = v.exceptions.filter((e) => e.severity === 'blocking');
    assert.deepEqual(
      ex.map((e) => [e.kind, e.date, e.refId]),
      [['unconfirmed_day', '2026-11-22', waiting]],
    );
    assert.equal(
      code(() => approveRun(w.as('manager'), id)),
      'open_exceptions',
    );
    assert.equal(v.canApprove, false);
    const r2 = rebuildRun(w.as('accountant'), id, { excludeDates: ['2026-11-22'] }, key());
    v = runView(w.as('manager'), r2.id);
    assert.equal(v.exceptions.filter((e) => e.severity === 'blocking').length, 0);
    assert.equal(v.canApprove, true);
    approveRun(w.as('manager'), r2.id);
    // the left-out day is still unclaimed, so a later run can pay it
    decideMuster(w.as('manager'), waiting, 'confirmed', '');
    const claimed = all<{ ref_id: number }>(
      w.db,
      `SELECT c.ref_id FROM run_claims c JOIN pay_runs r ON r.id = c.run_id WHERE c.kind = 'day' AND r.state IN ('prepared','approved')`,
    );
    const entries = all<{ id: number }>(
      w.db,
      'SELECT id FROM attendance_entries WHERE submission_id = ?',
      waiting,
    );
    assert.equal(
      entries.some((e) => claimed.some((c) => c.ref_id === e.id)),
      false,
    );
  });

  it('a negative net is a blocking exception, never paid; deferring the deduction clears it (the guided path)', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-26', { h3: 'present' });
    const dId = proposeDeduction(w.as('accountant'), {
      workerId: w.w.h3,
      kind: 'tool_loss',
      amountKes: 1500,
      reason: 'Lost drill',
      idemKey: key(),
    });
    decideDeduction(w.as('manager'), dId, 'approved', '');
    const { id } = prepare(w);
    let v = runView(w.as('accountant'), id);
    const line = v.lines[0];
    // 700 is below the example thresholds (KES 1,000), so no statutory line applies
    assert.equal(line?.netKes, 700 - 1500);
    const neg = v.exceptions.find((e) => e.kind === 'negative_net');
    assert.equal(neg?.severity, 'blocking');
    assert.equal(neg?.refType, 'deduction');
    assert.equal(neg?.refId, dId);
    assert.equal(
      code(() => approveRun(w.as('manager'), id)),
      'open_exceptions',
    );
    const r2 = rebuildRun(w.as('accountant'), id, { deferDeductionIds: [dId] }, key());
    v = runView(w.as('manager'), r2.id);
    assert.equal(v.exceptions.filter((e) => e.severity === 'blocking').length, 0);
    assert.equal(v.lines[0]?.netKes, 700);
    assert.equal(v.run.version, 2);
    assert.equal(v.run.supersedesRunId, id);
    assert.equal(runView(w.as('manager'), id).run.state, 'superseded');
    approveRun(w.as('manager'), r2.id);
    // the deferred deduction is still approved and free for the next run
    assert.equal(
      get<{ n: number }>(w.db, `SELECT COUNT(*) n FROM run_claims WHERE kind = 'deduction'`)?.n,
      1,
      'only the superseded run claimed it',
    );
  });

  it('a negative net is never in the payout list', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-26', { h3: 'present', h2: 'present' });
    const dId = proposeDeduction(w.as('accountant'), {
      workerId: w.w.h3,
      kind: 'tool_loss',
      amountKes: 1500,
      reason: 'Lost drill',
      idemKey: key(),
    });
    decideDeduction(w.as('manager'), dId, 'approved', '');
    const { id } = prepare(w);
    assert.throws(
      () =>
        w.db
          .prepare(
            `UPDATE pay_runs SET state = 'approved', approved_by = 4, approved_at = 1 WHERE id = ?`,
          )
          .run(id),
      /open exceptions/,
    );
    assert.equal(get<{ n: number }>(w.db, 'SELECT COUNT(*) n FROM payouts')?.n, 0);
  });

  it('periodsView lists ended weeks per site with what is waiting', async () => {
    const w = await standardWeek();
    w.submit('a', '2026-11-22', { m1: 'present' });
    const rows = periodsView(w.as('accountant'));
    const a = rows.find((r) => r.siteId === w.siteA && r.periodEnd === WEEK_END);
    assert.deepEqual([a?.state, a?.confirmedDays, a?.waitingRolls], ['none', 10, 1]);
    assert.equal(rows.filter((r) => r.periodEnd === WEEK_END).length, 2);
    prepare(w);
    assert.equal(
      periodsView(w.as('accountant')).find((r) => r.siteId === w.siteA && r.periodEnd === WEEK_END)
        ?.state,
      'prepared',
    );
  });
});

describe('pay run: the two-person rule', () => {
  it('the preparer cannot approve their own run (service layer)', async () => {
    const w = await standardWeek();
    const { id } = prepare(w, 'accountant');
    assert.equal(
      code(() => approveRun(w.as('accountant'), id)),
      'forbidden',
    );
    assert.equal(runView(w.as('accountant'), id).canApprove, false);
    assert.match(runView(w.as('accountant'), id).approveBlockedBy ?? '', /prepared this run/);
  });

  it('the preparer cannot approve even when the manager prepared it (any role)', async () => {
    const w = await standardWeek();
    const { id } = prepare(w, 'manager');
    assert.equal(
      code(() => approveRun(w.as('manager'), id)),
      'forbidden',
    );
    approveRun(w.as('manager2'), id);
    assert.equal(runView(w.as('manager2'), id).run.state, 'approved');
  });

  it('the database refuses it too (trigger and CHECK), if the service were bypassed', async () => {
    const w = await standardWeek();
    const { id } = prepare(w, 'accountant');
    assert.throws(
      () =>
        w.db
          .prepare(
            `UPDATE pay_runs SET state = 'approved', approved_by = 6, approved_at = 1 WHERE id = ?`,
          )
          .run(id),
      /(person who prepared|CHECK constraint)/,
    );
  });

  it('a different accountant may approve; a foreman, an auditor and the owner may not', async () => {
    const w = await standardWeek();
    const { id } = prepare(w, 'accountant');
    for (const k of ['fa', 'auditor', 'owner'] as const)
      assert.equal(
        code(() => approveRun(w.as(k), id)),
        'forbidden',
        k,
      );
    approveRun(w.as('accountant2'), id);
    const v = runView(w.as('auditor'), id);
    assert.equal(v.run.state, 'approved');
    assert.equal(v.run.approvedBy, 'Accountant Two');
  });

  it('approving twice is refused; so is approving a superseded run', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    const r2 = rebuildRun(w.as('accountant'), id, { note: 'again' }, key());
    assert.equal(
      code(() => approveRun(w.as('manager'), id)),
      'not_prepared',
    );
    approveRun(w.as('manager'), r2.id);
    assert.equal(
      code(() => approveRun(w.as('manager2'), r2.id)),
      'not_prepared',
    );
  });
});

describe('pay run: frozen means frozen', () => {
  it('an approved run, its lines, items and days cannot be edited or deleted (triggers)', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    const bad = (sql: string) =>
      assert.throws(
        () => w.db.prepare(sql).run(id),
        /(frozen|append-only|cannot be deleted|illegal)/,
      );
    bad(`UPDATE pay_runs SET net_kes = net_kes + 1, gross_kes = gross_kes + 1 WHERE id = ?`);
    bad(`UPDATE pay_runs SET state = 'prepared' WHERE id = ?`);
    bad(`UPDATE pay_runs SET state = 'superseded' WHERE id = ?`);
    bad(`DELETE FROM pay_runs WHERE id = ?`);
    bad(`UPDATE pay_lines SET net_kes = net_kes + 1, gross_kes = gross_kes + 1 WHERE run_id = ?`);
    bad(`DELETE FROM pay_lines WHERE run_id = ?`);
    bad(`DELETE FROM pay_line_items WHERE line_id IN (SELECT id FROM pay_lines WHERE run_id = ?)`);
    bad(
      `UPDATE pay_line_days SET base_kes = 1 WHERE line_id IN (SELECT id FROM pay_lines WHERE run_id = ?)`,
    );
    bad(`DELETE FROM run_claims WHERE run_id = ?`);
    bad(`DELETE FROM payslips WHERE run_id = ?`);
    bad(`DELETE FROM payouts WHERE run_id = ?`);
    bad(
      `UPDATE attendance_entries SET minutes = 1 WHERE site_id IN (SELECT site_id FROM pay_runs WHERE id = ?)`,
    );
  });

  it('a prepared run cannot be rebuilt once approved, and an approved one cannot be superseded', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    assert.equal(
      code(() => rebuildRun(w.as('accountant'), id, {}, key())),
      'not_rebuildable',
    );
  });

  it('no day can be in two live runs: the database refuses a second claim', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    const entry = get<{ ref_id: number }>(
      w.db,
      `SELECT ref_id FROM run_claims WHERE run_id = ? AND kind = 'day' LIMIT 1`,
      id,
    ) as { ref_id: number };
    approveRun(w.as('manager'), id);
    const fake = w.db
      .prepare(
        `INSERT INTO pay_runs (site_id, period_start, period_end, kind, version, state, prepared_by, prepared_at, gross_kes, adjust_kes, deductions_kes, net_kes, line_count, idem_key)
         VALUES (?,?,?,'regular',1,'prepared',7,1,0,0,0,0,0,'forged')`,
      )
      .run(w.siteB, '2026-11-21', '2026-11-27').lastInsertRowid as number;
    assert.throws(
      () =>
        w.db
          .prepare(`INSERT INTO run_claims (run_id, kind, ref_id) VALUES (?, 'day', ?)`)
          .run(fake, entry.ref_id),
      /already included in another live pay run/,
    );
  });

  it('after a rebuild the superseded run releases its days, so the counts stay exact', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    const first = all<{ ref_id: number }>(
      w.db,
      `SELECT ref_id FROM run_claims WHERE run_id = ? AND kind = 'day'`,
      id,
    ).length;
    const r2 = rebuildRun(w.as('accountant'), id, {}, key());
    const second = all<{ ref_id: number }>(
      w.db,
      `SELECT ref_id FROM run_claims WHERE run_id = ? AND kind = 'day'`,
      r2.id,
    ).length;
    assert.equal(first, 10);
    assert.equal(second, 10);
    assert.equal(verifyBooks(w.db).find((c) => c.id === 'onceonly')?.ok, true);
  });
});

describe('pay run: approval produces payslips, payouts and a balanced journal', () => {
  it('creates one payslip per line, a payout per positive net, and posts labour cost', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    assert.equal(get<{ n: number }>(w.db, 'SELECT COUNT(*) n FROM payslips')?.n, 2);
    assert.equal(get<{ n: number }>(w.db, 'SELECT COUNT(*) n FROM payouts')?.n, 2);
    const slips = all<{ payslip_no: string }>(w.db, 'SELECT payslip_no FROM payslips ORDER BY id');
    assert.deepEqual(
      slips.map((s) => s.payslip_no),
      ['PS-000001', 'PS-000002'],
    );
    const entry = get<{ total_kes: number }>(
      w.db,
      `SELECT total_kes FROM journal_entries WHERE kind = 'run.approve'`,
    );
    assert.equal(entry?.total_kes, 5000 + 3763);
    assert.equal(
      verifyBooks(w.db).every((c) => c.ok),
      true,
    );
  });
});

describe('pay run: reversal', () => {
  it('an approved run with no paid line can be reversed by a manager; days are released and the books net to zero', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    assert.equal(
      code(() => reverseRun(w.as('accountant'), id, 'Wrong week', key())),
      'forbidden',
    );
    assert.equal(
      code(() => reverseRun(w.as('manager'), id, ' ', key())),
      'unprocessable',
    );
    const rev = reverseRun(w.as('manager'), id, 'Hours were wrong', key());
    const v = runView(w.as('manager'), id);
    assert.equal(v.run.state, 'reversed');
    assert.equal(v.run.reversedByRunId, rev);
    assert.equal(runView(w.as('manager'), rev).run.kind, 'reversal');
    const wages = all<{ s: number }>(
      w.db,
      `SELECT COALESCE(SUM(CASE WHEN side='C' THEN amount_kes ELSE -amount_kes END),0) s FROM journal_lines WHERE account = '5100'`,
    );
    assert.equal(wages[0]?.s, 0);
    // payouts for a reversed run cannot be paid
    assert.equal(
      code(() => runPayouts(w.as('accountant'), id)),
      'not_approved',
    );
    // and the week can be prepared again, with the same days
    const again = prepare(w);
    assert.equal(runView(w.as('accountant'), again.id).lines.length, 2);
    assert.equal(
      verifyBooks(w.db).every((c) => c.ok),
      true,
    );
  });

  it('a run with a paid line cannot be reversed (correction after a payment goes through adjustments)', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    runPayouts(w.as('accountant'), id);
    assert.equal(
      code(() => reverseRun(w.as('manager'), id, 'Mistake', key())),
      'already_paid',
    );
    assert.throws(
      () => w.db.prepare(`UPDATE pay_runs SET state = 'reversed' WHERE id = ?`).run(id),
      /paid line cannot be reversed/,
    );
  });

  it('only an approved run can be reversed', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    assert.equal(
      code(() => reverseRun(w.as('manager'), id, 'Mistake', key())),
      'not_approved',
    );
  });
});

describe('a correction after a run is frozen (failure mode)', () => {
  it('becomes an adjustment carried in the next run; the frozen run is untouched', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    runPayouts(w.as('accountant'), id);
    const entry = get<{ id: number }>(
      w.db,
      `SELECT e.id FROM attendance_entries e WHERE e.worker_id = ? AND e.date = '2026-11-25'`,
      w.w.m1,
    ) as { id: number };
    // Kamau should have been marked absent on Wednesday: owed -1,000
    const cid = requestCorrection(w.as('fa'), {
      entryId: entry.id,
      status: 'absent',
      reason: 'He was not on site',
      idemKey: key(),
    });
    const res = decideCorrection(w.as('manager'), cid, 'confirmed', '');
    assert.ok(res.adjustmentId);
    const adj = get<{ amount_kes: number; reason: string }>(
      w.db,
      'SELECT amount_kes, reason FROM adjustments WHERE id = ?',
      res.adjustmentId as number,
    );
    assert.equal(adj?.amount_kes, -1000);
    // the frozen run still says what it said
    assert.equal(
      runView(w.as('manager'), id).lines.find((l) => l.firstName === 'Kamau')?.grossKes,
      5000,
    );
    // next week's run for the same site carries it as a deduction
    w.clock.set('2026-12-05', 9);
    w.day('a', '2026-12-02', { m1: 'present' });
    const next = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: '2026-12-04',
      idemKey: key(),
    });
    const line = runView(w.as('accountant'), next.id).lines[0];
    assert.equal(line?.grossKes, 1000);
    assert.deepEqual(
      line?.items.filter((i) => i.kind === 'adjustment_minus').map((i) => i.amountKes),
      [1000],
    );
    // the adjustment is now claimed by exactly one live run
    assert.equal(
      all<{ n: number }>(
        w.db,
        `SELECT COUNT(*) n FROM run_claims c JOIN pay_runs r ON r.id = c.run_id WHERE c.kind = 'adjustment' AND r.state IN ('prepared','approved')`,
      )[0]?.n,
      1,
    );
  });

  it('a positive correction adds a positive adjustment; the same figures again create none', async () => {
    const w = await standardWeek();
    w.day('a', '2026-11-22', { h2: 'half' });
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    const entry = get<{ id: number }>(
      w.db,
      `SELECT id FROM attendance_entries WHERE worker_id = ? AND date = '2026-11-22'`,
      w.w.h2,
    ) as { id: number };
    const cid = requestCorrection(w.as('fa'), {
      entryId: entry.id,
      status: 'present',
      reason: 'He stayed all day',
      idemKey: key(),
    });
    const res = decideCorrection(w.as('manager'), cid, 'confirmed', '');
    assert.equal(
      get<{ amount_kes: number }>(
        w.db,
        'SELECT amount_kes FROM adjustments WHERE id = ?',
        res.adjustmentId as number,
      )?.amount_kes,
      350,
    );
    assert.equal(
      code(() =>
        requestCorrection(w.as('fa'), {
          entryId: entry.id,
          status: 'present',
          reason: 'again',
          idemKey: key(),
        }),
      ),
      'unprocessable',
    );
  });

  it('a run with a later correction against it cannot be reversed', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    const entry = get<{ id: number }>(
      w.db,
      `SELECT id FROM attendance_entries WHERE worker_id = ? AND date = '2026-11-25'`,
      w.w.m1,
    ) as { id: number };
    const cid = requestCorrection(w.as('fa'), {
      entryId: entry.id,
      status: 'half',
      reason: 'Left at noon',
      idemKey: key(),
    });
    decideCorrection(w.as('manager'), cid, 'confirmed', '');
    assert.equal(
      code(() => reverseRun(w.as('manager'), id, 'Mistake', key())),
      'has_adjustments',
    );
  });

  it('a correction confirmed after a run was prepared (not yet approved) makes the run stale until rebuilt', async () => {
    const w = await standardWeek();
    const { id } = prepare(w);
    const entry = get<{ id: number }>(
      w.db,
      `SELECT id FROM attendance_entries WHERE worker_id = ? AND date = '2026-11-25'`,
      w.w.m1,
    ) as { id: number };
    const cid = requestCorrection(w.as('fa'), {
      entryId: entry.id,
      status: 'half',
      reason: 'Left at noon',
      idemKey: key(),
    });
    const res = decideCorrection(w.as('manager'), cid, 'confirmed', '');
    assert.equal(res.adjustmentId, null, 'no adjustment: the run is not frozen yet');
    assert.match(runView(w.as('manager'), id).stale ?? '', /correction was confirmed/);
    assert.equal(
      code(() => approveRun(w.as('manager'), id)),
      'run_stale',
    );
    const r2 = rebuildRun(w.as('accountant'), id, {}, key());
    assert.equal(
      runView(w.as('manager'), r2.id).lines.find((l) => l.firstName === 'Kamau')?.grossKes,
      4500,
    );
    approveRun(w.as('manager'), r2.id);
  });
});

describe('payout and retry in the run flow', () => {
  it('a rejected line waits for a person; retry after fixing the number pays it; paying twice is impossible', async () => {
    const w = await standardWeek();
    // Achieng's number ends in 000: the simulator treats it as unregistered
    w.db.prepare(`UPDATE workers SET phone_masked = '2547****000' WHERE id = ?`).run(w.w.h1);
    const { id } = prepare(w);
    approveRun(w.as('manager'), id);
    const r = runPayouts(w.as('accountant'), id);
    assert.deepEqual(r, { paid: 1, rejected: 1, skipped: 0 });
    assert.deepEqual(
      runPayouts(w.as('accountant'), id),
      { paid: 0, rejected: 0, skipped: 2 },
      'running twice does nothing',
    );
    const rejected = runView(w.as('accountant'), id).lines.find(
      (l) => l.payout?.status === 'rejected',
    );
    assert.equal(rejected?.firstName, 'Achieng');
    assert.equal(rejected?.payout?.reasonCode, 'unregistered_number');
    assert.equal(
      retryPayout(w.as('accountant'), rejected?.payout?.id as number),
      'rejected',
      'same number, same answer',
    );
    w.db.prepare(`UPDATE workers SET phone_masked = '2547****123' WHERE id = ?`).run(w.w.h1);
    assert.equal(retryPayout(w.as('accountant'), rejected?.payout?.id as number), 'paid');
    assert.equal(
      code(() => retryPayout(w.as('accountant'), rejected?.payout?.id as number)),
      'already_paid',
    );
    assert.throws(
      () =>
        w.db
          .prepare(
            `INSERT INTO payout_attempts (payout_id, attempt_no, outcome, at) VALUES (?, 9, 'paid', 1)`,
          )
          .run(rejected?.payout?.id as number),
      /UNIQUE/,
    );
    assert.equal(
      verifyBooks(w.db).every((c) => c.ok),
      true,
    );
  });
});

describe('property: any week of attendance prepares, approves and balances', () => {
  const mark = fc.oneof(
    fc.constant<'present' | 'half' | 'absent' | undefined>(undefined),
    fc.constant<'present' | 'half' | 'absent' | undefined>('present'),
    fc.constant<'present' | 'half' | 'absent' | undefined>('half'),
    fc.constant<'present' | 'half' | 'absent' | undefined>('absent'),
  );
  const overtime = fc.option(fc.integer({ min: 481, max: 960 }), { nil: undefined });
  it('lines add up to the run, every day is claimed once, payouts equal nets, and the books verify', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(mark, mark, mark, overtime), { minLength: 1, maxLength: 7 }),
        async (days) => {
          const w = await openWorld();
          let any = false;
          days.forEach(([a, b, c, ot], i) => {
            const marks: Marks = {};
            if (a) marks.m1 = a;
            if (b) marks.h1 = b === 'present' && ot ? ['present', ot] : b;
            if (c) marks.h2 = c;
            if (Object.keys(marks).length === 0) return;
            any = true;
            w.day('a', WEEK[i] as string, marks);
          });
          if (!any) return;
          const allAbsent = days.every(([a, b, c]) =>
            [a, b, c].every((m) => m === undefined || m === 'absent'),
          );
          if (allAbsent) {
            assert.equal(
              code(() => prepare(w)),
              'unprocessable',
              'nothing to pay is explained, not a failure',
            );
            return;
          }
          const { id } = prepare(w);
          const v = runView(w.as('accountant'), id);
          assert.equal(
            v.lines.reduce((s, l) => s + l.grossKes, 0),
            v.run.grossKes,
          );
          assert.equal(
            v.lines.reduce((s, l) => s + l.netKes, 0),
            v.run.netKes,
          );
          for (const l of v.lines) {
            assert.equal(l.netKes, l.grossKes + l.adjustKes - l.deductionsKes);
            assert.equal(
              l.days.reduce((s, d) => s + d.baseKes + d.overtimeKes, 0),
              l.grossKes,
            );
          }
          if (v.exceptions.some((e) => e.severity === 'blocking')) return;
          approveRun(w.as('manager'), id);
          runPayouts(w.as('accountant'), id);
          const checks = verifyBooks(w.db);
          assert.deepEqual(
            checks.filter((c) => !c.ok),
            [],
          );
          const dup = all<{ n: number }>(
            w.db,
            `SELECT COUNT(*) n FROM run_claims WHERE kind = 'day' GROUP BY ref_id HAVING COUNT(*) > 1`,
          );
          assert.equal(dup.length, 0);
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe('regression: a week where someone was only ever marked absent', () => {
  it('a week of nothing but absences says there is nothing to pay instead of failing at approval', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'absent' });
    try {
      prepare(w);
      assert.fail('should refuse');
    } catch (e) {
      assert.match((e as HttpError).message, /marked absent/);
    }
  });

  it('an absent-only worker gets no line, yet a later correction to present still pays them through an adjustment', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'absent', h1: 'present' });
    const { id } = prepare(w);
    const v = runView(w.as('accountant'), id);
    assert.equal(v.lines.length, 1);
    assert.equal(v.lines[0]?.firstName, 'Achieng');
    approveRun(w.as('manager'), id);
    const entry = get<{ id: number }>(
      w.db,
      'SELECT id FROM attendance_entries WHERE worker_id = ?',
      w.w.m1,
    ) as { id: number };
    const cid = requestCorrection(w.as('fa'), {
      entryId: entry.id,
      status: 'present',
      reason: 'He was on site all day',
      idemKey: key(),
    });
    const res = decideCorrection(w.as('manager'), cid, 'confirmed', '');
    assert.equal(
      get<{ amount_kes: number }>(
        w.db,
        'SELECT amount_kes FROM adjustments WHERE id = ?',
        res.adjustmentId as number,
      )?.amount_kes,
      1000,
    );
    assert.equal(
      verifyBooks(w.db).every((c) => c.ok),
      true,
    );
  });
});
