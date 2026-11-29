import { Hono } from 'hono/tiny';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { can, type Permission } from '../shared/permissions.ts';
import { maskPhone, normalisePhone } from '../shared/phone.ts';
import { STATUSES } from '../shared/pay.ts';
import { nairobiDate } from '../shared/time.ts';
import {
  COOKIE_NAME,
  createUser,
  csrfOk,
  listLogins,
  loadSession,
  login,
  logout,
  workerLogin,
} from './auth.ts';
import type { Config } from './config.ts';
import { get } from './db/core.ts';
import type { Db } from './db/core.ts';
import { decideCorrection, listCorrections, requestCorrection } from './domain/attendance.ts';
import { verifyBooks } from './domain/books.ts';
import {
  DEDUCTION_KINDS,
  decideAdvance,
  decideDeduction,
  listAdvances,
  listDeductions,
  proposeDeduction,
  requestAdvance,
} from './domain/charges.ts';
import type { Ctx } from './domain/context.ts';
import { trialBalance } from './domain/journal.ts';
import {
  lookupWorker,
  musterInbox,
  recentDays,
  rosterView,
  submitMuster,
  decideMuster,
} from './domain/muster.ts';
import { payoutExceptions, payoutFile, retryPayout, runPayouts } from './domain/payouts.ts';
import {
  acknowledgePayslip,
  listDisputes,
  payslipView,
  raiseDispute,
  resolveDispute,
  workerHome,
} from './domain/payslips.ts';
import { auditLog, dashboard, setupView } from './domain/reports.ts';
import { decideDuplicate, duplicateCandidates, ghostCheck } from './domain/review.ts';
import {
  approveRun,
  listRuns,
  periodsView,
  prepareRun,
  rebuildRun,
  reverseRun,
  runView,
} from './domain/runs.ts';
import { saveSettings, loadSettings } from './domain/settings.ts';
import {
  createRole,
  createSite,
  createWorker,
  saveStatutory,
  setRate,
  setWorkerPhone,
} from './domain/setup.ts';
import { hmacHex, randomHex, sha256Hex } from './lib/crypto.ts';
import { badRequest, conflict, forbidden, HttpError, unauthorized } from './lib/errors.ts';
import * as v from './lib/validate.ts';

export interface AppDeps {
  db: Db;
  config: Config;
  now?: () => number;
}

type Env = {
  Variables: {
    ctx: Ctx;
    csrf: string;
    text: string;
    requestId: string;
    sessionState: 'ok' | 'idle' | 'none';
  };
};
type C = Context<Env>;

