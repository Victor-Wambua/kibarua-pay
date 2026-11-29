import './guard.ts';
import type { SqlJsStatic } from 'sql.js';
import { openNodeDb } from '../server/db/nodeSqlite.ts';
import { openSqlJsDb } from '../server/db/sqljs.ts';
import type { Db } from '../server/db/core.ts';
import { insert } from '../server/db/core.ts';
import type { Actor, Ctx } from '../server/domain/context.ts';
import { decideMuster, submitMuster, type EntryInput } from '../server/domain/muster.ts';
import { createRole, createSite, createWorker } from '../server/domain/setup.ts';
import { hmacHex } from '../server/lib/crypto.ts';
import { initBooks } from '../server/seed/base.ts';
import type { AttendanceStatus } from '../shared/pay.ts';
import { startOfNairobiDay } from '../shared/time.ts';

let sqlJsModule: Promise<SqlJsStatic> | undefined;

/** A fresh, migrated database. `KIBARUA_TEST_DB=sqljs` runs the same tests on the browser's SQLite build. */
export async function openTestDb(): Promise<Db> {
  if (process.env.KIBARUA_TEST_DB === 'sqljs') {
    const { default: initSqlJs } = await import('sql.js');
    sqlJsModule ??= initSqlJs();
    return openSqlJsDb(await sqlJsModule);
  }
  return openNodeDb(':memory:');
}

