import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import {
  decideCorrection,
  effectiveDays,
  listCorrections,
  requestCorrection,
} from '../server/domain/attendance.ts';
import { HttpError } from '../server/lib/errors.ts';
import { key, openWorld, type World } from './helpers.ts';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return e.code;
    throw e;
  }
  return undefined;
};

const entryOf = (w: World, worker: number, date: string): number =>
  get<{ id: number }>(
    w.db,
    'SELECT id FROM attendance_entries WHERE worker_id = ? AND date = ?',
    worker,
    date,
  )?.id as number;

describe('corrections to a confirmed day', () => {
  it('lay a new entry over the day without editing it; the latest confirmed one wins', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const e = entryOf(w, w.w.m1, '2026-11-27');
    const c1 = requestCorrection(w.as('fa'), {
      entryId: e,
      status: 'late',
      minutes: 300,
      reason: 'Left early',
      idemKey: key(),
    });
    decideCorrection(w.as('manager'), c1, 'confirmed', '');
    const c2 = requestCorrection(w.as('fa'), {
      entryId: e,
      status: 'late',
      minutes: 420,
      reason: 'Left later than I said',
      idemKey: key(),
    });
    decideCorrection(w.as('manager2'), c2, 'confirmed', '');
    const day = effectiveDays(w.db, { from: '2026-11-27', to: '2026-11-27' })[0];
    assert.deepEqual([day?.status, day?.minutes, day?.corrected], ['late', 420, true]);
    assert.equal(
      get<{ status: string; minutes: number }>(
        w.db,
        'SELECT status, minutes FROM attendance_entries WHERE id = ?',
        e,
      )?.minutes,
      480,
      'the original entry is untouched',
    );
  });

  it('a rejected correction changes nothing and needs a note', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const c = requestCorrection(w.as('fa'), {
      entryId: entryOf(w, w.w.m1, '2026-11-27'),
      status: 'absent',
      reason: 'Not there',
      idemKey: key(),
    });
    assert.equal(
      code(() => decideCorrection(w.as('manager'), c, 'rejected', '')),
      'unprocessable',
    );
    decideCorrection(w.as('manager'), c, 'rejected', 'The gate log shows him');
    assert.equal(
      effectiveDays(w.db, { from: '2026-11-27', to: '2026-11-27' })[0]?.status,
      'present',
    );
    assert.equal(
      code(() => decideCorrection(w.as('manager2'), c, 'confirmed', '')),
      'already_decided',
    );
    assert.equal(
      code(() => decideCorrection(w.as('manager'), 999, 'confirmed', '')),
      'not_found',
    );
  });

  it('the requester cannot decide it (service and database); only a manager decides', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const c = requestCorrection(w.as('manager'), {
      entryId: entryOf(w, w.w.m1, '2026-11-27'),
      status: 'half',
      reason: 'Left at noon',
      idemKey: key(),
    });
    assert.equal(
      code(() => decideCorrection(w.as('manager'), c, 'confirmed', '')),
      'forbidden',
    );
    assert.throws(
      () =>
        w.db
          .prepare(
            `UPDATE corrections SET state = 'confirmed', decided_by = 4, decided_at = 1 WHERE id = ?`,
          )
          .run(c),
      /(requester|CHECK constraint)/,
    );
    assert.equal(
      code(() => decideCorrection(w.as('accountant'), c, 'confirmed', '')),
      'forbidden',
    );
    decideCorrection(w.as('manager2'), c, 'confirmed', '');
  });

  it('refuses what cannot be corrected: unknown or unconfirmed days, no change, bad figures, a second open request', async () => {
    const w = await openWorld();
    const waiting = w.submit('a', '2026-11-26', { m1: 'present' });
    w.day('a', '2026-11-27', { m1: 'present', h1: 'half' });
    const req = (o: object) => () =>
      requestCorrection(w.as('fa'), {
        entryId: entryOf(w, w.w.m1, '2026-11-27'),
        status: 'half',
        reason: 'Left at noon',
        idemKey: key(),
        ...o,
      });
    assert.equal(code(req({ entryId: 999 })), 'not_found');
    assert.equal(code(req({ entryId: entryOf(w, w.w.m1, '2026-11-26') })), 'not_confirmed');
    assert.equal(
      code(req({ status: 'present' })),
      'unprocessable',
      'that is what the day already says',
    );
    assert.equal(code(req({ status: 'half', minutes: 300 })), 'unprocessable');
    assert.equal(code(req({ status: 'present', minutes: 5000 })), 'unprocessable');
    assert.equal(code(req({ status: 'weekend' as never })), 'unprocessable');
    assert.equal(code(req({ reason: ' ' })), 'unprocessable');
    assert.equal(
      code(() =>
        requestCorrection(w.as('fb'), {
          entryId: entryOf(w, w.w.m1, '2026-11-27'),
          status: 'half',
          reason: 'Not my site',
          idemKey: key(),
        }),
      ),
      'not_found',
    );
    assert.equal(
      code(() =>
        requestCorrection(w.as('accountant'), {
          entryId: entryOf(w, w.w.m1, '2026-11-27'),
          status: 'half',
          reason: 'No',
          idemKey: key(),
        }),
      ),
      'forbidden',
    );
    const k = key();
    const one = requestCorrection(w.as('fa'), {
      entryId: entryOf(w, w.w.m1, '2026-11-27'),
      status: 'half',
      reason: 'Left at noon',
      idemKey: k,
    });
    assert.equal(
      requestCorrection(w.as('fa'), {
        entryId: entryOf(w, w.w.m1, '2026-11-27'),
        status: 'half',
        reason: 'Left at noon',
        idemKey: k,
      }),
      one,
    );
    assert.equal(code(req({ status: 'absent', reason: 'Actually absent' })), 'correction_open');
    assert.ok(waiting);
  });

  it("shows foremen their own site's corrections and staff all of them", async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    w.day('b', '2026-11-27', { b1: 'present' });
    requestCorrection(w.as('fa'), {
      entryId: entryOf(w, w.w.m1, '2026-11-27'),
      status: 'half',
      reason: 'Left at noon',
      idemKey: key(),
    });
    requestCorrection(w.as('fb'), {
      entryId: entryOf(w, w.w.b1, '2026-11-27'),
      status: 'half',
      reason: 'Left at noon',
      idemKey: key(),
    });
    assert.equal(listCorrections(w.as('fa')).length, 1);
    assert.equal(listCorrections(w.as('manager'), 'requested').length, 2);
    assert.equal(listCorrections(w.as('manager'))[0]?.mine, false);
    assert.equal(listCorrections(w.as('fa'))[0]?.mine, true);
    assert.equal(
      code(() => listCorrections(w.worker(w.w.h1))),
      'forbidden',
    );
    assert.equal(all(w.db, 'SELECT * FROM corrections').length, 2);
  });
});
