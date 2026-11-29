import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { runPayouts } from '../server/domain/payouts.ts';
import {
  acknowledgePayslip,
  listDisputes,
  payslipView,
  raiseDispute,
  resolveDispute,
  workerHome,
} from '../server/domain/payslips.ts';
import { approveRun, prepareRun, runView } from '../server/domain/runs.ts';
import { HttpError } from '../server/lib/errors.ts';
import { key, openWorld, WEEK_END, type World } from './helpers.ts';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return e.code;
    throw e;
  }
  return undefined;
};

async function paidWeek(): Promise<{ w: World; runId: number; slip: number; otherSlip: number }> {
  const w = await openWorld();
  for (const d of ['2026-11-25', '2026-11-26', '2026-11-27'])
    w.day('a', d, { m1: 'present', h1: d === '2026-11-27' ? ['present', 600] : 'present' });
  const { id } = prepareRun(w.as('accountant'), {
    siteId: w.siteA,
    periodEnd: WEEK_END,
    idemKey: key(),
  });
  approveRun(w.as('manager'), id);
  runPayouts(w.as('accountant'), id);
  const slip = get<{ id: number }>(w.db, 'SELECT id FROM payslips WHERE worker_id = ?', w.w.h1)
    ?.id as number;
  const otherSlip = get<{ id: number }>(w.db, 'SELECT id FROM payslips WHERE worker_id = ?', w.w.m1)
    ?.id as number;
  return { w, runId: id, slip, otherSlip };
}

describe('the worker view', () => {
  it("shows this week's days (confirmed and waiting), the rate, advances and payslips, and only their own", async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present', h1: ['present', 600] });
    w.clock.set('2026-12-02', 9);
    w.day('a', '2026-11-30', { h1: 'present' });
    w.submit('a', '2026-12-01', { h1: 'half', m1: 'present' });
    const home = workerHome(w.worker(w.w.h1));
    assert.equal(home.worker.workerNo, 'W1002');
    assert.equal(home.worker.rateKes, 700);
    assert.equal(home.week.start, '2026-11-28');
    assert.deepEqual(
      home.week.days.map((d) => [d.date, d.confirmed, d.payKes]),
      [
        ['2026-11-30', true, 700],
        ['2026-12-01', false, null],
      ],
    );
    assert.equal(home.week.estimatedGrossKes, 700);
    assert.equal(home.week.waitingDays, 1);
    assert.equal(JSON.stringify(home).includes('Kamau'), false);
  });

  it('a staff login cannot use the worker endpoints', async () => {
    const w = await openWorld();
    assert.equal(
      code(() => workerHome(w.as('manager'))),
      'forbidden',
    );
    assert.equal(
      code(() => acknowledgePayslip(w.as('manager'), 1)),
      'forbidden',
    );
  });
});

describe('payslips', () => {
  it('shows period, days and hours, rate, gross, each deduction with its reason, net and the payout reference; no ID or bank detail', async () => {
    const { w, slip } = await paidWeek();
    const p = payslipView(w.worker(w.w.h1), slip);
    assert.equal(p.state, 'issued');
    assert.equal(p.periodEnd, WEEK_END);
    assert.equal(p.rateKes, 700);
    assert.equal(p.days.length, 3);
    assert.equal(p.overtimeMinutes, 120);
    assert.equal(p.grossKes, 700 + 700 + 963);
    assert.deepEqual(
      p.deductions.map((d) => d.label),
      [
        'Example contribution A (illustrative)',
        'Example levy B (illustrative)',
        'Example levy C (illustrative)',
      ],
    );
    assert.equal(p.netKes, p.grossKes - p.deductionsKes);
    assert.match(p.payout?.reference ?? '', /^KP-\d+-W1002$/);
    assert.equal(p.payout?.status, 'paid');
    const text = JSON.stringify(p);
    assert.equal(
      /\d{9,}/.test(text.replace(/\d{9,}\*+/g, '')),
      false,
      'no full phone or ID number',
    );
    for (const forbidden of ['bank', 'idnumber', 'national'])
      assert.equal(text.toLowerCase().includes(forbidden), false, forbidden);
  });

  it("a worker cannot open another worker's payslip; staff can", async () => {
    const { w, otherSlip, slip } = await paidWeek();
    assert.equal(
      code(() => payslipView(w.worker(w.w.h1), otherSlip)),
      'not_found',
    );
    assert.equal(payslipView(w.as('auditor'), slip).workerNo, 'W1002');
    assert.equal(
      code(() => payslipView(w.as('fa'), slip)),
      'forbidden',
    );
  });

  it('"I received this" is recorded once, for the right worker, and audited', async () => {
    const { w, slip } = await paidWeek();
    assert.equal(
      code(() => acknowledgePayslip(w.worker(w.w.m1), slip)),
      'not_found',
    );
    const at = acknowledgePayslip(w.worker(w.w.h1), slip);
    w.clock.advance(60_000);
    assert.equal(acknowledgePayslip(w.worker(w.w.h1), slip), at, 'a second tap changes nothing');
    assert.equal(get<{ n: number }>(w.db, 'SELECT COUNT(*) n FROM acknowledgements')?.n, 1);
    assert.equal(payslipView(w.worker(w.w.h1), slip).acknowledgedAt, at);
    assert.throws(() => w.db.prepare('DELETE FROM acknowledgements').run(), /append-only/);
  });

  it('a payslip from a reversed run reads "withdrawn" and cannot be acknowledged', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    approveRun(w.as('manager'), id);
    const { reverseRun } = await import('../server/domain/runs.ts');
    reverseRun(w.as('manager'), id, 'Wrong rate', key());
    const slip = get<{ id: number }>(w.db, 'SELECT id FROM payslips')?.id as number;
    assert.equal(payslipView(w.worker(w.w.m1), slip).state, 'withdrawn');
    assert.equal(
      code(() => acknowledgePayslip(w.worker(w.w.m1), slip)),
      'withdrawn',
    );
  });
});

