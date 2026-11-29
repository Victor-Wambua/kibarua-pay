import type { Role } from '../shared/permissions.ts';
import { normalisePhone } from '../shared/phone.ts';
import { all, get, insert, run, tx } from './db/core.ts';
import type { Db } from './db/core.ts';
import type { Config } from './config.ts';
import type { Actor, Ctx } from './domain/context.ts';
import { audit } from './domain/audit.ts';
import { requirePerm } from './domain/guard.ts';
import { conflict, tooMany, unauthorized, unprocessable } from './lib/errors.ts';
import {
  hashSecret,
  hmacHex,
  randomToken,
  safeEqual,
  sha256Hex,
  verifySecret,
} from './lib/crypto.ts';

export const COOKIE_NAME = 'kibarua_sid';

const MAX_FAILURES = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 15 * 60_000;

/** A PIN is 6 to 12 digits. It is rate limited and locked out, never the only protection. */
export const isValidPin = (pin: unknown): pin is string =>
  typeof pin === 'string' && /^\d{6,12}$/.test(pin);

interface UserRow {
  id: number;
  username: string;
  name: string;
  role: Exclude<Role, 'worker'>;
  pin_hash: string;
  site_id: number | null;
  active: number;
}

let dummyHash: Promise<string> | undefined;

export interface Session {
  token: string;
  csrf: string;
  actor: Actor;
}

const staffActor = (u: Pick<UserRow, 'id' | 'name' | 'role' | 'site_id'>): Actor => ({
  id: u.id,
  name: u.name,
  role: u.role,
  siteId: u.site_id,
  workerId: null,
});

function checkLock(db: Db, now: () => number, key: string): void {
  const a = get<{ failures: number; locked_until: number }>(
    db,
    'SELECT failures, locked_until FROM login_attempts WHERE username = ?',
    key,
  );
  if (a && a.locked_until > now()) {
    const seconds = Math.ceil((a.locked_until - now()) / 1000);
    throw tooMany(`Too many wrong tries. Wait ${seconds} seconds and try again.`, seconds);
  }
}

function recordFailure(db: Db, now: () => number, key: string): void {
  const a = get<{ failures: number }>(
    db,
    'SELECT failures FROM login_attempts WHERE username = ?',
    key,
  );
  const failures = (a?.failures ?? 0) + 1;
  const lock =
    failures >= MAX_FAILURES
      ? Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** (failures - MAX_FAILURES))
      : 0;
  run(
    db,
    `INSERT INTO login_attempts (username, failures, locked_until, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(username) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until, updated_at = excluded.updated_at`,
    key,
    failures,
    lock ? now() + lock : 0,
    now(),
  );
}

async function openSession(
  db: Db,
  config: Config,
  now: () => number,
  who: { userId: number } | { workerId: number },
): Promise<{ token: string; csrf: string }> {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const t = now();
  insert(
    db,
    'INSERT INTO sessions (token_hash, user_id, worker_id, csrf_token, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?,?)',
    await sha256Hex(token),
    'userId' in who ? who.userId : null,
    'workerId' in who ? who.workerId : null,
    csrf,
    t,
    t,
    t + config.sessionTtlMs,
  );
  return { token, csrf };
}

/**
 * Check a username and PIN. After 5 wrong tries the account is locked for 30 seconds, doubling each time up to 15
 * minutes. A wrong PIN and an unknown username look the same, in message and in time.
 */
export async function login(
  db: Db,
  config: Config,
  now: () => number,
  username: string,
  pin: string,
): Promise<Session> {
  const key = username.trim().toLowerCase();
  checkLock(db, now, key);
  const user = get<UserRow>(
    db,
    'SELECT id, username, name, role, pin_hash, site_id, active FROM users WHERE username = ?',
    key,
  );
  dummyHash ??= hashSecret('not-a-real-pin', config.pbkdf2Iterations);
  const ok = await verifySecret(pin, user ? user.pin_hash : await dummyHash);
  if (!user || !ok || user.active !== 1) {
    recordFailure(db, now, key);
    throw unauthorized('That username and PIN do not match.');
  }
  run(db, 'DELETE FROM login_attempts WHERE username = ?', key);
  const s = await openSession(db, config, now, { userId: user.id });
  return { ...s, actor: staffActor(user) };
}

/**
 * A worker signs in with their worker number and phone number. That is a weak check (a phone number is not secret), so it
 * opens only the worker's own record, which holds no ID number and no bank detail, and it is locked out after wrong tries
 * exactly like a PIN. A wrong number and an unknown worker look the same.
 */
