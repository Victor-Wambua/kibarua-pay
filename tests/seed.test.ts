import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApp } from '../server/app.ts';
import { openNodeDb } from '../server/db/nodeSqlite.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { hashSecret } from '../server/lib/crypto.ts';
import {
  DEMO_PIN,
  DEMO_STAFF,
  DEMO_WORKERS,
  DEMO_WORKER_LOGINS,
  seedDemo,
} from '../server/seed/seed.ts';
import { startOfNairobiDay } from '../shared/time.ts';
import { Client, TEST_CONFIG } from './httpHelpers.ts';

/** Seed the demo as if the page was opened at 09:30 Nairobi on `date`, behind the real app with a movable clock. */
async function demo(date: string) {
  let now = startOfNairobiDay(date) + 9.5 * 3_600_000;
  const db = openNodeDb();
  const pinHash = await hashSecret(DEMO_PIN, 1000);
  await seedDemo(db, { now, config: TEST_CONFIG, pinHash });
  const app = createApp({ db, config: TEST_CONFIG, now: () => now });
  const login = async (username: string) => {
    const c = new Client(app);
    const r = await c.signIn(username, DEMO_PIN);
    assert.equal(r.status, 200, username);
    return c;
  };
  return { db, app, login, advance: (ms: number) => (now += ms), today: date };
}

describe('the demo seed', () => {
  it('builds four weeks of history whose books verify, on every day of the week', async () => {
    for (const date of [
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
    ]) {
      const d = await demo(date);
      const bad = verifyBooks(d.db).filter((c) => !c.ok);
      assert.deepEqual(bad, [], date);
      assert.equal((d.db.prepare('SELECT COUNT(*) n FROM workers').get() as { n: number }).n, 42);
    }
  });

  it('is deterministic for a given day', async () => {
    const a = await demo('2026-11-25');
    const b = await demo('2026-11-25');
    const digest = (db: ReturnType<typeof openNodeDb>) =>
      JSON.stringify(
        db
          .prepare('SELECT worker_id, date, status, minutes FROM attendance_entries ORDER BY id')
          .all(),
      );
    assert.equal(digest(a.db), digest(b.db));
  });

  it('lists the demo accounts and workers the sign-in page shows', async () => {
    assert.equal(DEMO_STAFF.length, 6);
    assert.equal(DEMO_WORKERS.length, 42);
    for (const no of DEMO_WORKER_LOGINS) assert.ok(DEMO_WORKERS.some((w) => w.no === no));
    assert.equal(DEMO_WORKERS.find((w) => w.no === 'W1007')?.phone, '0700000000');
  });

  it('every demo phone is invented: a reserved-looking 0700 000 range', () => {
    for (const w of DEMO_WORKERS) assert.match(w.phone, /^0700000\d{3}$/);
  });
});

