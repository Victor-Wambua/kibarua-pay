import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { get } from '../server/db/core.ts';
import { rig } from './httpHelpers.ts';

const roll = (r: Awaited<ReturnType<typeof rig>>, over: object = {}) => ({
  siteId: r.w.siteA,
  date: '2026-11-27',
  entries: [{ workerId: r.w.w.m1, status: 'present' }],
  ...over,
});

describe('HTTP: idempotency and double submit', () => {
  it('the same key and body replay the first answer and write once', async () => {
    const r = await rig();
    const c = await r.client('fa');
    const a = await c.post('/api/muster', roll(r), { 'Idempotency-Key': 'key-0001-abc' });
    const b = await c.post('/api/muster', roll(r), { 'Idempotency-Key': 'key-0001-abc' });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(b.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual(a.body, b.body);
    assert.equal(get<{ n: number }>(r.w.db, 'SELECT COUNT(*) n FROM muster_submissions')?.n, 1);
  });

  it('the same key with a different body is refused', async () => {
    const r = await rig();
    const c = await r.client('fa');
    await c.post('/api/muster', roll(r), { 'Idempotency-Key': 'key-0002-abc' });
    const b = await c.post(
      '/api/muster',
      roll(r, { entries: [{ workerId: r.w.w.h1, status: 'present' }] }),
      { 'Idempotency-Key': 'key-0002-abc' },
    );
    assert.equal(b.status, 409);
    assert.equal(b.body.error.code, 'idempotency_conflict');
  });

  it('a create without a key is refused', async () => {
    const r = await rig();
    const c = await r.client('fa');
    const res = await c.call('POST', '/api/muster', roll(r), { 'Idempotency-Key': '' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'idempotency_key_required');
  });

  it('two requests with the same key at once write one roll (concurrent double submit)', async () => {
    const r = await rig();
    const c = await r.client('fa');
    const [a, b] = await Promise.all([
      c.post('/api/muster', roll(r), { 'Idempotency-Key': 'key-0003-abc' }),
      c.post('/api/muster', roll(r), { 'Idempotency-Key': 'key-0003-abc' }),
    ]);
    assert.deepEqual([a.status, b.status], [201, 201]);
    assert.equal(get<{ n: number }>(r.w.db, 'SELECT COUNT(*) n FROM muster_submissions')?.n, 1);
  });

  it('two different keys for the same day: one wins, the other is told the day has a roll (race on one resource)', async () => {
    const r = await rig();
    const c = await r.client('fa');
    const [a, b] = await Promise.all([
      c.post('/api/muster', roll(r), { 'Idempotency-Key': 'key-0004-aaa' }),
      c.post('/api/muster', roll(r), { 'Idempotency-Key': 'key-0004-bbb' }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    assert.equal(get<{ n: number }>(r.w.db, 'SELECT COUNT(*) n FROM muster_submissions')?.n, 1);
  });

  it('two managers confirming the same roll at once: one confirms, one is told it is decided', async () => {
    const r = await rig();
    const id = r.w.submit('a', '2026-11-27', { m1: 'present' });
    const m1 = await r.client('manager');
    const m2 = await r.client('manager2');
    const [a, b] = await Promise.all([
      m1.post(`/api/muster/${id}/decide`, { decision: 'confirmed' }),
      m2.post(`/api/muster/${id}/decide`, { decision: 'confirmed' }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  });

  it('two accountants preparing the same week at once: one run only', async () => {
    const r = await rig();
    r.w.day('a', '2026-11-27', { m1: 'present' });
    const a1 = await r.client('accountant');
    const a2 = await r.client('accountant2');
    const [x, y] = await Promise.all([
      a1.post('/api/runs/prepare', { siteId: r.w.siteA, periodEnd: '2026-11-27' }),
      a2.post('/api/runs/prepare', { siteId: r.w.siteA, periodEnd: '2026-11-27' }),
    ]);
    assert.deepEqual([x.status, y.status].sort(), [201, 409]);
    assert.equal(get<{ n: number }>(r.w.db, 'SELECT COUNT(*) n FROM pay_runs')?.n, 1);
  });
});

describe('HTTP: validation and errors', () => {
  it('rejects unknown fields, non-JSON, wrong types, oversize bodies and fractional shillings', async () => {
    const r = await rig();
    const c = await r.client('fa');
    const bad = (body: unknown, headers = {}) =>
      c.call('POST', '/api/advances', body, {
        'Idempotency-Key': `key-${Math.random()}-xx`,
        ...headers,
      });
    assert.equal(
      (await bad({ workerId: r.w.w.m1, amountKes: 500, reason: 'fees', extra: 1 })).body.error
        .field,
      'extra',
    );
    assert.equal((await bad('not json')).status, 400);
    assert.equal((await bad([1, 2])).status, 400);
    assert.equal(
      (await bad({ workerId: r.w.w.m1, amountKes: 500.5, reason: 'fees' })).body.error.field,
      'amountKes',
    );
    assert.equal(
      (await bad({ workerId: r.w.w.m1, amountKes: '500', reason: 'fees' })).body.error.field,
      'amountKes',
    );
    assert.equal((await bad({ workerId: r.w.w.m1, amountKes: -5, reason: 'fees' })).status, 400);
    assert.equal((await bad({ workerId: 'abc', amountKes: 500, reason: 'fees' })).status, 400);
    const huge = await bad({ workerId: r.w.w.m1, amountKes: 500, reason: 'x'.repeat(2_000_000) });
    assert.equal(huge.status, 413);
  });

  it('never leaks internals: an unexpected failure is a generic 500 with no stack', async () => {
    const r = await rig();
    const c = await r.client('manager');
    r.w.db.exec('DROP TABLE advances');
    const res = await c.get('/api/advances');
    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, 'internal');
    assert.equal(JSON.stringify(res.body).includes('advances'), false);
  });

  it('an unknown route is a plain 404', async () => {
    const r = await rig();
    const c = await r.client('manager');
    const res = await c.get('/api/nothing-here');
    assert.equal(res.status, 404);
  });

  it('whole shillings only: the API refuses cents and floats for every amount field', async () => {
    const r = await rig();
    const m = await r.client('manager');
    assert.equal((await m.post('/api/setup/roles', { name: 'X', rateKes: 100.5 })).status, 403);
    const o = await r.client('owner');
    assert.equal((await o.post('/api/setup/roles', { name: 'X', rateKes: 100.5 })).status, 400);
    assert.equal((await o.post('/api/setup/roles', { name: 'X', rateKes: 0 })).status, 400);
    assert.equal((await o.post('/api/setup/roles', { name: 'X', rateKes: 100 })).status, 201);
  });
});
