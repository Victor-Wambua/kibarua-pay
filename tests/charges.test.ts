import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import {
  decideAdvance,
  decideDeduction,
  listAdvances,
  listDeductions,
  openAdvances,
  outstandingFor,
  proposeDeduction,
  requestAdvance,
} from '../server/domain/charges.ts';
import { approveRun, prepareRun, runView } from '../server/domain/runs.ts';
import { loadSettings, saveSettings } from '../server/domain/settings.ts';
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

describe('advances', () => {
  it('a foreman asks, a manager approves within the limit, and the journal records it', async () => {
    const w = await openWorld();
    const id = requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 2000,
      reason: 'School fees',
      idemKey: key(),
    });
    decideAdvance(w.as('manager'), id, 'approved', '');
    assert.equal(outstandingFor(w.db, w.w.h1), 2000);
    const j = all<{ account: string; side: string; amount_kes: number }>(
      w.db,
      `SELECT account, side, amount_kes FROM journal_lines ORDER BY id`,
    );
    assert.deepEqual(
      j.map((l) => [l.account, l.side, l.amount_kes]),
      [
        ['1300', 'D', 2000],
        ['1000', 'C', 2000],
      ],
    );
    assert.equal(
      verifyBooks(w.db).every((c) => c.ok),
      true,
    );
  });

  it('refuses an advance over the limit, counting what is already outstanding (failure mode)', async () => {
    const w = await openWorld();
    const a = requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 2000,
      reason: 'Fees',
      idemKey: key(),
    });
    decideAdvance(w.as('manager'), a, 'approved', '');
    assert.equal(
      code(() =>
        requestAdvance(w.as('fa'), {
          workerId: w.w.h1,
          amountKes: 1500,
          reason: 'More',
          idemKey: key(),
        }),
      ),
      'over_limit',
    );
    assert.equal(
      code(() =>
        requestAdvance(w.as('fa'), {
          workerId: w.w.h1,
          amountKes: 5000,
          reason: 'Big',
          idemKey: key(),
        }),
      ),
      'over_limit',
    );
    requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 1000,
      reason: 'Exactly the limit',
      idemKey: key(),
    });
  });

  it('approval re-checks the limit, so two pending requests cannot both be approved past it', async () => {
    const w = await openWorld();
    const a = requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 2000,
      reason: 'One',
      idemKey: key(),
    });
    const b = requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 2000,
      reason: 'Two',
      idemKey: key(),
    });
    decideAdvance(w.as('manager'), a, 'approved', '');
    assert.equal(
      code(() => decideAdvance(w.as('manager'), b, 'approved', '')),
      'over_limit',
    );
    decideAdvance(w.as('manager'), b, 'rejected', 'Over the limit');
  });

  it('the requester cannot decide their own advance; the database agrees', async () => {
    const w = await openWorld();
    const id = requestAdvance(w.as('manager'), {
      workerId: w.w.h1,
      amountKes: 500,
      reason: 'Bus fare',
      idemKey: key(),
    });
    assert.equal(
      code(() => decideAdvance(w.as('manager'), id, 'approved', '')),
      'forbidden',
    );
    assert.throws(
      () =>
        w.db
          .prepare(
            `UPDATE advances SET state = 'approved', decided_by = 4, decided_at = 1 WHERE id = ?`,
          )
          .run(id),
      /(requester|CHECK constraint)/,
    );
    decideAdvance(w.as('manager2'), id, 'approved', '');
    assert.equal(
      code(() => decideAdvance(w.as('manager2'), id, 'rejected', 'No')),
      'already_decided',
    );
  });

  it("needs a reason, a worker on the foreman's site, and an active worker; a refusal needs a note", async () => {
    const w = await openWorld();
    assert.equal(
      code(() =>
        requestAdvance(w.as('fa'), {
          workerId: w.w.h1,
          amountKes: 500,
          reason: ' ',
          idemKey: key(),
        }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        requestAdvance(w.as('fa'), {
          workerId: w.w.b1,
          amountKes: 500,
          reason: 'Fees',
          idemKey: key(),
        }),
      ),
      'not_found',
    );
    assert.equal(
      code(() =>
        requestAdvance(w.as('accountant'), {
          workerId: w.w.h1,
          amountKes: 500,
          reason: 'Fees',
          idemKey: key(),
        }),
      ),
      'forbidden',
    );
    const id = requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 500,
      reason: 'Fees',
      idemKey: key(),
    });
    assert.equal(
      code(() => decideAdvance(w.as('manager'), id, 'rejected', '')),
      'unprocessable',
    );
  });

  it('the same idempotency key creates one request', async () => {
    const w = await openWorld();
    const k = key();
    const a = requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 500,
      reason: 'Fees',
      idemKey: k,
    });
    const b = requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 500,
      reason: 'Fees',
      idemKey: k,
    });
    assert.equal(a, b);
    assert.equal(listAdvances(w.as('manager'), true).length, 1);
  });

  it('the limit is a setting the employer controls', async () => {
    const w = await openWorld();
    saveSettings(w.as('owner'), { ...loadSettings(w.db), advanceLimitKes: 500 });
    assert.equal(
      code(() =>
        requestAdvance(w.as('fa'), {
          workerId: w.w.h1,
          amountKes: 600,
          reason: 'Fees',
          idemKey: key(),
        }),
      ),
      'over_limit',
    );
    assert.equal(
      code(() => saveSettings(w.as('manager'), loadSettings(w.db))),
      'forbidden',
    );
    assert.equal(
      code(() => saveSettings(w.as('owner'), { ...loadSettings(w.db), recoveryCapBp: 20_000 })),
      'unprocessable',
    );
  });
});

