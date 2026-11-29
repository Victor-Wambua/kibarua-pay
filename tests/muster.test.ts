import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decideMuster,
  lookupWorker,
  musterInbox,
  recentDays,
  rosterView,
  submitMuster,
} from '../server/domain/muster.ts';
import { all, get } from '../server/db/core.ts';
import { HttpError } from '../server/lib/errors.ts';
import { key, openWorld, WEEK } from './helpers.ts';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return e.code;
    throw e;
  }
  return undefined;
};

describe('muster roll: recording', () => {
  it("records a roll, snapshots each worker's daily rate, and keeps a version number", async () => {
    const w = await openWorld();
    const id = w.submit('a', '2026-11-27', {
      m1: 'present',
      h1: ['present', 600],
      h2: 'half',
      h3: 'absent',
    });
    const rows = all<{ worker_id: number; status: string; minutes: number; rate_kes: number }>(
      w.db,
      'SELECT worker_id, status, minutes, rate_kes FROM attendance_entries WHERE submission_id = ? ORDER BY worker_id',
      id,
    );
    assert.deepEqual(
      rows.map((r) => [r.status, r.minutes, r.rate_kes]),
      [
        ['present', 480, 1000],
        ['present', 600, 700],
        ['half', 240, 700],
        ['absent', 0, 700],
      ],
    );
    assert.equal(
      get<{ version: number }>(w.db, 'SELECT version FROM muster_submissions WHERE id = ?', id)
        ?.version,
      1,
    );
  });

  it('the same idempotency key sent twice (a phone resending a saved roll) writes one roll', async () => {
    const w = await openWorld();
    const input = {
      siteId: w.siteA,
      date: '2026-11-27',
      entries: [{ workerId: w.w.m1, status: 'present' as const }],
      idemKey: 'saved-on-phone-1',
    };
    const a = submitMuster(w.as('fa'), input);
    const b = submitMuster(w.as('fa'), input);
    assert.equal(a.replayed, false);
    assert.equal(b.replayed, true);
    assert.equal(a.id, b.id);
    assert.equal(get<{ n: number }>(w.db, 'SELECT COUNT(*) n FROM muster_submissions')?.n, 1);
  });

  it('a second roll for the same site and day is refused while the first is live', async () => {
    const w = await openWorld();
    w.submit('a', '2026-11-27', { m1: 'present' });
    assert.equal(
      code(() => w.submit('a', '2026-11-27', { h1: 'present' })),
      'roll_exists',
    );
  });

  it('a confirmed day is locked: a new roll for it is refused and points to a correction', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    try {
      w.submit('a', '2026-11-27', { m1: 'absent' });
      assert.fail('should refuse');
    } catch (e) {
      assert.ok(e instanceof HttpError);
      assert.match(e.message, /locked/);
    }
  });

  it('a worker marked on two sites on the same day is refused, naming the other site (failure mode)', async () => {
    const w = await openWorld();
    w.submit('a', '2026-11-27', { h1: 'present' });
    const err = (() => {
      try {
        submitMuster(w.as('fb'), {
          siteId: w.siteB,
          date: '2026-11-27',
          entries: [
            { workerId: w.w.h1, status: 'present' },
            { workerId: w.w.b1, status: 'present' },
          ],
          idemKey: key(),
        });
      } catch (e) {
        return e as HttpError;
      }
      return undefined;
    })();
    assert.equal(err?.code, 'worker_on_other_site');
    assert.match(err?.message ?? '', /Site A/);
    assert.equal(
      get<{ n: number }>(
        w.db,
        'SELECT COUNT(*) n FROM muster_submissions WHERE site_id = ?',
        w.siteB,
      )?.n,
      0,
      'nothing was written',
    );
  });

  it('the database itself refuses a worker on two live rolls (trigger), even if the service were bypassed', async () => {
    const w = await openWorld();
    w.submit('a', '2026-11-27', { h1: 'present' });
    const other = w.submit('b', '2026-11-27', { b1: 'present' });
    assert.throws(
      () =>
        w.db
          .prepare(
            `INSERT INTO attendance_entries (submission_id, site_id, date, worker_id, role_id, status, minutes, rate_kes) VALUES (?,?,?,?,?,?,?,?)`,
          )
          .run(other, w.siteB, '2026-11-27', w.w.h1, w.roles.helper, 'present', 480, 700),
      /another live roll/,
    );
  });

  it('refuses future days, days too far back, empty rolls, duplicates and late without hours', async () => {
    const w = await openWorld();
    const base = { siteId: w.siteA, idemKey: key() };
    const one = [{ workerId: w.w.m1, status: 'present' as const }];
    const tryIt = (over: object) =>
      code(() =>
        submitMuster(w.as('fa'), {
          ...base,
          idemKey: key(),
          date: '2026-11-27',
          entries: one,
          ...over,
        }),
      );
    assert.equal(tryIt({ date: '2026-11-29' }), 'unprocessable');
    assert.equal(tryIt({ date: '2026-11-01' }), 'unprocessable');
    assert.equal(tryIt({ date: 'nope' }), 'unprocessable');
    assert.equal(tryIt({ entries: [] }), 'unprocessable');
    assert.equal(tryIt({ entries: [...one, ...one] }), 'unprocessable');
    assert.equal(tryIt({ entries: [{ workerId: w.w.m1, status: 'late' }] }), 'unprocessable');
    assert.equal(
      tryIt({ entries: [{ workerId: w.w.m1, status: 'half', minutes: 300 }] }),
      'unprocessable',
    );
    assert.equal(
      tryIt({ entries: [{ workerId: w.w.m1, status: 'present', minutes: 2000 }] }),
      'unprocessable',
    );
    assert.equal(tryIt({ entries: [{ workerId: 999, status: 'present' }] }), 'not_found');
  });

  it('a foreman can only record for their own site (another site looks like it does not exist)', async () => {
    const w = await openWorld();
    assert.equal(
      code(() =>
        submitMuster(w.as('fb'), {
          siteId: w.siteA,
          date: '2026-11-27',
          entries: [{ workerId: w.w.m1, status: 'present' }],
          idemKey: key(),
        }),
      ),
      'not_found',
    );
    assert.equal(
      code(() => rosterView(w.as('fb'), w.siteA, '2026-11-27')),
      'not_found',
    );
    assert.equal(
      code(() => recentDays(w.as('fb'), w.siteA)),
      'not_found',
    );
  });

  it('accountant, auditor and workers cannot record a roll', async () => {
    const w = await openWorld();
    for (const k of ['accountant', 'auditor', 'owner'] as const)
      assert.equal(
        code(() =>
          submitMuster(w.as(k), {
            siteId: w.siteA,
            date: '2026-11-27',
            entries: [{ workerId: w.w.m1, status: 'present' }],
            idemKey: key(),
          }),
        ),
        'forbidden',
        k,
      );
    assert.equal(
      code(() =>
        submitMuster(w.worker(w.w.m1), {
          siteId: w.siteA,
          date: '2026-11-27',
          entries: [{ workerId: w.w.m1, status: 'present' }],
          idemKey: key(),
        }),
      ),
      'forbidden',
    );
  });

  it('an inactive worker cannot be put on a roll', async () => {
    const w = await openWorld();
    w.db.prepare('UPDATE workers SET active = 0 WHERE id = ?').run(w.w.h3);
    assert.equal(
      code(() => w.submit('a', '2026-11-27', { h3: 'present' })),
      'unprocessable',
    );
  });
});