describe('seed timestamps come from the demo clock', () => {
  const TABLES: [string, string[]][] = [
    ['muster_submissions', ['submitted_at', 'decided_at']],
    ['corrections', ['requested_at', 'decided_at']],
    ['advances', ['requested_at', 'decided_at']],
    ['deductions', ['proposed_at', 'decided_at']],
    ['disputes', ['created_at', 'resolved_at']],
    ['pay_runs', ['prepared_at', 'approved_at']],
    ['acknowledgements', ['at']],
    ['payout_attempts', ['at']],
    ['journal_entries', ['at']],
    ['audit_log', ['at']],
  ];
  it('nothing seeded is stamped later than "now", at any time of day, and a roll submitted now is later than all of it', async () => {
    for (const [date, hour] of [
      ['2026-11-27', 0.5],
      ['2026-11-28', 3],
      ['2026-11-29', 9.5],
      ['2026-11-30', 23.75],
    ] as const) {
      let now = startOfNairobiDay(date) + hour * 3_600_000;
      const db = openNodeDb();
      await seedDemo(db, { now, config: TEST_CONFIG, pinHash: await hashSecret(DEMO_PIN, 1000) });
      for (const [table, cols] of TABLES)
        for (const col of cols) {
          const late = db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${col} > ?`).get(now) as {
            n: number;
          };
          assert.equal(late.n, 0, `${table}.${col} has a stamp after now (${date} ${hour})`);
        }
      const app = createApp({ db, config: TEST_CONFIG, now: () => now });
      const c = new Client(app);
      assert.equal((await c.signIn('foreman', DEMO_PIN)).status, 200);
      const sites = (await c.get('/api/sites')).body.data as { id: number }[];
      const roster = (await c.get(`/api/muster?siteId=${sites[0]?.id}&date=${date}`)).body.data;
      now += 60_000;
      const sent = await c.post('/api/muster', {
        siteId: sites[0]?.id,
        date,
        entries: roster.workers
          .slice(0, 3)
          .map((w: { workerId: number }) => ({ workerId: w.workerId, status: 'present' })),
      });
      assert.equal(sent.status, 201);
      const latest = db
        .prepare(`SELECT MAX(at) m FROM audit_log WHERE action != 'muster.submit'`)
        .get() as { m: number };
      assert.ok(latest.m <= now - 60_000);
    }
  });
});

describe('the guided path ("Try this") works from first load, on every day of the week', () => {
  for (const date of [
    '2026-11-23',
    '2026-11-24',
    '2026-11-25',
    '2026-11-26',
    '2026-11-27',
    '2026-11-28',
    '2026-11-29',
  ]) {
    it(`start on ${date}`, async () => {
      const d = await demo(date);
      // 1. foreman: morning muster, a half day and a late arrival
      const foreman = await d.login('foreman');
      const sites = (await foreman.get('/api/sites')).body.data as { id: number; name: string }[];
      assert.equal(sites.length, 1);
      const roster = (await foreman.get(`/api/muster?siteId=${sites[0]?.id}&date=${date}`)).body
        .data;
      assert.equal(roster.workers.length, 30);
      assert.equal(roster.open, true);
      const entries = roster.workers.map(
        (w: { workerId: number; workerNo: string }, i: number) => ({
          workerId: w.workerId,
          status: i === 3 ? 'half' : i === 5 ? 'late' : 'present',
          ...(i === 5 ? { minutes: 390 } : {}),
        }),
      );
      const sent = await foreman.post('/api/muster', { siteId: sites[0]?.id, date, entries });
      assert.equal(sent.status, 201);
      // 2. the foreman cannot confirm their own day; the manager does
      assert.equal(
        (await foreman.post(`/api/muster/${sent.body.data.id}/decide`, { decision: 'confirmed' }))
          .status,
        403,
      );
      const manager = await d.login('manager');
      const inbox = (await manager.get('/api/muster/inbox')).body.data as {
        id: number;
        mine: boolean;
      }[];
      assert.ok(inbox.some((r) => r.id === sent.body.data.id));
      assert.equal(
        (await manager.post(`/api/muster/${sent.body.data.id}/decide`, { decision: 'confirmed' }))
          .status,
        200,
      );
      // yesterday's waiting roll too, when there is one
      for (const r of (await manager.get('/api/muster/inbox')).body.data as { id: number }[])
        await manager.post(`/api/muster/${r.id}/decide`, { decision: 'confirmed' });
      // 3. approve the pending advance request
      const adv = (
        (await manager.get('/api/advances?open=1')).body.data as { id: number; workerNo: string }[]
      ).find((a) => a.workerNo === 'W1025');
      assert.ok(adv, 'a pending advance request exists');
      assert.equal(
        (await manager.post(`/api/advances/${adv?.id}/decide`, { decision: 'approved' })).status,
        200,
      );
      // 4. the accountant prepares the latest week and sees an exception for a negative net
      const accountant = await d.login('accountant');
      const periods = (await accountant.get('/api/runs/periods')).body.data as {
        siteId: number;
        periodEnd: string;
        state: string;
      }[];
      const target = periods.find((p) => p.siteId === sites[0]?.id && p.state === 'none');
      assert.ok(target);
      const prepared = await accountant.post('/api/runs/prepare', {
        siteId: target?.siteId,
        periodEnd: target?.periodEnd,
      });
      assert.equal(prepared.status, 201, JSON.stringify(prepared.body));
      let run = (await accountant.get(`/api/runs/${prepared.body.data.id}`)).body.data;
      const neg = run.exceptions.find((e: { kind: string }) => e.kind === 'negative_net');
      assert.ok(neg, 'a negative-net exception');
      assert.equal(neg.severity, 'blocking');
      assert.equal(run.canApprove, false);
      // 5. resolve it, try to approve your own run, be refused; approve as the manager
      const rebuilt = await accountant.post(`/api/runs/${run.run.id}/rebuild`, {
        deferDeductionIds: [neg.refId],
      });
      assert.equal(rebuilt.status, 201);
      run = (await accountant.get(`/api/runs/${rebuilt.body.data.id}`)).body.data;
      assert.deepEqual(
        run.exceptions.filter((e: { severity: string }) => e.severity === 'blocking'),
        [],
      );
      const own = await accountant.post(`/api/runs/${run.run.id}/approve`, {});
      assert.equal(own.status, 403);
      assert.match(own.body.error.message, /prepared this run/);
      assert.equal((await manager.post(`/api/runs/${run.run.id}/approve`, {})).status, 200);
      // 6. simulated payout: exactly one rejected line
      const payout = await accountant.post(`/api/runs/${run.run.id}/payout`, {});
      assert.equal(payout.body.data.rejected, 1);
      assert.ok(payout.body.data.paid > 10);
      const queue = (await accountant.get('/api/payouts/exceptions')).body.data as {
        workerNo: string;
        reasonCode: string;
      }[];
      assert.deepEqual(
        queue.map((q) => [q.workerNo, q.reasonCode]),
        [['W1007', 'unregistered_number']],
      );
      // 7. a worker opens the payslip and acknowledges it
      const worker = new Client(d.app);
      const login = await worker.post('/api/auth/worker-login', {
        workerNo: 'W1004',
        phone: '0700000104',
      });
      assert.equal(login.status, 200);
      worker.csrf = login.body.data.csrf;
      const home = (await worker.get('/api/me/home')).body.data;
      const slip = home.payslips.find(
        (s: { periodEnd: string }) => s.periodEnd === target?.periodEnd,
      );
      assert.ok(slip, 'the new payslip is there');
      assert.equal((await worker.post(`/api/payslips/${slip.id}/acknowledge`, {})).status, 200);
      assert.deepEqual(
        verifyBooks(d.db).filter((c) => !c.ok),
        [],
      );
    });
  }
});