describe('advance recovery in a pay run', () => {
  it('takes at most half of what is left and carries the rest forward (an advance larger than pay owed)', async () => {
    const w = await openWorld();
    for (const d of ['2026-11-26', '2026-11-27']) w.day('a', d, { h2: 'present' });
    const a = requestAdvance(w.as('fa'), {
      workerId: w.w.h2,
      amountKes: 3000,
      reason: 'Rent',
      idemKey: key(),
    });
    decideAdvance(w.as('manager'), a, 'approved', '');
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    const v = runView(w.as('accountant'), id);
    const line = v.lines[0];
    // gross 1,400 (two days); statutory lines apply above KES 1,000: 84 + 38.5 -> 39 + 21 = 144; left 1,256; cap 50 % = 628
    assert.equal(line?.grossKes, 1400);
    const recovery = line?.items.find((i) => i.kind === 'advance_recovery')?.amountKes;
    assert.equal(recovery, 628);
    assert.equal(line?.carriedKes, 3000 - 628);
    assert.equal(line && line.netKes > 0, true, 'the worker is still paid something');
    const info = v.exceptions.find((e) => e.kind === 'advance_carried');
    assert.equal(info?.severity, 'info');
    assert.equal(
      runView(w.as('manager'), id).canApprove,
      true,
      'carrying an advance does not block approval',
    );
    approveRun(w.as('manager'), id);
    assert.equal(outstandingFor(w.db, w.w.h2), 3000 - 628);
    assert.equal(
      verifyBooks(w.db).every((c) => c.ok),
      true,
    );
  });

  it('a superseded run releases its recovery, so the advance is not recovered twice', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const a = requestAdvance(w.as('fa'), {
      workerId: w.w.m1,
      amountKes: 1000,
      reason: 'Fees',
      idemKey: key(),
    });
    decideAdvance(w.as('manager'), a, 'approved', '');
    const r1 = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    assert.equal(outstandingFor(w.db, w.w.m1), 1000 - recoveryOf(w, r1.id));
    const { rebuildRun } = await import('../server/domain/runs.ts');
    const r2 = rebuildRun(w.as('accountant'), r1.id, {}, key());
    assert.equal(recoveryOf(w, r2.id), recoveryOf(w, r1.id));
    assert.equal(outstandingFor(w.db, w.w.m1), 1000 - recoveryOf(w, r2.id));
    assert.equal(openAdvances(w.db, w.w.m1).length, 1);
  });

  it('the database refuses a recovery larger than what is outstanding', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const a = requestAdvance(w.as('fa'), {
      workerId: w.w.m1,
      amountKes: 1000,
      reason: 'Fees',
      idemKey: key(),
    });
    decideAdvance(w.as('manager'), a, 'approved', '');
    const r1 = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    assert.throws(
      () =>
        w.db
          .prepare('INSERT INTO advance_recoveries (advance_id, run_id, amount_kes) VALUES (?,?,?)')
          .run(a, r1.id + 1, 5000),
      /(exceeds|FOREIGN)/,
    );
  });
});

