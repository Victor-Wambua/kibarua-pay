import { get } from '../db/core.ts';
import { forbidden, notFound } from '../lib/errors.ts';
import type { Ctx } from './context.ts';

/**
 * A foreman may touch only their own site. Everyone else with a staff role sees every site. A foreman asking for
 * another site gets the same "not found" as a site that does not exist, so ids cannot be probed.
 */
export function assertSite(ctx: Ctx, siteId: number): void {
  if (ctx.actor.role === 'foreman' && ctx.actor.siteId !== siteId) throw notFound();
  if (!get(ctx.db, 'SELECT id FROM sites WHERE id = ?', siteId))
    throw notFound('We could not find that site.');
}

/** A worker may touch only their own record. */
export function assertSelf(ctx: Ctx, workerId: number): void {
  if (ctx.actor.role === 'worker' && ctx.actor.workerId !== workerId) throw notFound();
}

export function requireWorker(ctx: Ctx): number {
  if (ctx.actor.role !== 'worker' || ctx.actor.workerId === null)
    throw forbidden('Only a worker can do that.');
  return ctx.actor.workerId;
}

export function requireUserId(ctx: Ctx): number {
  if (ctx.actor.id === null) throw forbidden('Sign in as a staff member.');
  return ctx.actor.id;
}
