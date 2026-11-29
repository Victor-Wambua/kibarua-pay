import { dayPay, periodFor } from '../../shared/pay.ts';
import { addDays, nairobiDate } from '../../shared/time.ts';
import { all, get, scalar } from '../db/core.ts';
import { forbidden } from '../lib/errors.ts';
import { effectiveDays } from './attendance.ts';
import { outstandingFor } from './charges.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { duplicateCandidates, ghostRows } from './review.ts';
import { loadSettings } from './settings.ts';
import { rateOn, statutorySets } from './setup.ts';

export interface WeekCost {
  siteId: number;
  siteName: string;
  periodEnd: string;
  workerDays: number;
  grossKes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  runState: 'none' | 'prepared' | 'approved';
}

export interface Attention {
  key: string;
  label: string;
  count: number;
  /** Which screen handles it. */
  where: string;
}

export interface Dashboard {
  today: string;
  weeks: WeekCost[];
  siteTotals: { siteId: number; siteName: string; grossKes: number; overtimeShareBp: number }[];
  advancesOutstandingKes: number;
  openDisputes: number;
  runsByState: { state: string; count: number }[];
  attention: Attention[];
  standardMinutes: number;
}

/** What the employer reads: cost per site and week, overtime, advances, disputes, runs, and what needs a person. */
export function dashboard(ctx: Ctx): Dashboard {
  requirePerm(ctx, 'data.view');
  const settings = loadSettings(ctx.db);
  const today = nairobiDate(ctx.now());
  const current = periodFor(today, settings.payDow);
  const first = addDays(current.end, -7 * 5);
  const sites = all<{ id: number; name: string }>(
    ctx.db,
    'SELECT id, name FROM sites WHERE active = 1 ORDER BY id',
  );
  const days = effectiveDays(ctx.db, { from: addDays(first, -6), to: today });
  const weeks: WeekCost[] = [];
  for (let i = 5; i >= 0; i -= 1) {
    const end = addDays(current.end, -7 * i);
    const start = addDays(end, -6);
    for (const s of sites) {
      const mine = days.filter((d) => d.siteId === s.id && d.date >= start && d.date <= end);
      let gross = 0;
      let regular = 0;
      let overtime = 0;
      for (const d of mine) {
        const p = dayPay(d.rateKes, d.minutes, settings.rules);
        gross += p.totalKes;
        regular += p.regularMinutes;
        overtime += p.overtimeMinutes;
      }
      const run = get<{ state: 'prepared' | 'approved' }>(
        ctx.db,
        `SELECT state FROM pay_runs WHERE site_id = ? AND period_end = ? AND kind = 'regular' AND state IN ('prepared','approved')`,
        s.id,
        end,
      );
      weeks.push({
        siteId: s.id,
        siteName: s.name,
        periodEnd: end,
        workerDays: mine.filter((d) => d.status !== 'absent').length,
        grossKes: gross,
        regularMinutes: regular,
        overtimeMinutes: overtime,
        runState: run?.state ?? 'none',
      });
    }
  }
  const siteTotals = sites.map((s) => {
    const mine = weeks.filter((w) => w.siteId === s.id);
    const ot = mine.reduce((a, w) => a + w.overtimeMinutes, 0);
    const all_ = mine.reduce((a, w) => a + w.regularMinutes + w.overtimeMinutes, 0);
    return {
      siteId: s.id,
      siteName: s.name,
      grossKes: mine.reduce((a, w) => a + w.grossKes, 0),
      overtimeShareBp: all_ === 0 ? 0 : Math.round((ot * 10_000) / all_),
    };
  });
  const c = (sql: string, ...p: (string | number)[]) => scalar<number>(ctx.db, sql, p, 0);
  const workers = all<{ id: number }>(ctx.db, 'SELECT id FROM workers');
  const attention: Attention[] = [
    {
      key: 'rolls',
      label: 'Rolls waiting for the manager',
      count: c(`SELECT COUNT(*) FROM muster_submissions WHERE status = 'submitted'`),
      where: '#/inbox',
    },
    {
      key: 'flagged',
      label: 'Flagged rolls not yet resent',
      count: c(
        `SELECT COUNT(*) FROM muster_submissions s WHERE s.status = 'flagged' AND s.date >= ? AND NOT EXISTS (SELECT 1 FROM muster_submissions t WHERE t.site_id = s.site_id AND t.date = s.date AND t.version > s.version)`,
        addDays(today, -14),
      ),
      where: '#/inbox',
    },
    {
      key: 'corrections',
      label: 'Corrections waiting',
      count: c(`SELECT COUNT(*) FROM corrections WHERE state = 'requested'`),
      where: '#/inbox',
    },
    {
      key: 'advances',
      label: 'Advance requests waiting',
      count: c(`SELECT COUNT(*) FROM advances WHERE state = 'requested'`),
      where: '#/inbox',
    },
    {
      key: 'deductions',
      label: 'Deductions waiting',
      count: c(`SELECT COUNT(*) FROM deductions WHERE state = 'proposed'`),
      where: '#/inbox',
    },
    {
      key: 'disputes',
      label: 'Worker disputes open',
      count: c(`SELECT COUNT(*) FROM disputes WHERE state = 'open'`),
      where: '#/inbox',
    },
    {
      key: 'approve',
      label: 'Pay runs waiting for approval',
      count: c(`SELECT COUNT(*) FROM pay_runs WHERE state = 'prepared' AND kind = 'regular'`),
      where: '#/runs',
    },
    {
      key: 'blocked',
      label: 'Pay runs with an open exception',
      count: c(
        `SELECT COUNT(DISTINCT r.id) FROM pay_runs r JOIN run_exceptions x ON x.run_id = r.id WHERE r.state = 'prepared' AND x.severity = 'blocking'`,
      ),
      where: '#/runs',
    },
    {
      key: 'payout',
      label: 'Payout lines rejected',
      count: c(
        `SELECT COUNT(*) FROM payouts p JOIN pay_runs r ON r.id = p.run_id AND r.state = 'approved' JOIN payout_attempts a ON a.payout_id = p.id
          AND a.attempt_no = (SELECT MAX(attempt_no) FROM payout_attempts y WHERE y.payout_id = p.id) WHERE a.outcome = 'rejected'`,
      ),
      where: '#/runs',
    },
  ];
  if (['manager', 'auditor'].includes(ctx.actor.role))
    attention.push({
      key: 'duplicates',
      label: 'Possible duplicate workers',
      count: duplicateCandidates(ctx).length,
      where: '#/review',
    });
  return {
    today,
    weeks,
    siteTotals,
    advancesOutstandingKes: workers.reduce((s, w) => s + outstandingFor(ctx.db, w.id), 0),
    openDisputes: c(`SELECT COUNT(*) FROM disputes WHERE state = 'open'`),
    runsByState: all<{ state: string; n: number }>(
      ctx.db,
      `SELECT state, COUNT(*) AS n FROM pay_runs WHERE kind = 'regular' GROUP BY state ORDER BY state`,
    ).map((r) => ({ state: r.state, count: r.n })),
    attention: attention.filter((a) => a.count > 0),
    standardMinutes: settings.rules.standardMinutes,
  };
}

