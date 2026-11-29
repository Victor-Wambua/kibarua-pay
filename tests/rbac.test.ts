import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rig, type Client } from './httpHelpers.ts';

type Role = 'owner' | 'foreman' | 'manager' | 'accountant' | 'auditor' | 'worker';
const ALL: Role[] = ['owner', 'foreman', 'manager', 'accountant', 'auditor', 'worker'];
const STAFF4: Role[] = ['owner', 'manager', 'accountant', 'auditor'];

/** Every route and the roles that may pass its permission gate. A role outside the list must get 403; one inside must not. */
const MATRIX: [method: 'GET' | 'POST' | 'PUT', path: string, allowed: Role[]][] = [
  ['GET', '/api/auth/me', ALL],
  ['GET', '/api/sites', ['owner', 'foreman', 'manager', 'accountant', 'auditor']],
  ['GET', '/api/setup', STAFF4],
  ['GET', '/api/logins', ['owner']],
  ['POST', '/api/setup/sites', ['owner']],
  ['POST', '/api/setup/roles', ['owner']],
  ['POST', '/api/setup/roles/1/rate', ['owner']],
  ['POST', '/api/setup/workers', ['owner']],
  ['POST', '/api/setup/users', ['owner']],
  ['PUT', '/api/setup/settings', ['owner']],
  ['POST', '/api/setup/statutory', ['owner']],
  ['POST', '/api/workers/1/phone', ['owner', 'manager', 'accountant']],
  [
    'GET',
    '/api/muster?siteId=1&date=2026-11-27',
    ['owner', 'foreman', 'manager', 'accountant', 'auditor'],
  ],
  ['GET', '/api/muster/recent?siteId=1', ['owner', 'foreman', 'manager', 'accountant', 'auditor']],
  ['GET', '/api/muster/inbox', ['manager']],
  ['GET', '/api/workers/lookup?no=W1001', ['foreman', 'manager']],
  ['POST', '/api/muster', ['foreman', 'manager']],
  ['POST', '/api/muster/1/decide', ['manager']],
  ['GET', '/api/corrections', ['owner', 'foreman', 'manager', 'accountant', 'auditor']],
  ['POST', '/api/corrections', ['foreman', 'manager']],
  ['POST', '/api/corrections/1/decide', ['manager']],
  ['GET', '/api/advances', ['owner', 'foreman', 'manager', 'accountant', 'auditor']],
  ['POST', '/api/advances', ['foreman', 'manager']],
  ['POST', '/api/advances/1/decide', ['manager']],
  ['GET', '/api/deductions', STAFF4],
  ['POST', '/api/deductions', ['accountant', 'manager']],
  ['POST', '/api/deductions/1/decide', ['manager']],
  ['GET', '/api/runs', STAFF4],
  ['GET', '/api/runs/periods', ['accountant', 'manager']],
  ['GET', '/api/runs/1', STAFF4],
  ['POST', '/api/runs/prepare', ['accountant', 'manager']],
  ['POST', '/api/runs/1/rebuild', ['accountant', 'manager']],
  ['POST', '/api/runs/1/approve', ['accountant', 'manager']],
  ['POST', '/api/runs/1/reverse', ['manager']],
  ['GET', '/api/runs/1/payout-file', ['accountant', 'manager']],
  ['POST', '/api/runs/1/payout', ['accountant']],
  ['POST', '/api/payouts/1/retry', ['accountant']],
  ['GET', '/api/payouts/exceptions', STAFF4],
  ['GET', '/api/me/home', ['worker']],
  ['GET', '/api/payslips/1', ['owner', 'manager', 'accountant', 'auditor', 'worker']],
  ['POST', '/api/payslips/1/acknowledge', ['worker']],
  ['GET', '/api/disputes', ['owner', 'manager', 'accountant', 'auditor', 'worker']],
  ['POST', '/api/disputes', ['worker']],
  ['POST', '/api/disputes/1/resolve', ['manager']],
  ['GET', '/api/review/duplicates', ['manager', 'auditor']],
  ['POST', '/api/review/duplicates', ['manager']],
  ['GET', '/api/review/ghosts', ['manager', 'auditor']],
  ['GET', '/api/dashboard', STAFF4],
  ['GET', '/api/audit', ['owner', 'manager', 'auditor']],
  ['GET', '/api/books', ['owner', 'manager', 'auditor']],
];

