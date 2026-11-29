import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isValidPin } from '../server/auth.ts';
import { get } from '../server/db/core.ts';
import { PIN, rig } from './httpHelpers.ts';

describe('staff sign-in', () => {
  it('starts a session whose cookie is HttpOnly, Secure and SameSite=Strict, and writes an audit row', async () => {
    const r = await rig();
    const c = await r.client();
    const res = await c.signIn('managerone', PIN);
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie') ?? '';
    assert.match(cookie, /kibarua_sid=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /Secure/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.equal(res.body.data.user.role, 'manager');
    assert.equal(
      get<{ action: string }>(r.w.db, `SELECT action FROM audit_log WHERE action = 'auth.login'`)
        ?.action,
      'auth.login',
    );
  });

  it('answers a wrong PIN and an unknown user the same way', async () => {
    const r = await rig();
    const c = await r.client();
    const a = await c.signIn('managerone', '000000');
    const b = await c.signIn('nobody', '000000');
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.body.error.message, b.body.error.message);
    assert.equal(a.body.error.code, b.body.error.code);
  });

  it('locks the account after five wrong tries, with Retry-After, and unlocks after the wait', async () => {
    const r = await rig();
    const c = await r.client();
    for (let i = 0; i < 5; i += 1)
      assert.equal((await c.signIn('managerone', '111111')).status, 401);
    const locked = await c.signIn('managerone', PIN);
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'rate_limited');
    assert.ok(Number(locked.headers.get('retry-after')) >= 1);
    r.w.clock.advance(31_000);
    assert.equal((await c.signIn('managerone', PIN)).status, 200);
  });

  it('doubles the lock each time up to a ceiling', async () => {
    const r = await rig();
    const c = await r.client();
    for (let i = 0; i < 5; i += 1) await c.signIn('managerone', '111111');
    r.w.clock.advance(31_000);
    await c.signIn('managerone', '111111');
    const second = await c.signIn('managerone', PIN);
    assert.equal(second.status, 429);
    assert.ok(Number(second.headers.get('retry-after')) > 31);
  });

  it('only accepts a PIN of 6 to 12 digits', () => {
    for (const ok of ['123456', '123456789012']) assert.equal(isValidPin(ok), true);
    for (const bad of ['12345', '1234567890123', 'abcdef', '12 3456', 123456, null])
      assert.equal(isValidPin(bad), false);
  });

  it('stores only a salted slow hash, never the PIN', async () => {
    const r = await rig();
    const rows = r.w.db.prepare('SELECT pin_hash FROM users').all() as { pin_hash: string }[];
    for (const u of rows) {
      assert.match(u.pin_hash, /^pbkdf2-sha256\$\d+\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
      assert.equal(u.pin_hash.includes(PIN), false);
    }
  });
});

describe('worker sign-in (number and phone)', () => {
  it("opens only the worker's own record, accepts the phone in any common format", async () => {
    const r = await rig();
    const c = await r.client();
    for (const phone of ['0700000101', '+254 700 000 101', '254700000101', '0700-000-101']) {
      const res = await c.post('/api/auth/worker-login', { workerNo: 'w1001', phone });
      assert.equal(res.status, 200, phone);
      assert.equal(res.body.data.user.role, 'worker');
      assert.equal(res.body.data.user.id, null);
    }
  });

  it('a wrong phone and an unknown worker look the same; five wrong tries lock the worker number', async () => {
    const r = await rig();
    const c = await r.client();
    const a = await c.post('/api/auth/worker-login', { workerNo: 'W1001', phone: '0700000999' });
    const b = await c.post('/api/auth/worker-login', { workerNo: 'W9999', phone: '0700000101' });
    const bad = await c.post('/api/auth/worker-login', { workerNo: 'W1001', phone: 'nonsense' });
    assert.equal(a.status, 401);
    assert.deepEqual(
      [a.body.error.message, a.body.error.code],
      [b.body.error.message, b.body.error.code],
    );
    assert.equal(bad.body.error.message, a.body.error.message);
    for (let i = 0; i < 3; i += 1)
      await c.post('/api/auth/worker-login', { workerNo: 'W1001', phone: '0700000999' });
    const locked = await c.post('/api/auth/worker-login', {
      workerNo: 'W1001',
      phone: '0700000101',
    });
    assert.equal(locked.status, 429);
  });

  it('the phone number is stored only as a keyed hash and a mask', async () => {
    const r = await rig();
    const rows = r.w.db.prepare('SELECT phone_hash, phone_masked FROM workers').all() as {
      phone_hash: string;
      phone_masked: string;
    }[];
    for (const w of rows) {
      assert.match(w.phone_hash, /^[0-9a-f]{64}$/);
      assert.match(w.phone_masked, /^2547\*{4}\d{3}$/);
    }
  });

  it('an inactive worker cannot sign in', async () => {
    const r = await rig();
    r.w.db.prepare('UPDATE workers SET active = 0 WHERE id = ?').run(r.w.w.h1);
    const c = await r.client();
    assert.equal(
      (await c.post('/api/auth/worker-login', { workerNo: 'W1002', phone: '0700000102' })).status,
      401,
    );
  });
});

describe('sessions', () => {
  it('end after inactivity with a reason the page can show, and after the ceiling', async () => {
    const r = await rig();
    const c = await r.client('manager');
    assert.equal((await c.get('/api/auth/me')).status, 200);
    r.w.clock.advance(r.config.idleTimeoutMs + 1000);
    const idle = await c.get('/api/auth/me');
    assert.equal(idle.status, 401);
    assert.equal(idle.body.error.code, 'session_locked');
    assert.equal((await c.get('/api/auth/me')).body.error.code, 'unauthorized');

    const d = await r.client('manager');
    for (let i = 0; i < 4; i += 1) {
      r.w.clock.advance(r.config.idleTimeoutMs - 60_000);
      assert.equal((await d.get('/api/auth/me')).status, 200, `step ${i}`);
    }
    r.w.clock.advance(r.config.sessionTtlMs);
    assert.equal((await d.get('/api/auth/me')).status, 401);
  });

  it('logout ends the session on the server', async () => {
    const r = await rig();
    const c = await r.client('manager');
    const cookie = c.cookie;
    await c.post('/api/auth/logout', {});
    c.cookie = cookie;
    assert.equal((await c.get('/api/auth/me')).status, 401);
  });

  it('a state-changing request needs the CSRF token and a same-origin Origin', async () => {
    const r = await rig();
    const c = await r.client('manager');
    const saved = c.csrf;
    c.csrf = 'wrong';
    assert.equal((await c.post('/api/muster/1/decide', { decision: 'confirmed' })).status, 403);
    c.csrf = saved;
    const cross = await c.post(
      '/api/muster/1/decide',
      { decision: 'confirmed' },
      { origin: 'https://evil.example' },
    );
    assert.equal(cross.status, 403);
    assert.match(cross.body.error.message, /another site/);
  });

  it('every response carries the security headers', async () => {
    const r = await rig();
    const res = await (await r.client('manager')).get('/api/auth/me');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('strict-transport-security') ?? '', /max-age=\d+/);
    assert.match(res.headers.get('permissions-policy') ?? '', /camera=\(\)/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('x-request-id'));
  });
});