const MAX_BODY = 1_048_576;
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function createApp({ db, config, now = Date.now }: AppDeps) {
  const app = new Hono<Env>();
  const hashPhone = (p: string) => hmacHex(config.phoneHashKey, p);
  const running = new Map<string, Promise<void>>();

  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id') ?? randomHex(6);
    c.header('X-Request-Id', requestId);
    c.set('requestId', requestId);
    c.set('text', '');
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    c.header('Cache-Control', 'no-store');
  });

  // Cookie auth, so a state-changing request must come from this origin and echo the CSRF token.
  app.use('/api/*', async (c, next) => {
    const method = c.req.method;
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    if (mutating) {
      const origin = c.req.header('origin');
      const host = c.req.header('host');
      if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          /* rejected below */
        }
        if (!host || originHost !== host) throw forbidden('That request came from another site.');
      }
      const len = Number(c.req.header('content-length') ?? 0);
      if (len > MAX_BODY) throw new HttpError(413, 'too_large', 'That request is too large.');
      const text = await c.req.text();
      if (text.length > MAX_BODY)
        throw new HttpError(413, 'too_large', 'That request is too large.');
      c.set('text', text);
    }
    const session = await loadSession(db, config, now, getCookie(c, COOKIE_NAME));
    const requestId = c.get('requestId');
    if (session && session !== 'idle') {
      c.set('ctx', { db, now, actor: session.actor, requestId });
      c.set('csrf', session.csrf);
      c.set('sessionState', 'ok');
      // Signing in carries credentials of its own, so it does not need the token of a session it replaces.
      const signingIn = c.req.path === '/api/auth/login' || c.req.path === '/api/auth/worker-login';
      if (mutating && !signingIn && !csrfOk(c.req.header('x-csrf-token'), session.csrf))
        throw forbidden('Your page is out of date. Reload and try again.');
    } else {
      c.set('sessionState', session === 'idle' ? 'idle' : 'none');
    }
    await next();
  });

  const ctxOf = (c: C): Ctx => {
    const ctx = c.get('ctx') as Ctx | undefined;
    if (!ctx) {
      if (c.get('sessionState') === 'idle') {
        deleteCookie(c, COOKIE_NAME, { path: '/' });
        throw new HttpError(
          401,
          'session_locked',
          'You were signed out after a few minutes of no activity. Sign in again.',
        );
      }
      throw unauthorized();
    }
    return ctx;
  };
  /** The route-level role check. The domain code checks again, so a route that forgot this still cannot act. */
  const perm =
    (p: Permission): MiddlewareHandler<Env> =>
    async (c, next) => {
      const ctx = ctxOf(c);
      if (!can(ctx.actor.role, p)) throw forbidden(`Your role (${ctx.actor.role}) cannot do that.`);
      await next();
    };

  /** Like `perm`, for a screen that more than one kind of role may open. The domain code still checks scope. */
  const anyPerm =
    (...ps: Permission[]): MiddlewareHandler<Env> =>
    async (c, next) => {
      const ctx = ctxOf(c);
      if (!ps.some((p) => can(ctx.actor.role, p)))
        throw forbidden(`Your role (${ctx.actor.role}) cannot do that.`);
      await next();
    };
  const json = (c: C): Record<string, unknown> => {
    try {
      return v.asObject(JSON.parse(c.get('text') || 'null'));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw badRequest('Send a JSON object.');
    }
  };

  /**
   * Every create needs an Idempotency-Key. The same key with the same body returns the first answer and does nothing
   * again; the same key with a different body is refused. Concurrent repeats wait for the first to finish.
   */
  const idem: MiddlewareHandler<Env> = async (c, next) => {
    const ctx = ctxOf(c);
    const key = c.req.header('idempotency-key') ?? '';
    if (!/^[\x21-\x7e]{8,128}$/.test(key))
      throw badRequest(
        'Send an Idempotency-Key header of 8 to 128 characters.',
        undefined,
        'idempotency_key_required',
      );
    const scope = `${ctx.actor.id}|${c.req.method} ${c.req.path}`;
    const hash = await sha256Hex(c.get('text'));
    const id = `${scope}|${key}`;
    const prior = running.get(id);
    if (prior) await prior.catch(() => undefined);
    const stored = get<{ request_hash: string; status: number; response: string }>(
      db,
      'SELECT request_hash, status, response FROM idempotency_keys WHERE key = ? AND scope = ?',
      key,
      scope,
    );
    if (stored) {
      if (stored.request_hash !== hash)
        throw conflict(
          'That Idempotency-Key was already used for a different request.',
          'idempotency_conflict',
        );
      return new Response(stored.response, {
        status: stored.status,
        headers: { 'Content-Type': 'application/json', 'Idempotent-Replayed': 'true' },
      });
    }
    let release: () => void = () => undefined;
    running.set(id, new Promise<void>((r) => (release = r)));
    try {
      await next();
      const res = c.res;
      if (res.status >= 200 && res.status < 300) {
        const body = await res.clone().text();
        db.prepare(
          'INSERT OR IGNORE INTO idempotency_keys (key, scope, request_hash, status, response, created_at) VALUES (?,?,?,?,?,?)',
        ).run(key, scope, hash, res.status, body, now());
      }
    } finally {
      running.delete(id);
      release();
    }
    return undefined;
  };

  const keyOf = (c: C): string => c.req.header('idempotency-key') as string;
  const idParam = (c: C, name = 'id'): number => v.id(c.req.param(name), name);

  // ---- auth -----------------------------------------------------------------------------------
  const startSession = (c: C, s: { token: string }) =>
    setCookie(c, COOKIE_NAME, s.token, {
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      path: '/',
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
  const auditLogin = (s: {
    actor: { id: number | null; name: string; role: string; workerId: number | null };
  }) =>
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_id, actor_name, actor_role, action, entity, entity_id, request_id) VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        now(),
        s.actor.id,
        s.actor.name,
        s.actor.role,
        'auth.login',
        s.actor.workerId ? 'worker' : 'user',
        String(s.actor.id ?? s.actor.workerId),
        'login',
      );

  app.get('/api/health', (c) => c.json({ ok: true }));

  app.post('/api/auth/login', async (c) => {
    const body = json(c);
    v.only(body, ['username', 'pin']);
    const username = v.str(body, 'username', { max: 40 });
    const pin = typeof body.pin === 'string' ? body.pin : '';
    const s = await login(db, config, now, username, pin);
    startSession(c, s);
    auditLogin(s);
    return c.json({ data: { csrf: s.csrf, user: publicUser(s.actor) } });
  });

  app.post('/api/auth/worker-login', async (c) => {
    const body = json(c);
    v.only(body, ['workerNo', 'phone']);
    const s = await workerLogin(
      db,
      config,
      now,
      v.str(body, 'workerNo', { max: 10 }),
      v.str(body, 'phone', { max: 20 }),
    );
    startSession(c, s);
    auditLogin(s);
    return c.json({ data: { csrf: s.csrf, user: publicUser(s.actor) } });
  });

  app.post('/api/auth/logout', async (c) => {
    await logout(db, getCookie(c, COOKIE_NAME));
    deleteCookie(c, COOKIE_NAME, { path: '/' });
    return c.json({ data: { ok: true } });
  });

  app.get('/api/auth/me', (c) => {
    const ctx = ctxOf(c);
    const s = loadSettings(db);
    return c.json({
      data: {
        csrf: c.get('csrf'),
        user: publicUser(ctx.actor),
        today: nairobiDate(now()),
        demo: config.demo,
        idleTimeoutMs: config.idleTimeoutMs,
        rules: s.rules,
        payDow: s.payDow,
        advanceLimitKes: s.advanceLimitKes,
      },
    });
  });

  // ---- setup ----------------------------------------------------------------------------------
  app.get('/api/sites', anyPerm('muster.record', 'data.view'), (c) => {
    const ctx = ctxOf(c);
    const rows = db
      .prepare('SELECT id, name, kind FROM sites WHERE active = 1 ORDER BY id')
      .all() as { id: number; name: string; kind: string }[];
    return c.json({
      data: rows.filter((s) => ctx.actor.role !== 'foreman' || s.id === ctx.actor.siteId),
    });
  });
  app.get('/api/setup', perm('data.view'), (c) => c.json({ data: setupView(ctxOf(c)) }));
  app.get('/api/logins', perm('setup.manage'), (c) => c.json({ data: listLogins(db) }));
  app.post('/api/setup/sites', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['name', 'kind']);
    const id = createSite(ctxOf(c), {
      name: v.str(b, 'name', { max: 60 }),
      kind: v.oneOf(b, 'kind', ['building', 'farm', 'factory', 'other'] as const),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/setup/roles', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['name', 'rateKes']);
    const id = createRole(ctxOf(c), {
      name: v.str(b, 'name', { max: 40 }),
      rateKes: v.kes(b, 'rateKes', { min: 1, max: 100_000 }),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/setup/roles/:id/rate', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['rateKes', 'effectiveFrom']);
    const id = setRate(ctxOf(c), {
      roleId: idParam(c),
      rateKes: v.kes(b, 'rateKes', { min: 1, max: 100_000 }),
      effectiveFrom: v.date(b, 'effectiveFrom'),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/setup/workers', perm('setup.manage'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['firstName', 'roleId', 'siteId', 'phone']);
    const phone = normalisePhone(v.str(b, 'phone', { max: 20 }));
    if (!phone) throw badRequest('Use a Kenyan mobile number such as 0712 345 678.', 'phone');
    const w = createWorker(ctxOf(c), {
      firstName: v.str(b, 'firstName', { max: 40 }),
      roleId: v.id(b.roleId, 'roleId'),
      siteId: v.id(b.siteId, 'siteId'),
      phoneMasked: maskPhone(phone),
      phoneHash: await hashPhone(phone),
    });
    return c.json({ data: w }, 201);
  });
  app.post('/api/setup/users', perm('setup.manage'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['username', 'name', 'role', 'siteId', 'pin']);
    const role = v.oneOf(b, 'role', [
      'owner',
      'foreman',
      'manager',
      'accountant',
      'auditor',
    ] as const);
    const id = await createUser(ctxOf(c), config, {
      username: v.str(b, 'username', { max: 40 }),
      name: v.str(b, 'name', { max: 80 }),
      role,
      siteId: b.siteId === undefined || b.siteId === null ? null : v.id(b.siteId, 'siteId'),
      pin: typeof b.pin === 'string' ? b.pin : '',
    });
    return c.json({ data: { id } }, 201);
  });
  app.put('/api/setup/settings', perm('setup.manage'), (c) => {
    const b = json(c);
    v.only(b, [
      'standardMinutes',
      'overtimeBp',
      'maxMinutes',
      'payDow',
      'advanceLimitKes',
      'recoveryCapBp',
    ]);
    const cur = loadSettings(db);
    const next = saveSettings(ctxOf(c), {
      rules: {
        standardMinutes: v.int(b, 'standardMinutes', 240, 720),
        overtimeBp: v.int(b, 'overtimeBp', 10_000, 30_000),
        maxMinutes: v.int(b, 'maxMinutes', 240, 1_080),
      },
      payDow: v.int(b, 'payDow', 0, 6),
      advanceLimitKes: v.int(b, 'advanceLimitKes', 0, 100_000),
      recoveryCapBp: v.int(b, 'recoveryCapBp', 0, 10_000),
    });
    return c.json({ data: { ...next, before: cur } });
  });
  app.post('/api/setup/statutory', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['effectiveFrom', 'note', 'lines']);
    if (!Array.isArray(b.lines)) throw badRequest('Send the lines as a list.', 'lines');
    const lines = b.lines.map((l: unknown) => {
      const o = v.asObject(l);
      v.only(o, ['name', 'kind', 'value', 'minGrossKes']);
      return {
        name: v.str(o, 'name', { max: 60 }),
        kind: v.oneOf(o, 'kind', ['percent', 'flat'] as const),
        value: v.int(o, 'value', 0, 100_000),
        minGrossKes: v.int(o, 'minGrossKes', 0, 10_000_000),
      };
    });
    const id = saveStatutory(ctxOf(c), {
      effectiveFrom: v.date(b, 'effectiveFrom'),
      note: v.str(b, 'note', { optional: true, max: 200 }),
      lines,
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/workers/:id/phone', perm('worker.phone'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['phone']);
    const phone = normalisePhone(v.str(b, 'phone', { max: 20 }));
    if (!phone) throw badRequest('Use a Kenyan mobile number such as 0712 345 678.', 'phone');
    setWorkerPhone(ctxOf(c), idParam(c), {
      phoneMasked: maskPhone(phone),
      phoneHash: await hashPhone(phone),
    });
    return c.json({ data: { ok: true } });
  });

  // ---- muster roll ----------------------------------------------------------------------------
  app.get('/api/muster', anyPerm('muster.record', 'data.view'), (c) =>
    c.json({
      data: rosterView(
        ctxOf(c),
        v.id(c.req.query('siteId'), 'siteId'),
        v.date({ d: c.req.query('date') }, 'd'),
      ),
    }),
  );
  app.get('/api/muster/recent', anyPerm('muster.record', 'data.view'), (c) =>
    c.json({ data: recentDays(ctxOf(c), v.id(c.req.query('siteId'), 'siteId')) }),
  );
  app.get('/api/muster/inbox', perm('muster.confirm'), (c) =>
    c.json({ data: musterInbox(ctxOf(c)) }),
  );
  app.get('/api/workers/lookup', perm('muster.record'), (c) =>
    c.json({ data: lookupWorker(ctxOf(c), c.req.query('no') ?? '') }),
  );
  app.post('/api/muster', perm('muster.record'), idem, (c) => {
    const b = json(c);
    v.only(b, ['siteId', 'date', 'entries']);
    if (!Array.isArray(b.entries)) throw badRequest('Send the entries as a list.', 'entries');
    const entries = b.entries.map((e: unknown) => {
      const o = v.asObject(e);
      v.only(o, ['workerId', 'status', 'minutes', 'note']);
      return {
        workerId: v.id(o.workerId, 'workerId'),
        status: v.oneOf(o, 'status', STATUSES),
        ...(o.minutes === undefined || o.minutes === null
          ? {}
          : { minutes: v.int(o, 'minutes', 0, 1_080) }),
        ...(o.note === undefined ? {} : { note: v.str(o, 'note', { optional: true, max: 120 }) }),
      };
    });
    const r = submitMuster(ctxOf(c), {
      siteId: v.id(b.siteId, 'siteId'),
      date: v.date(b, 'date'),
      entries,
      idemKey: keyOf(c),
    });
    return c.json({ data: r }, r.replayed ? 200 : 201);
  });
  app.post('/api/muster/:id/decide', perm('muster.confirm'), idem, (c) => {
    const b = json(c);
    v.only(b, ['decision', 'note']);
    decideMuster(
      ctxOf(c),
      idParam(c),
      v.oneOf(b, 'decision', ['confirmed', 'flagged'] as const),
      v.str(b, 'note', { optional: true, max: 300 }),
    );
    return c.json({ data: { ok: true } });
  });

  // ---- corrections ----------------------------------------------------------------------------
  app.get('/api/corrections', anyPerm('correction.request', 'data.view'), (c) =>
    c.json({
      data: listCorrections(
        ctxOf(c),
        c.req.query('state') === 'requested' ? 'requested' : undefined,
      ),
    }),
  );
  app.post('/api/corrections', perm('correction.request'), idem, (c) => {
    const b = json(c);
    v.only(b, ['entryId', 'status', 'minutes', 'reason']);
    const id = requestCorrection(ctxOf(c), {
      entryId: v.id(b.entryId, 'entryId'),
      status: v.oneOf(b, 'status', STATUSES),
      ...(b.minutes === undefined || b.minutes === null
        ? {}
        : { minutes: v.int(b, 'minutes', 0, 1_080) }),
      reason: v.str(b, 'reason', { max: 200 }),
      idemKey: keyOf(c),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/corrections/:id/decide', perm('correction.decide'), idem, (c) => {
    const b = json(c);
    v.only(b, ['decision', 'note']);
    return c.json({
      data: decideCorrection(
        ctxOf(c),
        idParam(c),
        v.oneOf(b, 'decision', ['confirmed', 'rejected'] as const),
        v.str(b, 'note', { optional: true, max: 300 }),
      ),
    });
  });

  // ---- advances and deductions ----------------------------------------------------------------
  app.get('/api/advances', anyPerm('advance.request', 'data.view'), (c) =>
    c.json({ data: listAdvances(ctxOf(c), c.req.query('open') === '1') }),
  );
  app.post('/api/advances', perm('advance.request'), idem, (c) => {
    const b = json(c);
    v.only(b, ['workerId', 'amountKes', 'reason']);
    const id = requestAdvance(ctxOf(c), {
      workerId: v.id(b.workerId, 'workerId'),
      amountKes: v.kes(b, 'amountKes'),
      reason: v.str(b, 'reason', { max: 200 }),
      idemKey: keyOf(c),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/advances/:id/decide', perm('advance.decide'), idem, (c) => {
    const b = json(c);
    v.only(b, ['decision', 'note']);
    decideAdvance(
      ctxOf(c),
      idParam(c),
      v.oneOf(b, 'decision', ['approved', 'rejected'] as const),
      v.str(b, 'note', { optional: true, max: 300 }),
    );
    return c.json({ data: { ok: true } });
  });
  app.get('/api/deductions', perm('data.view'), (c) =>
    c.json({ data: listDeductions(ctxOf(c), c.req.query('open') === '1') }),
  );
  app.post('/api/deductions', perm('deduction.propose'), idem, (c) => {
    const b = json(c);
    v.only(b, ['workerId', 'kind', 'amountKes', 'reason']);
    const id = proposeDeduction(ctxOf(c), {
      workerId: v.id(b.workerId, 'workerId'),
      kind: v.oneOf(b, 'kind', DEDUCTION_KINDS),
      amountKes: v.kes(b, 'amountKes'),
      reason: v.str(b, 'reason', { max: 200 }),
      idemKey: keyOf(c),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/deductions/:id/decide', perm('deduction.decide'), idem, (c) => {
    const b = json(c);
    v.only(b, ['decision', 'note']);
    decideDeduction(
      ctxOf(c),
      idParam(c),
      v.oneOf(b, 'decision', ['approved', 'rejected'] as const),
      v.str(b, 'note', { optional: true, max: 300 }),
    );
    return c.json({ data: { ok: true } });
  });

  // ---- pay runs and payouts -------------------------------------------------------------------
  const optionsOf = (b: Record<string, unknown>) => {
    const ids = (k: string): number[] | undefined => {
      const x = b[k];
      if (x === undefined) return undefined;
      if (!Array.isArray(x) || x.length > 200) throw badRequest('Send a short list of ids.', k);
      return x.map((n) => v.id(n, k));
    };
    const dates = b.excludeDates;
    if (dates !== undefined && (!Array.isArray(dates) || dates.length > 7))
      throw badRequest('Send up to 7 dates.', 'excludeDates');
    return {
      ...(ids('deferDeductionIds')
        ? { deferDeductionIds: ids('deferDeductionIds') as number[] }
        : {}),
      ...(ids('deferAdjustmentIds')
        ? { deferAdjustmentIds: ids('deferAdjustmentIds') as number[] }
        : {}),
      ...(Array.isArray(dates) ? { excludeDates: dates.map((d) => v.date({ d }, 'd')) } : {}),
      ...(b.note === undefined ? {} : { note: v.str(b, 'note', { optional: true, max: 200 }) }),
    };
  };
  app.get('/api/runs', perm('data.view'), (c) => c.json({ data: listRuns(ctxOf(c)) }));
  app.get('/api/runs/periods', perm('run.prepare'), (c) => c.json({ data: periodsView(ctxOf(c)) }));
  app.get('/api/payouts/exceptions', perm('data.view'), (c) =>
    c.json({ data: payoutExceptions(ctxOf(c)) }),
  );
  app.post('/api/runs/prepare', perm('run.prepare'), idem, (c) => {
    const b = json(c);
    v.only(b, [
      'siteId',
      'periodEnd',
      'deferDeductionIds',
      'deferAdjustmentIds',
      'excludeDates',
      'note',
    ]);
    const r = prepareRun(ctxOf(c), {
      siteId: v.id(b.siteId, 'siteId'),
      periodEnd: v.date(b, 'periodEnd'),
      options: optionsOf(b),
      idemKey: keyOf(c),
    });
    return c.json({ data: r }, r.replayed ? 200 : 201);
  });
  app.get('/api/runs/:id', perm('data.view'), (c) =>
    c.json({ data: runView(ctxOf(c), idParam(c)) }),
  );
  app.post('/api/runs/:id/rebuild', perm('run.prepare'), idem, (c) => {
    const b = json(c);
    v.only(b, ['deferDeductionIds', 'deferAdjustmentIds', 'excludeDates', 'note']);
    const r = rebuildRun(ctxOf(c), idParam(c), optionsOf(b), keyOf(c));
    return c.json({ data: r }, r.replayed ? 200 : 201);
  });
  app.post('/api/runs/:id/approve', perm('run.approve'), idem, (c) => {
    approveRun(ctxOf(c), idParam(c));
    return c.json({ data: { ok: true } });
  });
  app.post('/api/runs/:id/reverse', perm('run.reverse'), idem, (c) => {
    const b = json(c);
    v.only(b, ['reason']);
    return c.json(
      {
        data: { id: reverseRun(ctxOf(c), idParam(c), v.str(b, 'reason', { max: 300 }), keyOf(c)) },
      },
      201,
    );
  });
  app.get('/api/runs/:id/payout-file', perm('run.approve'), (c) => {
    const f = payoutFile(ctxOf(c), idParam(c));
    return c.json({ data: f });
  });
  app.post('/api/runs/:id/payout', perm('payout.run'), idem, (c) =>
    c.json({ data: runPayouts(ctxOf(c), idParam(c)) }),
  );
  app.post('/api/payouts/:id/retry', perm('payout.run'), idem, (c) =>
    c.json({ data: { outcome: retryPayout(ctxOf(c), idParam(c)) } }),
  );

  // ---- payslips, worker view, disputes --------------------------------------------------------
  app.get('/api/me/home', perm('worker.self'), (c) => c.json({ data: workerHome(ctxOf(c)) }));
  app.get('/api/payslips/:id', anyPerm('worker.self', 'data.view'), (c) =>
    c.json({ data: payslipView(ctxOf(c), idParam(c)) }),
  );
  app.post('/api/payslips/:id/acknowledge', perm('worker.self'), idem, (c) =>
    c.json({ data: { at: acknowledgePayslip(ctxOf(c), idParam(c)) } }),
  );
  app.get('/api/disputes', anyPerm('worker.self', 'data.view'), (c) =>
    c.json({ data: listDisputes(ctxOf(c)) }),
  );
  app.post('/api/disputes', perm('worker.self'), idem, (c) => {
    const b = json(c);
    v.only(b, ['payslipId', 'date', 'message']);
    const id = raiseDispute(ctxOf(c), {
      ...(b.payslipId === undefined ? {} : { payslipId: v.id(b.payslipId, 'payslipId') }),
      ...(b.date === undefined ? {} : { date: v.date(b, 'date') }),
      message: v.str(b, 'message', { max: 400 }),
      idemKey: keyOf(c),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/disputes/:id/resolve', perm('dispute.resolve'), idem, (c) => {
    const b = json(c);
    v.only(b, ['outcome', 'note', 'amountKes']);
    return c.json({
      data: resolveDispute(ctxOf(c), idParam(c), {
        outcome: v.oneOf(b, 'outcome', ['upheld', 'declined'] as const),
        note: v.str(b, 'note', { max: 300 }),
        ...(b.amountKes === undefined ? {} : { amountKes: v.kes(b, 'amountKes') }),
      }),
    });
  });

  // ---- reviews, reports, audit ----------------------------------------------------------------
  app.get('/api/review/duplicates', perm('review.view'), (c) =>
    c.json({ data: duplicateCandidates(ctxOf(c)) }),
  );
  app.post('/api/review/duplicates', perm('review.decide'), idem, (c) => {
    const b = json(c);
    v.only(b, ['workerA', 'workerB', 'decision', 'retireWorkerId', 'note']);
    decideDuplicate(ctxOf(c), {
      workerA: v.id(b.workerA, 'workerA'),
      workerB: v.id(b.workerB, 'workerB'),
      decision: v.oneOf(b, 'decision', ['same_person', 'different_people'] as const),
      ...(b.retireWorkerId === undefined
        ? {}
        : { retireWorkerId: v.id(b.retireWorkerId, 'retireWorkerId') }),
      note: v.str(b, 'note', { optional: true, max: 300 }),
    });
    return c.json({ data: { ok: true } });
  });
  app.get('/api/review/ghosts', perm('review.view'), (c) => c.json({ data: ghostCheck(ctxOf(c)) }));
  app.get('/api/dashboard', perm('data.view'), (c) => c.json({ data: dashboard(ctxOf(c)) }));
  app.get('/api/audit', perm('audit.view'), (c) => {
    const before = c.req.query('before');
    const action = c.req.query('action');
    return c.json({
      data: auditLog(ctxOf(c), {
        ...(before ? { before: v.id(before, 'before') } : {}),
        ...(action ? { action } : {}),
        limit: 50,
      }),
    });
  });
  app.get('/api/books', perm('audit.view'), (c) =>
    c.json({ data: { checks: verifyBooks(db), trialBalance: trialBalance(db) } }),
  );

  app.notFound((c) =>
    c.json({ error: { code: 'not_found', message: 'There is nothing at that address.' } }, 404),
  );

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      const retry = (err as HttpError & { retryAfterSeconds?: number }).retryAfterSeconds;
      if (retry) c.header('Retry-After', String(retry));
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.field ? { field: err.field } : {}),
          },
        },
        err.status as 400,
      );
    }
    const msg = err instanceof Error ? err.message : 'unknown';
    // Database constraint failures are our own rules refusing a write: say so without internals.
    if (
      /append-only|exceed|cannot change|cannot be deleted|cannot be decided|cannot be approved|already|open exceptions|frozen|CHECK constraint|UNIQUE constraint|must equal|only an approved|only a confirmed|does not match/.test(
        msg,
      )
    )
      return c.json(
        {
          error: {
            code: 'rule_violation',
            message: 'That change would break a money rule, so it was not made.',
          },
        },
        409,
      );
    console.error(
      JSON.stringify({
        level: 'error',
        requestId: c.get('requestId'),
        path: c.req.path,
        message: msg.slice(0, 200),
      }),
    );
    return c.json(
      {
        error: {
          code: 'internal',
          message: 'Something went wrong on our side. Nothing was saved. Try again.',
        },
      },
      500,
    );
  });

  return app;
}

function publicUser(a: {
  id: number | null;
  name: string;
  role: string;
  siteId: number | null;
  workerId: number | null;
}) {
  return { id: a.id, name: a.name, role: a.role, siteId: a.siteId, workerId: a.workerId };
}