/** A mutable clock set to a chosen Nairobi time on a fixed day, so no test depends on the date it runs. */
export function fixedClock(date = '2026-11-28', hour = 9) {
  let t = startOfNairobiDay(date) + hour * 3600 * 1000;
  return {
    now: () => t,
    set: (d: string, h = 9) => {
      t = startOfNairobiDay(d) + h * 3600 * 1000;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}
export type Clock = ReturnType<typeof fixedClock>;

export const USERS = {
  owner: { id: 1, name: 'Test Owner', role: 'owner', siteKey: null },
  fa: { id: 2, name: 'Foreman A', role: 'foreman', siteKey: 'a' },
  fb: { id: 3, name: 'Foreman B', role: 'foreman', siteKey: 'b' },
  manager: { id: 4, name: 'Manager One', role: 'manager', siteKey: null },
  manager2: { id: 5, name: 'Manager Two', role: 'manager', siteKey: null },
  accountant: { id: 6, name: 'Accountant One', role: 'accountant', siteKey: null },
  accountant2: { id: 7, name: 'Accountant Two', role: 'accountant', siteKey: null },
  auditor: { id: 8, name: 'Auditor', role: 'auditor', siteKey: null },
} as const;
export type UserKey = keyof typeof USERS;

export interface World {
  db: Db;
  clock: Clock;
  siteA: number;
  siteB: number;
  roles: { mason: number; helper: number };
  /** Site A: m1 (Mason, KES 1,000), h1 h2 h3 (Helper, KES 700). Site B: b1 (Helper). */
  w: { m1: number; h1: number; h2: number; h3: number; b1: number };
  as: (key: UserKey) => Ctx;
  worker: (workerId: number) => Ctx;
  /** A foreman submits a roll and a manager confirms it. */
  day: (site: 'a' | 'b', date: string, marks: Marks) => number;
  /** Submit only (no confirmation). */
  submit: (site: 'a' | 'b', date: string, marks: Marks) => number;
  confirm: (submissionId: number) => void;
}

export type Mark = AttendanceStatus | [AttendanceStatus, number];
export type Marks = Partial<Record<keyof World['w'], Mark>>;

export const PHONE_KEY = 'test-phone-key';

/** Friday 2026-11-27 is a pay day, and "today" is Saturday 2026-11-28. Two sites, two roles, five workers, eight users. */
export async function openWorld(opts: { today?: string } = {}): Promise<World> {
  const db = await openTestDb();
  const today = opts.today ?? '2026-11-28';
  const clock = fixedClock(today);
  initBooks(db, { now: clock.now(), employerName: 'Test Works Ltd', effectiveFrom: '2026-01-01' });
  const row = (u: (typeof USERS)[UserKey], siteId: number | null) =>
    insert(
      db,
      'INSERT INTO users (id, username, name, role, pin_hash, site_id, created_at) VALUES (?,?,?,?,?,?,0)',
      u.id,
      u.name.toLowerCase().replace(/[^a-z0-9]/g, ''),
      u.name,
      u.role,
      'x',
      siteId,
    );
  row(USERS.owner, null);
  const actor = (u: (typeof USERS)[UserKey], siteId: number | null): Actor => ({
    id: u.id,
    name: u.name,
    role: u.role,
    siteId,
    workerId: null,
  });
  const ownerCtx: Ctx = { db, now: clock.now, actor: actor(USERS.owner, null), requestId: 'test' };
  const siteA = createSite(ownerCtx, { name: 'Site A', kind: 'building' });
  const siteB = createSite(ownerCtx, { name: 'Site B', kind: 'farm' });
  const sites = { a: siteA, b: siteB } as const;
  for (const k of Object.keys(USERS) as UserKey[]) {
    if (k === 'owner') continue;
    const u = USERS[k];
    row(u, u.siteKey ? sites[u.siteKey] : null);
  }
  const mason = createRole(ownerCtx, { name: 'Mason', rateKes: 1_000 });
  const helper = createRole(ownerCtx, { name: 'Helper', rateKes: 700 });
  let n = 0;
  const mk = async (name: string, roleId: number, siteId: number) => {
    n += 1;
    const phone = `25470000${String(100 + n).padStart(4, '0')}`;
    return createWorker(ownerCtx, {
      firstName: name,
      roleId,
      siteId,
      phoneMasked: `${phone.slice(0, 4)}****${phone.slice(-3)}`,
      phoneHash: await hmacHex(PHONE_KEY, phone),
    }).id;
  };
  const w = {
    m1: await mk('Kamau', mason, siteA),
    h1: await mk('Achieng', helper, siteA),
    h2: await mk('Wanjiru', helper, siteA),
    h3: await mk('Odhiambo', helper, siteA),
    b1: await mk('Chebet', helper, siteB),
  };
  const as = (key: UserKey): Ctx => {
    const u = USERS[key];
    return {
      db,
      now: clock.now,
      actor: actor(u, u.siteKey ? sites[u.siteKey] : null),
      requestId: 'test',
    };
  };
  let seq = 0;
  const entries = (marks: Marks): EntryInput[] =>
    (Object.entries(marks) as [keyof typeof w, Mark][]).map(([k, m]) =>
      Array.isArray(m)
        ? { workerId: w[k], status: m[0], minutes: m[1] }
        : { workerId: w[k], status: m },
    );
  const submit = (site: 'a' | 'b', date: string, marks: Marks) => {
    seq += 1;
    return submitMuster(as(site === 'a' ? 'fa' : 'fb'), {
      siteId: sites[site],
      date,
      entries: entries(marks),
      idemKey: `test-roll-${seq}`,
    }).id;
  };
  const confirm = (id: number) => decideMuster(as('manager'), id, 'confirmed', '');
  return {
    db,
    clock,
    siteA,
    siteB,
    roles: { mason, helper },
    w,
    as,
    worker: (workerId) => ({
      db,
      now: clock.now,
      actor: { id: null, name: 'Worker', role: 'worker', siteId: null, workerId },
      requestId: 'test',
    }),
    day: (site, date, marks) => {
      const id = submit(site, date, marks);
      confirm(id);
      return id;
    },
    submit,
    confirm,
  };
}

/** The Saturday-to-Friday week that ended on 2026-11-27. */
export const WEEK = [
  '2026-11-21',
  '2026-11-22',
  '2026-11-23',
  '2026-11-24',
  '2026-11-25',
  '2026-11-26',
  '2026-11-27',
] as const;
export const WEEK_END = '2026-11-27';

let keySeq = 0;
/** A fresh idempotency key. */
export const key = (prefix = 'k'): string => `${prefix}-${(keySeq += 1)}`;
