import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { get } from '../server/db/core.ts';
import {
  decideDuplicate,
  distance,
  duplicateCandidates,
  ghostCheck,
  nameKey,
} from '../server/domain/review.ts';
import { decideAdvance, requestAdvance } from '../server/domain/charges.ts';
import { HttpError } from '../server/lib/errors.ts';
import { key, openWorld } from './helpers.ts';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return e.code;
    throw e;
  }
  return undefined;
};

describe('name matching', () => {
  it('treats common mis-spellings as the same key', () => {
    assert.equal(nameKey('Wanjiku'), nameKey('wanjiku '));
    assert.equal(nameKey('Phillip'), nameKey('Filip'));
    assert.equal(nameKey('Mutuaa'), nameKey('Mutua'));
    assert.equal(nameKey('Kamau!'), 'kamau');
  });
  it('edit distance', () => {
    assert.equal(distance('wanjiku', 'wanjiko'), 1);
    assert.equal(distance('abc', 'abc'), 0);
    assert.equal(distance('', 'abc'), 3);
    assert.equal(distance('kitten', 'sitting'), 3);
  });
});

describe('duplicate-worker review queue (suggests, never merges)', () => {
  it('suggests a same-phone pair and a near-identical name on one site, and nothing else', async () => {
    const w = await openWorld();
    w.db.prepare('UPDATE workers SET first_name = ? WHERE id = ?').run('Wanjiko', w.w.h2);
    w.db.prepare('UPDATE workers SET first_name = ? WHERE id = ?').run('Wanjiku', w.w.h1);
    w.db
      .prepare(
        'UPDATE workers SET phone_hash = (SELECT phone_hash FROM workers WHERE id = ?) WHERE id = ?',
      )
      .run(w.w.m1, w.w.b1);
    const pairs = duplicateCandidates(w.as('manager'));
    const summary = pairs.map((p) => [p.a.workerNo, p.b.workerNo, p.reasons.join('|')]);
    assert.deepEqual(summary, [
      ['W1001', 'W1005', 'Same phone number'],
      ['W1002', 'W1003', 'Very similar first name on the same site'],
    ]);
    assert.equal(
      w.db.prepare('SELECT COUNT(*) n FROM workers').get() &&
        get<{ n: number }>(w.db, 'SELECT COUNT(*) n FROM workers')?.n,
      5,
      'nothing was merged or removed',
    );
  });

  it('a similar name on different sites is not suggested', async () => {
    const w = await openWorld();
    w.db.prepare('UPDATE workers SET first_name = ? WHERE id = ?').run('Chebet', w.w.h1);
    assert.deepEqual(duplicateCandidates(w.as('manager')), []);
  });

  it('"different people" stops the suggestion; "same person" retires the chosen record and keeps its history', async () => {
    const w = await openWorld();
    w.db
      .prepare('UPDATE workers SET first_name = ? WHERE id IN (?, ?)')
      .run('Achieng', w.w.h1, w.w.h2);
    const a = w.w.h1;
    const b = w.w.h2;
    assert.equal(duplicateCandidates(w.as('auditor')).length, 1);
    assert.equal(
      code(() =>
        decideDuplicate(w.as('auditor'), {
          workerA: a,
          workerB: b,
          decision: 'different_people',
          note: '',
        }),
      ),
      'forbidden',
    );
    assert.equal(
      code(() =>
        decideDuplicate(w.as('manager'), {
          workerA: a,
          workerB: b,
          decision: 'same_person',
          note: '',
        }),
      ),
      'unprocessable',
    );
    w.day('a', '2026-11-27', { h2: 'present' });
    decideDuplicate(w.as('manager'), {
      workerA: b,
      workerB: a,
      decision: 'same_person',
      retireWorkerId: b,
      note: 'Same man, two numbers',
    });
    assert.equal(
      get<{ active: number }>(w.db, 'SELECT active FROM workers WHERE id = ?', b)?.active,
      0,
    );
    assert.equal(
      get<{ n: number }>(w.db, 'SELECT COUNT(*) n FROM attendance_entries WHERE worker_id = ?', b)
        ?.n,
      1,
      'history stays',
    );
    assert.equal(duplicateCandidates(w.as('manager')).length, 0);
    assert.equal(
      code(() =>
        decideDuplicate(w.as('manager'), {
          workerA: a,
          workerB: b,
          decision: 'different_people',
          note: '',
        }),
      ),
      'already_reviewed',
    );
    assert.throws(() => w.db.prepare('DELETE FROM duplicate_reviews').run(), /append-only/);
    assert.equal(
      code(() => w.submit('a', '2026-11-26', { h2: 'present' })),
      'unprocessable',
      'a retired worker cannot be put on a roll',
    );
  });

  it('refuses a pair of the same worker and an unknown worker', async () => {
    const w = await openWorld();
    assert.equal(
      code(() =>
        decideDuplicate(w.as('manager'), {
          workerA: 1,
          workerB: 1,
          decision: 'different_people',
          note: '',
        }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        decideDuplicate(w.as('manager'), {
          workerA: 1,
          workerB: 99,
          decision: 'different_people',
          note: '',
        }),
      ),
      'not_found',
    );
  });
});

describe('ghost-worker check', () => {
  it('flags a worker who was advanced money but has no confirmed attendance in 14 days; not one who works', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const g = requestAdvance(w.as('fa'), {
      workerId: w.w.h1,
      amountKes: 500,
      reason: 'Fees',
      idemKey: key(),
    });
    decideAdvance(w.as('manager'), g, 'approved', '');
    const k = requestAdvance(w.as('fa'), {
      workerId: w.w.m1,
      amountKes: 500,
      reason: 'Fees',
      idemKey: key(),
    });
    decideAdvance(w.as('manager'), k, 'approved', '');
    const rows = ghostCheck(w.as('auditor'));
    assert.deepEqual(
      rows.map((r) => [r.workerNo, r.lastConfirmedDay]),
      [['W1002', null]],
    );
    assert.match(rows[0]?.reason ?? '', /advance was approved/);
    assert.equal(
      code(() => ghostCheck(w.as('accountant'))),
      'forbidden',
    );
    // an old attendance day does not count as recent
    w.clock.set('2027-01-10', 9);
    assert.equal(ghostCheck(w.as('auditor')).length, 0, 'the advance is now older than 28 days');
  });
});