describe('role checks on every route (never only in the UI)', () => {
  it('every role gets exactly the routes the permission table gives it', async () => {
    const r = await rig();
    const clients: Record<Role, Client> = {
      owner: await r.client('owner'),
      foreman: await r.client('fa'),
      manager: await r.client('manager'),
      accountant: await r.client('accountant'),
      auditor: await r.client('auditor'),
      worker: await r.workerClient(r.w.w.h1),
    };
    const wrong: string[] = [];
    for (const [method, path, allowed] of MATRIX) {
      for (const role of ALL) {
        const res = await clients[role].call(
          method,
          path,
          method === 'GET' ? undefined : {},
          method === 'GET'
            ? {}
            : { 'Idempotency-Key': `rbac-${Math.random().toString(16).slice(2)}-key` },
        );
        const passes = res.status !== 403 && res.status !== 401;
        if (passes !== allowed.includes(role))
          wrong.push(`${role} ${method} ${path}: got ${res.status}`);
      }
    }
    assert.deepEqual(wrong, []);
  });

  it('nobody signed in gets 401 on every route except sign-in and health', async () => {
    const r = await rig();
    const anon = await r.client();
    const wrong: string[] = [];
    for (const [method, path] of MATRIX) {
      const res = await anon.call(
        method,
        path,
        method === 'GET' ? undefined : {},
        method === 'GET' ? {} : { 'Idempotency-Key': 'anonymous-key-1' },
      );
      if (res.status !== 401) wrong.push(`${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(wrong, []);
    assert.equal((await anon.get('/api/health')).status, 200);
  });

  it('the matrix covers every route the app registers', async () => {
    const r = await rig();
    const { default: fs } = await import('node:fs');
    const src = fs.readFileSync(new URL('../server/app.ts', import.meta.url), 'utf8');
    const routes = [...src.matchAll(/app\.(get|post|put)\('(\/api\/[^']+)'/g)].map(
      (m) => `${(m[1] as string).toUpperCase()} ${m[2]}`,
    );
    const covered = new Set(
      MATRIX.map(([m, p]) => `${m} ${p.split('?')[0]?.replace(/\/\d+/g, '/:id')}`),
    );
    const normal = (x: string) => x.replace(/\/:[a-z]+/g, '/:id');
    const missing = routes
      .filter(
        (x) =>
          ![
            'POST /api/auth/login',
            'POST /api/auth/worker-login',
            'POST /api/auth/logout',
            'GET /api/health',
          ].includes(x),
      )
      .filter((x) => !covered.has(normal(x)));
    assert.deepEqual(missing, []);
    assert.ok(r);
  });

  it("a foreman cannot see another site, and a worker cannot see another worker's records", async () => {
    const r = await rig();
    r.w.day('a', '2026-11-27', { m1: 'present', h1: 'present' });
    const fb = await r.client('fb');
    assert.equal((await fb.get(`/api/muster?siteId=${r.w.siteA}&date=2026-11-27`)).status, 404);
    const sites = await fb.get('/api/sites');
    assert.deepEqual(
      sites.body.data.map((s: { id: number }) => s.id),
      [r.w.siteB],
    );
    const wk = await r.workerClient(r.w.w.h1);
    const home = await wk.get('/api/me/home');
    assert.equal(home.body.data.worker.workerNo, 'W1002');
    assert.equal(JSON.stringify(home.body).includes('W1001'), false);
    assert.equal(JSON.stringify(home.body).includes('Kamau'), false);
  });
});
