import type { Role } from '../../shared/permissions.ts';
import type { Clock } from '../../shared/time.ts';
import type { Db } from '../db/core.ts';

export interface Actor {
  /** The user id; null for a worker (who has no user row) and for the system. */
  id: number | null;
  name: string;
  role: Role;
  /** A foreman's own site; null for everyone else. */
  siteId: number | null;
  /** The worker record a worker login belongs to; null for staff. */
  workerId: number | null;
}

/** Everything a domain function needs. Time and the actor are explicit; nothing reads a global clock. */
export interface Ctx {
  db: Db;
  now: Clock;
  actor: Actor;
  requestId: string;
}

export const SYSTEM_ACTOR: Actor = {
  id: null,
  name: 'System',
  role: 'owner',
  siteId: null,
  workerId: null,
};