export interface AuditRow {
  id: number;
  at: number;
  actor: string;
  role: string;
  action: string;
  entity: string;
  entityId: string;
  detail: Record<string, unknown>;
}

export function auditLog(
  ctx: Ctx,
  opts: { before?: number; action?: string; limit: number },
): AuditRow[] {
  requirePerm(ctx, 'audit.view');
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.before) {
    where.push('id < ?');
    params.push(opts.before);
  }
  if (opts.action) {
    where.push('action LIKE ?');
    params.push(`${opts.action.replace(/[%_]/g, '')}%`);
  }
  return all<{
    id: number;
    at: number;
    actor_name: string;
    actor_role: string;
    action: string;
    entity: string;
    entity_id: string;
    detail: string;
  }>(
    ctx.db,
    `SELECT id, at, actor_name, actor_role, action, entity, entity_id, detail FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
    ...params,
    Math.min(opts.limit, 100),
  ).map((r) => ({
    id: r.id,
    at: r.at,
    actor: r.actor_name,
    role: r.actor_role,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    detail: JSON.parse(r.detail) as Record<string, unknown>,
  }));
}

export interface SetupView {
  employer: string;
  sites: { id: number; name: string; kind: string; active: boolean; workers: number }[];
  roles: {
    id: number;
    name: string;
    rateKes: number | null;
    history: { effectiveFrom: string; rateKes: number }[];
  }[];
  workers: {
    id: number;
    workerNo: string;
    firstName: string;
    roleId: number;
    roleName: string;
    siteId: number;
    siteName: string;
    phoneMasked: string;
    active: boolean;
  }[];
  settings: ReturnType<typeof loadSettings>;
  statutory: ReturnType<typeof statutorySets>;
  users: { id: number; username: string; name: string; role: string; siteId: number | null }[];
  ghosts: ReturnType<typeof ghostRows>;
}

export function setupView(ctx: Ctx): SetupView {
  if (ctx.actor.role === 'worker' || ctx.actor.role === 'foreman') throw forbidden();
  const today = nairobiDate(ctx.now());
  return {
    employer:
      get<{ name: string }>(ctx.db, 'SELECT name FROM employers ORDER BY id LIMIT 1')?.name ?? '',
    sites: all<{ id: number; name: string; kind: string; active: number; workers: number }>(
      ctx.db,
      `SELECT s.id, s.name, s.kind, s.active, (SELECT COUNT(*) FROM workers w WHERE w.site_id = s.id AND w.active = 1) AS workers FROM sites s ORDER BY s.id`,
    ).map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      active: s.active === 1,
      workers: s.workers,
    })),
    roles: all<{ id: number; name: string }>(
      ctx.db,
      'SELECT id, name FROM job_roles ORDER BY id',
    ).map((r) => ({
      id: r.id,
      name: r.name,
      rateKes: rateOn(ctx.db, r.id, today),
      history: all<{ effective_from: string; rate_kes: number }>(
        ctx.db,
        'SELECT effective_from, rate_kes FROM role_rates WHERE role_id = ? ORDER BY effective_from DESC, id DESC',
        r.id,
      ).map((h) => ({ effectiveFrom: h.effective_from, rateKes: h.rate_kes })),
    })),
    workers: all<{
      id: number;
      worker_no: string;
      first_name: string;
      role_id: number;
      role_name: string;
      site_id: number;
      site_name: string;
      phone_masked: string;
      active: number;
    }>(
      ctx.db,
      `SELECT w.id, w.worker_no, w.first_name, w.role_id, r.name AS role_name, w.site_id, si.name AS site_name, w.phone_masked, w.active
         FROM workers w JOIN job_roles r ON r.id = w.role_id JOIN sites si ON si.id = w.site_id ORDER BY w.worker_no`,
    ).map((w) => ({
      id: w.id,
      workerNo: w.worker_no,
      firstName: w.first_name,
      roleId: w.role_id,
      roleName: w.role_name,
      siteId: w.site_id,
      siteName: w.site_name,
      phoneMasked: w.phone_masked,
      active: w.active === 1,
    })),
    settings: loadSettings(ctx.db),
    statutory: statutorySets(ctx.db),
    users:
      ctx.actor.role === 'owner'
        ? all<{ id: number; username: string; name: string; role: string; site_id: number | null }>(
            ctx.db,
            'SELECT id, username, name, role, site_id FROM users WHERE active = 1 ORDER BY role, username',
          ).map((u) => ({
            id: u.id,
            username: u.username,
            name: u.name,
            role: u.role,
            siteId: u.site_id,
          }))
        : [],
    ghosts: ['manager', 'auditor'].includes(ctx.actor.role) ? ghostRows(ctx.db, today) : [],
  };
}