export async function workerLogin(
  db: Db,
  config: Config,
  now: () => number,
  workerNo: string,
  phone: string,
): Promise<Session> {
  const no = workerNo.trim().toUpperCase();
  const key = `w:${no}`;
  checkLock(db, now, key);
  const normal = normalisePhone(phone);
  const w = get<{ id: number; first_name: string; phone_hash: string; active: number }>(
    db,
    'SELECT id, first_name, phone_hash, active FROM workers WHERE worker_no = ?',
    no,
  );
  const sent = await hmacHex(config.phoneHashKey, normal ?? 'invalid');
  const ok = !!w && !!normal && w.active === 1 && safeEqual(sent, w.phone_hash);
  if (!w || !ok) {
    recordFailure(db, now, key);
    throw unauthorized('That worker number and phone number do not match.');
  }
  run(db, 'DELETE FROM login_attempts WHERE username = ?', key);
  const s = await openSession(db, config, now, { workerId: w.id });
  return {
    ...s,
    actor: { id: null, name: w.first_name, role: 'worker', siteId: null, workerId: w.id },
  };
}

export type LoadedSession =
  { actor: Actor; csrf: string; expiresAt: number; idleAt: number } | 'idle' | null;

/** Look a session up. Past its idle limit it is deleted and reported as `idle` so the page can say why. */
export async function loadSession(
  db: Db,
  config: Config,
  now: () => number,
  token: string | undefined,
): Promise<LoadedSession> {
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = get<{
    csrf_token: string;
    last_seen_at: number;
    expires_at: number;
    user_id: number | null;
    worker_id: number | null;
    u_name: string | null;
    u_role: Exclude<Role, 'worker'> | null;
    u_site: number | null;
    u_active: number | null;
    w_name: string | null;
    w_active: number | null;
  }>(
    db,
    `SELECT s.csrf_token, s.last_seen_at, s.expires_at, s.user_id, s.worker_id,
            u.name AS u_name, u.role AS u_role, u.site_id AS u_site, u.active AS u_active, w.first_name AS w_name, w.active AS w_active
       FROM sessions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN workers w ON w.id = s.worker_id WHERE s.token_hash = ?`,
    hash,
  );
  if (!row) return null;
  const t = now();
  const active = row.user_id !== null ? row.u_active === 1 : row.w_active === 1;
  if (row.expires_at <= t || !active) {
    run(db, 'DELETE FROM sessions WHERE token_hash = ?', hash);
    return null;
  }
  if (t - row.last_seen_at > config.idleTimeoutMs) {
    run(db, 'DELETE FROM sessions WHERE token_hash = ?', hash);
    return 'idle';
  }
  if (t - row.last_seen_at > 20_000)
    run(db, 'UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', t, hash);
  const actor: Actor =
    row.user_id !== null
      ? {
          id: row.user_id,
          name: row.u_name ?? '',
          role: row.u_role as Role,
          siteId: row.u_site,
          workerId: null,
        }
      : { id: null, name: row.w_name ?? '', role: 'worker', siteId: null, workerId: row.worker_id };
  return {
    actor,
    csrf: row.csrf_token,
    expiresAt: row.expires_at,
    idleAt: Math.max(t, row.last_seen_at) + config.idleTimeoutMs,
  };
}

export async function logout(db: Db, token: string | undefined): Promise<void> {
  if (token) run(db, 'DELETE FROM sessions WHERE token_hash = ?', await sha256Hex(token));
}

export const csrfOk = (sent: string | undefined, expected: string): boolean =>
  !!sent && safeEqual(sent, expected);

export interface NewUser {
  username: string;
  name: string;
  role: Exclude<Role, 'worker'>;
  siteId: number | null;
  pin: string;
  /** A hash can be supplied (the demo seed does, to avoid hashing at start-up). */
  pinHash?: string;
}

/** Add a staff login. The PIN is checked and hashed before anything is written; it is stored only as a salted slow hash. */
export async function createUser(ctx: Ctx, config: Config, u: NewUser): Promise<number> {
  requirePerm(ctx, 'setup.manage');
  if (!/^[a-z0-9]{2,40}$/.test(u.username))
    throw unprocessable('Use 2 to 40 lowercase letters or digits.', 'username');
  if (!u.pinHash && !isValidPin(u.pin))
    throw unprocessable('The PIN must be 6 to 12 digits.', 'pin');
  if ((u.role === 'foreman') !== (u.siteId !== null))
    throw unprocessable('A foreman needs a site, and no one else has one.', 'siteId');
  const pinHash = u.pinHash ?? (await hashSecret(u.pin, config.pbkdf2Iterations));
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT id FROM users WHERE username = ?', u.username))
      throw conflict('That username is taken.', 'duplicate_username');
    const id = insert(
      ctx.db,
      `INSERT INTO users (username, name, role, pin_hash, site_id, created_at) VALUES (?,?,?,?,?,?)`,
      u.username,
      u.name,
      u.role,
      pinHash,
      u.siteId,
      ctx.now(),
    );
    audit(ctx, 'user.create', 'user', id, { username: u.username, role: u.role });
    return id;
  });
}

export function listLogins(
  db: Db,
): { id: number; username: string; name: string; role: Role; siteId: number | null }[] {
  return all<UserRow>(
    db,
    'SELECT id, username, name, role, pin_hash, site_id, active FROM users WHERE active = 1 ORDER BY role, username',
  ).map((u) => ({
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role,
    siteId: u.site_id,
  }));
}