describe('two-person attendance check', () => {
  it('the manager confirms and the day locks; the foreman cannot confirm', async () => {
    const w = await openWorld();
    const id = w.submit('a', '2026-11-27', { m1: 'present' });
    assert.equal(
      code(() => decideMuster(w.as('fa'), id, 'confirmed', '')),
      'forbidden',
    );
    decideMuster(w.as('manager'), id, 'confirmed', '');
    assert.equal(
      get<{ status: string }>(w.db, 'SELECT status FROM muster_submissions WHERE id = ?', id)
        ?.status,
      'confirmed',
    );
  });

  it('the same user cannot record and confirm: manager records, a different manager confirms', async () => {
    const w = await openWorld();
    const id = submitMuster(w.as('manager'), {
      siteId: w.siteA,
      date: '2026-11-27',
      entries: [{ workerId: w.w.m1, status: 'present' }],
      idemKey: key(),
    }).id;
    assert.equal(
      code(() => decideMuster(w.as('manager'), id, 'confirmed', '')),
      'forbidden',
    );
    decideMuster(w.as('manager2'), id, 'confirmed', '');
  });

  it('the database refuses a self-confirmation even when the service layer is bypassed', async () => {
    const w = await openWorld();
    const id = w.submit('a', '2026-11-27', { m1: 'present' });
    assert.throws(
      () =>
        w.db
          .prepare(
            `UPDATE muster_submissions SET status = 'confirmed', decided_by = 2, decided_at = 1 WHERE id = ?`,
          )
          .run(id),
      /(person who recorded|CHECK constraint)/,
    );
  });

  it('a day confirmed twice is refused the second time (failure mode)', async () => {
    const w = await openWorld();
    const id = w.submit('a', '2026-11-27', { m1: 'present' });
    decideMuster(w.as('manager'), id, 'confirmed', '');
    assert.equal(
      code(() => decideMuster(w.as('manager2'), id, 'confirmed', '')),
      'already_decided',
    );
    assert.equal(
      code(() => decideMuster(w.as('manager2'), id, 'flagged', 'late note')),
      'already_decided',
    );
  });

  it('a decided roll cannot be changed back (trigger)', async () => {
    const w = await openWorld();
    const id = w.day('a', '2026-11-27', { m1: 'present' });
    assert.throws(() =>
      w.db
        .prepare(
          `UPDATE muster_submissions SET status = 'submitted', decided_by = NULL WHERE id = ?`,
        )
        .run(id),
    );
    assert.throws(
      () => w.db.prepare('DELETE FROM muster_submissions WHERE id = ?').run(id),
      /cannot be deleted/,
    );
    assert.throws(
      () =>
        w.db
          .prepare(
            'UPDATE attendance_entries SET minutes = 100, status = ? WHERE submission_id = ?',
          )
          .run('late', id),
      /append-only/,
    );
  });

  it('flagging needs a note, frees the day for a new version, and the old version stays on record', async () => {
    const w = await openWorld();
    const id = w.submit('a', '2026-11-27', { m1: 'present', h1: 'present' });
    assert.equal(
      code(() => decideMuster(w.as('manager'), id, 'flagged', ' ')),
      'unprocessable',
    );
    decideMuster(w.as('manager'), id, 'flagged', 'Achieng was not on site');
    const v2 = submitMuster(w.as('fa'), {
      siteId: w.siteA,
      date: '2026-11-27',
      entries: [
        { workerId: w.w.m1, status: 'present' },
        { workerId: w.w.h1, status: 'absent' },
      ],
      idemKey: key(),
    });
    assert.equal(v2.version, 2);
    const view = rosterView(w.as('fa'), w.siteA, '2026-11-27');
    assert.equal(view.roll?.version, 2);
    assert.equal(view.roll?.status, 'submitted');
    assert.equal(
      get<{ n: number }>(
        w.db,
        'SELECT COUNT(*) n FROM muster_submissions WHERE status = ?',
        'flagged',
      )?.n,
      1,
    );
  });

  it('the inbox lists waiting rolls oldest first and marks the ones the viewer recorded', async () => {
    const w = await openWorld();
    w.submit('a', '2026-11-26', { m1: 'present', h1: ['present', 600] });
    submitMuster(w.as('manager'), {
      siteId: w.siteB,
      date: '2026-11-27',
      entries: [{ workerId: w.w.b1, status: 'present' }],
      idemKey: key(),
    });
    const inbox = musterInbox(w.as('manager'));
    assert.deepEqual(
      inbox.map((r) => [r.date, r.mine, r.present, r.overtimeMinutes]),
      [
        ['2026-11-26', false, 2, 120],
        ['2026-11-27', true, 1, 0],
      ],
    );
  });

  it("the roster shows who is already on another site's roll", async () => {
    const w = await openWorld();
    w.submit('b', '2026-11-27', { b1: 'present' });
    const view = rosterView(w.as('fa'), w.siteA, '2026-11-27');
    assert.equal(view.workers.length, 4);
    assert.equal(view.open, true);
    assert.equal(lookupWorker(w.as('fa'), 'w1005').siteName, 'Site B');
    assert.equal(
      code(() => lookupWorker(w.as('fa'), 'W9999')),
      'not_found',
    );
    const b = rosterView(w.as('fb'), w.siteB, '2026-11-27');
    assert.equal(b.workers[0]?.status, 'present');
    assert.equal(b.roll?.status, 'submitted');
  });

  it('recentDays summarises each day with what became of its roll', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present', h1: 'half', h2: ['late', 420], h3: 'absent' });
    w.submit('a', '2026-11-26', { m1: ['present', 660] });
    const days = recentDays(w.as('fa'), w.siteA, 4);
    assert.equal(days.length, 4);
    assert.equal(days[0]?.date, '2026-11-28');
    assert.equal(days[0]?.status, 'none');
    assert.deepEqual(
      [days[1]?.status, days[1]?.present, days[1]?.half, days[1]?.late, days[1]?.absent],
      ['confirmed', 1, 1, 1, 1],
    );
    assert.deepEqual([days[2]?.status, days[2]?.overtimeMinutes], ['submitted', 180]);
  });
});

describe('days across a week', () => {
  it('seven days of rolls are independent', async () => {
    const w = await openWorld();
    for (const d of WEEK) if (d !== '2026-11-22') w.day('a', d, { m1: 'present' });
    assert.equal(
      get<{ n: number }>(
        w.db,
        `SELECT COUNT(*) n FROM muster_submissions WHERE status = 'confirmed'`,
      )?.n,
      6,
    );
  });
});
