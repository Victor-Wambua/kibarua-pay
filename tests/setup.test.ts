import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createUser, listLogins } from '../server/auth.ts';
import { get } from '../server/db/core.ts';
import { dashboard, setupView, auditLog } from '../server/domain/reports.ts';
import {
  saveStatutory,
  setRate,
  rateOn,
  statutoryOn,
  createEmployer,
  createRole,
  createSite,
  setWorkerPhone,
} from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { PIN, rig, TEST_CONFIG } from './httpHelpers.ts';
import { openWorld } from './helpers.ts';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return e.code;
    throw e;
  }
  return undefined;
};

describe('set up: sites, roles, rates, workers, users', () => {
  it('rates keep their history: a day keeps the rate it was recorded with', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    setRate(w.as('owner'), { roleId: w.roles.mason, rateKes: 1200, effectiveFrom: '2026-11-30' });
    assert.equal(rateOn(w.db, w.roles.mason, '2026-11-29'), 1000);
    assert.equal(rateOn(w.db, w.roles.mason, '2026-11-30'), 1200);
    assert.equal(
      get<{ rate_kes: number }>(w.db, 'SELECT rate_kes FROM attendance_entries')?.rate_kes,
      1000,
    );
    assert.equal(
      code(() =>
        setRate(w.as('owner'), { roleId: w.roles.mason, rateKes: 1, effectiveFrom: '2026-11-01' }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        setRate(w.as('owner'), { roleId: 999, rateKes: 1000, effectiveFrom: '2026-12-01' }),
      ),
      'not_found',
    );
    assert.equal(
      code(() =>
        setRate(w.as('owner'), { roleId: w.roles.mason, rateKes: 1000, effectiveFrom: 'soon' }),
      ),
      'unprocessable',
    );
    assert.equal(
      code(() =>
        setRate(w.as('manager'), {
          roleId: w.roles.mason,
          rateKes: 1000,
          effectiveFrom: '2026-12-01',
        }),
      ),
      'forbidden',
    );
    assert.equal(rateOn(w.db, 999, '2026-12-01'), null);
  });

  it('refuses duplicates and missing parents', async () => {
    const w = await openWorld();
    assert.equal(
      code(() => createSite(w.as('owner'), { name: 'Site A', kind: 'farm' })),
      'duplicate_site',
    );
    assert.equal(
      code(() => createRole(w.as('owner'), { name: 'Mason', rateKes: 900 })),
      'duplicate_role',
    );
    assert.equal(createEmployer(w.as('owner'), 'Second Ltd') > 0, true);
    assert.equal(
      code(() => setWorkerPhone(w.as('manager'), 999, { phoneHash: 'x', phoneMasked: 'y' })),
      'not_found',
    );
    const r = await rig();
    const o = await r.client('owner');
    assert.equal(
      (
        await o.post('/api/setup/workers', {
          firstName: 'Zuri',
          roleId: 99,
          siteId: r.w.siteA,
          phone: '0712345678',
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await o.post('/api/setup/workers', {
          firstName: 'Zuri',
          roleId: r.w.roles.mason,
          siteId: 99,
          phone: '0712345678',
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await o.post('/api/setup/workers', {
          firstName: 'Zuri',
          roleId: r.w.roles.mason,
          siteId: r.w.siteA,
          phone: '12',
        })
      ).status,
      400,
    );
  });

  it('the owner adds sites, roles, a worker (numbered in order) and a login through the API; a PIN is checked', async () => {
    const r = await rig();
    const o = await r.client('owner');
    assert.equal(
      (await o.post('/api/setup/sites', { name: 'Site C', kind: 'factory' })).status,
      201,
    );
    assert.equal((await o.post('/api/setup/roles', { name: 'Guard', rateKes: 600 })).status, 201);
    const role = (await o.get('/api/setup')).body.data.roles.find(
      (x: { name: string }) => x.name === 'Guard',
    );
    const w = await o.post('/api/setup/workers', {
      firstName: 'Zuri',
      roleId: role.id,
      siteId: r.w.siteA,
      phone: '0712 345 678',
    });
    assert.equal(w.status, 201);
    assert.equal(w.body.data.workerNo, 'W1006');
    const row = get<{ phone_masked: string }>(
      r.w.db,
      'SELECT phone_masked FROM workers WHERE worker_no = ?',
      'W1006',
    );
    assert.equal(row?.phone_masked, '2547****678');
    assert.equal(
      (
        await o.post('/api/setup/users', {
          username: 'newforeman',
          name: 'New F',
          role: 'foreman',
          siteId: r.w.siteA,
          pin: '12',
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await o.post('/api/setup/users', {
          username: 'newforeman',
          name: 'New F',
          role: 'foreman',
          pin: '123456',
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await o.post('/api/setup/users', {
          username: 'newforeman',
          name: 'New F',
          role: 'foreman',
          siteId: r.w.siteA,
          pin: '123456',
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await o.post('/api/setup/users', {
          username: 'newforeman',
          name: 'Dup',
          role: 'auditor',
          pin: '123456',
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await o.post('/api/setup/users', {
          username: 'BAD NAME',
          name: 'Dup',
          role: 'auditor',
          pin: '123456',
        })
      ).status,
      422,
    );
    const f = await r.client();
    assert.equal((await f.signIn('newforeman', '123456')).status, 200);
    assert.ok(listLogins(r.w.db).some((u) => u.username === 'newforeman'));
    assert.equal((await o.get('/api/logins')).body.data.length >= 9, true);
  });

  it('settings: valid changes are saved and audited; nonsense is refused with a reason', async () => {
    const r = await rig();
    const o = await r.client('owner');
    const body = {
      standardMinutes: 450,
      overtimeBp: 20_000,
      maxMinutes: 900,
      payDow: 6,
      advanceLimitKes: 5000,
      recoveryCapBp: 4000,
    };
    assert.equal((await o.call('PUT', '/api/setup/settings', body)).status, 200);
    const me = (await o.get('/api/auth/me')).body.data;
    assert.deepEqual([me.rules.standardMinutes, me.payDow, me.advanceLimitKes], [450, 6, 5000]);
    assert.equal(
      (await o.call('PUT', '/api/setup/settings', { ...body, maxMinutes: 300 })).status,
      422,
    );
    assert.equal(
      (await o.call('PUT', '/api/setup/settings', { ...body, standardMinutes: 451 })).status,
      422,
    );
    assert.equal((await o.call('PUT', '/api/setup/settings', { ...body, payDow: 9 })).status, 400);
    assert.ok(auditLog(r.w.as('owner'), { limit: 5 }).some((a) => a.action === 'settings.change'));
    assert.equal(
      get<{ n: number }>(
        r.w.db,
        `SELECT COUNT(*) n FROM audit_log WHERE action = 'settings.change'`,
      )?.n,
      1,
    );
  });

  it('the statutory table is an editable, versioned example: old versions stay and apply to old weeks', async () => {
    const r = await rig();
    const o = await r.client('owner');
    const lines = [
      { name: 'Example X (illustrative)', kind: 'percent' as const, value: 500, minGrossKes: 0 },
    ];
    assert.equal(
      (await o.post('/api/setup/statutory', { effectiveFrom: '2026-12-01', note: 'Edited', lines }))
        .status,
      201,
    );
    assert.equal(
      (
        await o.post('/api/setup/statutory', {
          effectiveFrom: '2026-12-01',
          note: '',
          lines: [{ ...lines[0], value: 9_000 }],
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await o.post('/api/setup/statutory', {
          effectiveFrom: '2026-12-01',
          note: '',
          lines: [{ ...lines[0], kind: 'tax' }],
        })
      ).status,
      400,
    );
    assert.equal(
      (await o.post('/api/setup/statutory', { effectiveFrom: '2026-12-01', note: '', lines: 'x' }))
        .status,
      400,
    );
    assert.equal(
      statutoryOn(r.w.db, '2026-11-27').length,
      3,
      'the original example set still applies to November',
    );
    assert.deepEqual(
      statutoryOn(r.w.db, '2026-12-05').map((l) => l.name),
      ['Example X (illustrative)'],
    );
    assert.equal(statutoryOn(r.w.db, '2020-01-01').length, 0);
    assert.equal(
      code(() =>
        saveStatutory(r.w.as('manager'), { effectiveFrom: '2026-12-01', note: '', lines }),
      ),
      'forbidden',
    );
  });

  it('the setup view hides users from non-owners and is closed to foremen and workers', async () => {
    const w = await openWorld();
    assert.equal(setupView(w.as('owner')).users.length, 8);
    assert.equal(setupView(w.as('manager')).users.length, 0);
    assert.equal(
      code(() => setupView(w.as('fa'))),
      'forbidden',
    );
    assert.equal(
      code(() => setupView(w.worker(w.w.h1))),
      'forbidden',
    );
    assert.equal(setupView(w.as('owner')).workers.length, 5);
    assert.equal(setupView(w.as('manager')).roles[0]?.rateKes, 1000);
  });

  it('createUser refuses a bad username and a foreman without a site', async () => {
    const w = await openWorld();
    const attempt = (u: object) =>
      createUser(w.as('owner'), TEST_CONFIG, {
        username: 'zed',
        name: 'Z',
        role: 'auditor',
        siteId: null,
        pin: PIN,
        ...u,
      }).then(
        () => undefined,
        (e: HttpError) => e.code,
      );
    assert.equal(await attempt({ role: 'foreman' }), 'unprocessable');
    assert.equal(await attempt({ siteId: w.siteA }), 'unprocessable');
    assert.equal(await attempt({ username: 'a' }), 'unprocessable');
    assert.equal(await attempt({}), undefined);
  });
});

describe('the dashboard', () => {
  it('reports cost per site and week, overtime share, advances, disputes and what needs a person', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present', h1: ['present', 600] });
    w.submit('b', '2026-11-27', { b1: 'present' });
    const d = dashboard(w.as('owner'));
    const a = d.weeks.find((x) => x.siteId === w.siteA && x.periodEnd === '2026-11-27');
    assert.equal(a?.grossKes, 1000 + 963);
    assert.equal(a?.overtimeMinutes, 120);
    assert.equal(a?.workerDays, 2);
    assert.equal(d.weeks.length, 12);
    assert.equal(
      d.siteTotals.find((s) => s.siteId === w.siteA)?.overtimeShareBp,
      Math.round((120 * 10_000) / 1080),
    );
    assert.deepEqual(
      d.attention.map((x) => [x.key, x.count]),
      [['rolls', 1]],
    );
    const m = dashboard(w.as('manager'));
    assert.equal(
      m.attention.some((x) => x.key === 'duplicates'),
      false,
      'no duplicates seeded',
    );
    assert.equal(
      code(() => dashboard(w.as('fa'))),
      'forbidden',
    );
  });
});