describe('disputes never edit history', () => {
  it('a worker disputes a payslip; upholding it adds an adjustment for the next run and changes nothing already recorded', async () => {
    const { w, slip, runId } = await paidWeek();
    const before = JSON.stringify(runView(w.as('manager'), runId).lines);
    const id = raiseDispute(w.worker(w.w.h1), {
      payslipId: slip,
      message: 'I worked until 7 pm on Friday',
      idemKey: key(),
    });
    assert.equal(listDisputes(w.worker(w.w.h1)).length, 1);
    assert.equal(listDisputes(w.worker(w.w.m1)).length, 0);
    assert.equal(
      code(() =>
        resolveDispute(w.as('accountant'), id, { outcome: 'upheld', note: 'Ok', amountKes: 200 }),
      ),
      'forbidden',
    );
    assert.equal(
      code(() => resolveDispute(w.as('manager'), id, { outcome: 'upheld', note: 'Ok' })),
      'unprocessable',
    );
    assert.equal(
      code(() => resolveDispute(w.as('manager'), id, { outcome: 'declined', note: '' })),
      'unprocessable',
    );
    const r = resolveDispute(w.as('manager'), id, {
      outcome: 'upheld',
      note: 'Two extra hours confirmed',
      amountKes: 200,
    });
    assert.ok(r.adjustmentId);
    assert.equal(
      code(() =>
        resolveDispute(w.as('manager'), id, { outcome: 'declined', note: 'Changed my mind' }),
      ),
      'already_resolved',
    );
    assert.equal(
      JSON.stringify(runView(w.as('manager'), runId).lines),
      before,
      'the frozen run is untouched',
    );
    assert.equal(
      get<{ amount_kes: number; source: string }>(
        w.db,
        'SELECT amount_kes, source FROM adjustments',
      )?.amount_kes,
      200,
    );
    assert.equal(listDisputes(w.worker(w.w.h1))[0]?.adjustmentKes, 200);
    assert.equal(
      verifyBooks(w.db).every((c) => c.ok),
      true,
    );
    // it is carried by the next run
    w.clock.set('2026-12-05', 9);
    w.day('a', '2026-12-02', { h1: 'present' });
    const next = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: '2026-12-04',
      idemKey: key(),
    });
    assert.deepEqual(
      runView(w.as('accountant'), next.id)
        .lines[0]?.items.filter((i) => i.kind === 'adjustment_plus')
        .map((i) => i.amountKes),
      [200],
    );
  });

  it('declining needs a note and leaves no adjustment', async () => {
    const { w, slip } = await paidWeek();
    const id = raiseDispute(w.worker(w.w.h1), {
      payslipId: slip,
      message: 'It looks short',
      idemKey: key(),
    });
    resolveDispute(w.as('manager'), id, {
      outcome: 'declined',
      note: 'Hours match the confirmed roll',
    });
    assert.equal(all(w.db, 'SELECT * FROM adjustments').length, 0);
    assert.equal(listDisputes(w.worker(w.w.h1))[0]?.state, 'declined');
  });

  it('a dispute can name a day instead; validation and idempotency', async () => {
    const { w, slip } = await paidWeek();
    const k = key();
    const a = raiseDispute(w.worker(w.w.h1), {
      date: '2026-11-24',
      message: 'My Tuesday is missing',
      idemKey: k,
    });
    const b = raiseDispute(w.worker(w.w.h1), {
      date: '2026-11-24',
      message: 'My Tuesday is missing',
      idemKey: k,
    });
    assert.equal(a, b);
    assert.equal(
      code(() => raiseDispute(w.worker(w.w.h1), { message: 'x', payslipId: slip, idemKey: key() })),
      'unprocessable',
    );
    assert.equal(
      code(() => raiseDispute(w.worker(w.w.h1), { message: 'Wrong', idemKey: key() })),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        raiseDispute(w.worker(w.w.h1), {
          message: 'Wrong',
          date: '2026-11-24',
          payslipId: slip,
          idemKey: key(),
        }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        raiseDispute(w.worker(w.w.h1), { message: 'Wrong', date: '2026-12-30', idemKey: key() }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        raiseDispute(w.worker(w.w.h1), { message: 'Wrong', date: '2025-01-01', idemKey: key() }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        raiseDispute(w.worker(w.w.m1), { message: 'Not mine', payslipId: slip, idemKey: key() }),
      ),
      'not_found',
    );
    assert.equal(
      code(() =>
        raiseDispute(w.as('manager'), {
          message: 'Not a worker',
          date: '2026-11-24',
          idemKey: key(),
        }),
      ),
      'forbidden',
    );
    assert.throws(
      () => w.db.prepare(`UPDATE disputes SET message = 'edited' WHERE id = ?`).run(a),
      /only the resolution/,
    );
  });
});