const recoveryOf = (w: Awaited<ReturnType<typeof openWorld>>, runId: number): number =>
  get<{ n: number }>(
    w.db,
    'SELECT COALESCE(SUM(amount_kes),0) n FROM advance_recoveries WHERE run_id = ?',
    runId,
  )?.n ?? 0;

describe('deductions', () => {
  it('an accountant proposes with a reason, a manager decides; the proposer cannot decide', async () => {
    const w = await openWorld();
    const id = proposeDeduction(w.as('accountant'), {
      workerId: w.w.h1,
      kind: 'tool_loss',
      amountKes: 800,
      reason: 'Lost shovel',
      idemKey: key(),
    });
    assert.equal(
      code(() => decideDeduction(w.as('accountant'), id, 'approved', '')),
      'forbidden',
    );
    decideDeduction(w.as('manager'), id, 'approved', '');
    assert.equal(listDeductions(w.as('auditor'))[0]?.pending, true);
    const mine = proposeDeduction(w.as('manager'), {
      workerId: w.w.h1,
      kind: 'other',
      amountKes: 100,
      reason: 'Late fee agreed',
      idemKey: key(),
    });
    assert.equal(
      code(() => decideDeduction(w.as('manager'), mine, 'approved', '')),
      'forbidden',
    );
    decideDeduction(w.as('manager2'), mine, 'rejected', 'Not agreed');
    assert.equal(
      code(() => decideDeduction(w.as('manager2'), mine, 'approved', '')),
      'already_decided',
    );
  });

  it('needs a reason the worker can read, and a known kind; a foreman cannot propose one', async () => {
    const w = await openWorld();
    assert.equal(
      code(() =>
        proposeDeduction(w.as('accountant'), {
          workerId: w.w.h1,
          kind: 'other',
          amountKes: 100,
          reason: '',
          idemKey: key(),
        }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        proposeDeduction(w.as('accountant'), {
          workerId: w.w.h1,
          kind: 'bribe' as never,
          amountKes: 100,
          reason: 'Because',
          idemKey: key(),
        }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        proposeDeduction(w.as('fa'), {
          workerId: w.w.h1,
          kind: 'other',
          amountKes: 100,
          reason: 'Because',
          idemKey: key(),
        }),
      ),
      'forbidden',
    );
  });

  it('an approved deduction shows on the payslip with its reason and is taken once', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const id = proposeDeduction(w.as('accountant'), {
      workerId: w.w.m1,
      kind: 'tool_loss',
      amountKes: 300,
      reason: 'Lost trowel',
      idemKey: key(),
    });
    decideDeduction(w.as('manager'), id, 'approved', '');
    const r1 = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    const items = runView(w.as('accountant'), r1.id).lines[0]?.items.filter(
      (i) => i.kind === 'deduction',
    );
    assert.deepEqual(
      items?.map((i) => [i.label, i.amountKes]),
      [['Lost trowel', 300]],
    );
    approveRun(w.as('manager'), r1.id);
    assert.equal(listDeductions(w.as('auditor'))[0]?.pending, false);
  });
});
