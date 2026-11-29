import { isDate, nairobiDate } from '../../shared/time.ts';
import { statutoryProblem, type StatutoryLine } from '../../shared/pay.ts';
import { all, get, insert, scalar, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';

export function createEmployer(ctx: Ctx, name: string): number {
  requirePerm(ctx, 'setup.manage');
  const id = insert(
    ctx.db,
    'INSERT INTO employers (name, created_at) VALUES (?, ?)',
    name,
    ctx.now(),
  );
  audit(ctx, 'employer.create', 'employer', id, { name });
  return id;
}

export function createSite(
  ctx: Ctx,
  input: { name: string; kind: 'building' | 'farm' | 'factory' | 'other' },
): number {
  requirePerm(ctx, 'setup.manage');
  const employer = get<{ id: number }>(ctx.db, 'SELECT id FROM employers ORDER BY id LIMIT 1');
  if (!employer) throw unprocessable('Set up the employer first.');
  if (get(ctx.db, 'SELECT id FROM sites WHERE name = ?', input.name))
    throw conflict('A site with that name exists.', 'duplicate_site');
  const id = insert(
    ctx.db,
    'INSERT INTO sites (employer_id, name, kind, created_at) VALUES (?,?,?,?)',
    employer.id,
    input.name,
    input.kind,
    ctx.now(),
  );
  audit(ctx, 'site.create', 'site', id, { name: input.name, kind: input.kind });
  return id;
}

/** A job role and its first daily rate. */
export function createRole(
  ctx: Ctx,
  input: { name: string; rateKes: number; effectiveFrom?: string },
): number {
  requirePerm(ctx, 'setup.manage');
  if (get(ctx.db, 'SELECT id FROM job_roles WHERE name = ?', input.name))
    throw conflict('A role with that name exists.', 'duplicate_role');
  return tx(ctx.db, () => {
    const id = insert(
      ctx.db,
      'INSERT INTO job_roles (name, created_at) VALUES (?, ?)',
      input.name,
      ctx.now(),
    );
    insert(
      ctx.db,
      'INSERT INTO role_rates (role_id, effective_from, rate_kes, created_by, created_at) VALUES (?,?,?,?,?)',
      id,
      input.effectiveFrom ?? '2000-01-01',
      input.rateKes,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'role.create', 'role', id, { name: input.name, rateKes: input.rateKes });
    return id;
  });
}

/** A new daily rate from a date. History is kept: a day already recorded keeps the rate it was recorded with. */
export function setRate(
  ctx: Ctx,
  input: { roleId: number; rateKes: number; effectiveFrom: string },
): number {
  requirePerm(ctx, 'setup.manage');
  if (!get(ctx.db, 'SELECT id FROM job_roles WHERE id = ?', input.roleId)) throw notFound();
  if (!isDate(input.effectiveFrom))
    throw unprocessable('Use a date like 2026-11-28.', 'effectiveFrom');
  if (input.effectiveFrom < nairobiDate(ctx.now()))
    throw unprocessable('A new rate cannot start in the past.', 'effectiveFrom');
  const id = insert(
    ctx.db,
    'INSERT INTO role_rates (role_id, effective_from, rate_kes, created_by, created_at) VALUES (?,?,?,?,?)',
    input.roleId,
    input.effectiveFrom,
    input.rateKes,
    ctx.actor.id,
    ctx.now(),
  );
  audit(ctx, 'rate.set', 'role', input.roleId, {
    rateKes: input.rateKes,
    effectiveFrom: input.effectiveFrom,
  });
  return id;
}

/** The daily rate for a role on a date: the latest one effective on or before it. */
export function rateOn(db: Db, roleId: number, date: string): number | null {
  const row = get<{ rate_kes: number }>(
    db,
    `SELECT rate_kes FROM role_rates WHERE role_id = ? AND effective_from <= ? ORDER BY effective_from DESC, id DESC LIMIT 1`,
    roleId,
    date,
  );
  return row?.rate_kes ?? null;
}

export interface NewWorker {
  firstName: string;
  roleId: number;
  siteId: number;
  phoneMasked: string;
  phoneHash: string;
}

/** Worker numbers are W1001, W1002 ... in the order workers are added. */
export function createWorker(ctx: Ctx, w: NewWorker): { id: number; workerNo: string } {
  requirePerm(ctx, 'setup.manage');
  if (!get(ctx.db, 'SELECT id FROM job_roles WHERE id = ?', w.roleId))
    throw unprocessable('Choose a role.', 'roleId');
  if (!get(ctx.db, 'SELECT id FROM sites WHERE id = ?', w.siteId))
    throw unprocessable('Choose a site.', 'siteId');
  return tx(ctx.db, () => {
    const next = scalar<number>(
      ctx.db,
      `SELECT COALESCE(MAX(CAST(SUBSTR(worker_no, 2) AS INTEGER)), 1000) + 1 FROM workers`,
      [],
      1001,
    );
    if (next > 9999) throw unprocessable('The worker numbers are used up.');
    const workerNo = `W${next}`;
    const id = insert(
      ctx.db,
      `INSERT INTO workers (worker_no, first_name, role_id, site_id, phone_hash, phone_masked, created_at) VALUES (?,?,?,?,?,?,?)`,
      workerNo,
      w.firstName,
      w.roleId,
      w.siteId,
      w.phoneHash,
      w.phoneMasked,
      ctx.now(),
    );
    audit(ctx, 'worker.create', 'worker', id, { workerNo, roleId: w.roleId, siteId: w.siteId });
    return { id, workerNo };
  });
}

/** Fix a number, for example after a rejected payout. The old hash and mask are overwritten; the audit row names the worker, not the number. */
export function setWorkerPhone(
  ctx: Ctx,
  workerId: number,
  phone: { phoneMasked: string; phoneHash: string },
): void {
  requirePerm(ctx, 'worker.phone');
  const w = get<{ id: number; worker_no: string }>(
    ctx.db,
    'SELECT id, worker_no FROM workers WHERE id = ?',
    workerId,
  );
  if (!w) throw notFound('We could not find that worker.');
  ctx.db
    .prepare('UPDATE workers SET phone_hash = ?, phone_masked = ? WHERE id = ?')
    .run(phone.phoneHash, phone.phoneMasked, workerId);
  audit(ctx, 'worker.phone', 'worker', workerId, { workerNo: w.worker_no });
}

export interface StatutorySet {
  id: number;
  effectiveFrom: string;
  note: string;
  lines: (StatutoryLine & { position: number })[];
}

export function statutorySets(db: Db): StatutorySet[] {
  const sets = all<{ id: number; effective_from: string; note: string }>(
    db,
    'SELECT id, effective_from, note FROM statutory_sets ORDER BY effective_from DESC, id DESC',
  );
  return sets.map((s) => ({
    id: s.id,
    effectiveFrom: s.effective_from,
    note: s.note,
    lines: all<{
      position: number;
      name: string;
      kind: 'percent' | 'flat';
      value: number;
      min_gross_kes: number;
    }>(
      db,
      'SELECT position, name, kind, value, min_gross_kes FROM statutory_lines WHERE set_id = ? ORDER BY position',
      s.id,
    ).map((l) => ({
      position: l.position,
      name: l.name,
      kind: l.kind,
      value: l.value,
      minGrossKes: l.min_gross_kes,
    })),
  }));
}

/** The lines in force on a date: the latest set effective on or before it. */
export function statutoryOn(db: Db, date: string): StatutoryLine[] {
  const set = get<{ id: number }>(
    db,
    'SELECT id FROM statutory_sets WHERE effective_from <= ? ORDER BY effective_from DESC, id DESC LIMIT 1',
    date,
  );
  if (!set) return [];
  return all<{ name: string; kind: 'percent' | 'flat'; value: number; min_gross_kes: number }>(
    db,
    'SELECT name, kind, value, min_gross_kes FROM statutory_lines WHERE set_id = ? ORDER BY position',
    set.id,
  ).map((l) => ({ name: l.name, kind: l.kind, value: l.value, minGrossKes: l.min_gross_kes }));
}

/** Save an edited example table as a new version. The old versions stay, so a frozen run can always be explained. */
export function saveStatutory(
  ctx: Ctx,
  input: { effectiveFrom: string; note: string; lines: StatutoryLine[] },
): number {
  requirePerm(ctx, 'setup.manage');
  if (!isDate(input.effectiveFrom))
    throw unprocessable('Use a date like 2026-11-28.', 'effectiveFrom');
  const problem = statutoryProblem(input.lines);
  if (problem) throw unprocessable(problem, 'lines');
  return tx(ctx.db, () => {
    const id = insert(
      ctx.db,
      'INSERT INTO statutory_sets (effective_from, note, created_by, created_at) VALUES (?,?,?,?)',
      input.effectiveFrom,
      input.note,
      ctx.actor.id,
      ctx.now(),
    );
    input.lines.forEach((l, i) =>
      insert(
        ctx.db,
        'INSERT INTO statutory_lines (set_id, position, name, kind, value, min_gross_kes) VALUES (?,?,?,?,?,?)',
        id,
        i,
        l.name,
        l.kind,
        l.value,
        l.minGrossKes,
      ),
    );
    audit(ctx, 'statutory.save', 'statutory_set', id, {
      effectiveFrom: input.effectiveFrom,
      lines: input.lines.length,
    });
    return id;
  });
}
