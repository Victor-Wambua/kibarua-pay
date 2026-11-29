import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { payoutExceptions, payoutFile, retryPayout, runPayouts } from '../server/domain/payouts.ts';
import { approveRun, prepareRun } from '../server/domain/runs.ts';
import { SIMULATOR_LIMIT_KES, simulateTransfer } from '../server/payout/simulator.ts';
import { HttpError } from '../server/lib/errors.ts';
import { key, openWorld, WEEK_END } from './helpers.ts';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return e.code;
    throw e;
  }
  return undefined;
};

describe('payout simulator', () => {
  it('is deterministic and writes down its rules', () => {
    const base = { payoutId: 7, attempt: 1, amountKes: 1000, phoneMasked: '2547****123' };
    assert.deepEqual(simulateTransfer(base), simulateTransfer(base));
    assert.equal(simulateTransfer(base).outcome, 'paid');
    assert.match(simulateTransfer(base).simRef, /^SIM00007/);
    assert.equal(
      simulateTransfer({ ...base, phoneMasked: '2547****000' }).reasonCode,
      'unregistered_number',
    );
    assert.equal(
      simulateTransfer({ ...base, amountKes: SIMULATOR_LIMIT_KES + 1 }).reasonCode,
      'over_limit',
    );
    assert.equal(simulateTransfer({ ...base, amountKes: SIMULATOR_LIMIT_KES }).outcome, 'paid');
  });
});

describe('payout file and queue', () => {
  it('the file lists one row per positive net with the masked number only, and is audited', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present', h1: 'present' });
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    assert.equal(
      code(() => payoutFile(w.as('manager'), id)),
      'not_approved',
    );
    approveRun(w.as('manager'), id);
    const f = payoutFile(w.as('accountant'), id);
    assert.equal(f.filename, `payout-2026-11-27-run-${id}.csv`);
    const lines = f.csv.trim().split('\n');
    assert.equal(
      lines[0],
      'reference,worker_no,first_name,phone_masked,amount_kes,currency,narrative',
    );
    assert.equal(lines.length, 3);
    assert.match(
      lines[1] as string,
      /^KP-\d+-W1001,W1001,Kamau,2547\*\*\*\*101,\d+,KES,Wages week ending 2026-11-27$/,
    );
    assert.equal(/\b07\d{8}\b|\b2547\d{8}\b/.test(f.csv), false, 'no full phone number');
    assert.equal(
      code(() => payoutFile(w.as('auditor'), id)),
      'forbidden',
    );
    assert.equal(
      code(() => payoutFile(w.as('manager'), 999)),
      'not_found',
    );
  });

  it('neutralises a spreadsheet formula in a name', async () => {
    const w = await openWorld();
    w.db.prepare('UPDATE workers SET first_name = ? WHERE id = ?').run('=HYPERLINK("x")', w.w.m1);
    w.day('a', '2026-11-27', { m1: 'present' });
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    approveRun(w.as('manager'), id);
    const csv = payoutFile(w.as('accountant'), id).csv;
    assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  });

  it('the exceptions queue lists rejected lines until they are fixed; only an accountant can run or retry', async () => {
    const w = await openWorld();
    w.db.prepare(`UPDATE workers SET phone_masked = '2547****000' WHERE id = ?`).run(w.w.m1);
    w.day('a', '2026-11-27', { m1: 'present', h1: 'present' });
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    assert.equal(
      code(() => runPayouts(w.as('accountant'), id)),
      'not_approved',
    );
    approveRun(w.as('manager'), id);
    assert.equal(
      code(() => runPayouts(w.as('manager'), id)),
      'forbidden',
    );
    assert.equal(
      code(() => retryPayout(w.as('accountant'), 1)),
      'not_attempted',
    );
    assert.equal(
      code(() => runPayouts(w.as('accountant'), 999)),
      'not_found',
    );
    runPayouts(w.as('accountant'), id);
    const q = payoutExceptions(w.as('auditor'));
    assert.deepEqual(
      q.map((x) => [x.workerNo, x.reasonCode, x.attempts]),
      [['W1001', 'unregistered_number', 1]],
    );
    assert.equal(
      code(() => retryPayout(w.as('manager'), q[0]?.payoutId as number)),
      'forbidden',
    );
    assert.equal(
      code(() => retryPayout(w.as('accountant'), 999)),
      'not_found',
    );
    w.db.prepare(`UPDATE workers SET phone_masked = '2547****321' WHERE id = ?`).run(w.w.m1);
    assert.equal(retryPayout(w.as('accountant'), q[0]?.payoutId as number), 'paid');
    assert.equal(payoutExceptions(w.as('auditor')).length, 0);
  });

  it("a line over the simulator's per-payment limit is rejected, not paid", async () => {
    const w = await openWorld();
    const { createRole, createWorker } = await import('../server/domain/setup.ts');
    const role = createRole(w.as('owner'), { name: 'Chief', rateKes: 100_000 });
    const rich = createWorker(w.as('owner'), {
      firstName: 'Rich',
      roleId: role,
      siteId: w.siteA,
      phoneMasked: '2547****777',
      phoneHash: 'h',
    }).id;
    for (const d of ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27']) {
      const { submitMuster, decideMuster } = await import('../server/domain/muster.ts');
      const s = submitMuster(w.as('fa'), {
        siteId: w.siteA,
        date: d,
        entries: [{ workerId: rich, status: 'present' }],
        idemKey: key(),
      });
      decideMuster(w.as('manager'), s.id, 'confirmed', '');
    }
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    approveRun(w.as('manager'), id);
    const r = runPayouts(w.as('accountant'), id);
    assert.deepEqual([r.paid, r.rejected], [0, 1]);
    assert.equal(payoutExceptions(w.as('auditor'))[0]?.reasonCode, 'over_limit');
  });
});
