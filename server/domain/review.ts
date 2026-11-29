import { addDays, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { requireUserId } from './scope.ts';

/** First names compared the way people mis-spell them: case, doubled letters, and the common k/c, ph/f swaps. */
export function nameKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck|c(?=[aou])/g, 'k')
    .replace(/(.)\1+/g, '$1');
}

/** Edit distance, small strings only. */
export function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0] as number;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = row[j] as number;
      row[j] = Math.min(
        cur + 1,
        (row[j - 1] as number) + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = cur;
    }
  }
  return row[b.length] as number;
}

export interface DuplicatePair {
  a: WorkerBrief;
  b: WorkerBrief;
  reasons: string[];
}

export interface WorkerBrief {
  id: number;
  workerNo: string;
  firstName: string;
  roleName: string;
  siteName: string;
  phoneMasked: string;
  daysLast28: number;
}

/**
 * Pairs of active workers that might be one person: the same phone, or a near-identical first name on the same site.
 * This only suggests. A person decides; nothing is merged.
 */
export function duplicateCandidates(ctx: Ctx): DuplicatePair[] {
  requirePerm(ctx, 'review.view');
  const from = addDays(nairobiDate(ctx.now()), -27);
  const ws = all<{
    id: number;
    worker_no: string;
    first_name: string;
    role_name: string;
    site_id: number;
    site_name: string;
    phone_hash: string;
    phone_masked: string;
    days: number;
  }>(
    ctx.db,
    `SELECT w.id, w.worker_no, w.first_name, r.name AS role_name, w.site_id, si.name AS site_name, w.phone_hash, w.phone_masked,
            (SELECT COUNT(*) FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id AND s.status = 'confirmed'
              WHERE e.worker_id = w.id AND e.date >= ? AND e.status != 'absent') AS days
       FROM workers w JOIN job_roles r ON r.id = w.role_id JOIN sites si ON si.id = w.site_id WHERE w.active = 1 ORDER BY w.id`,
    from,
  );
  const reviewed = new Set(
    all<{ worker_a: number; worker_b: number }>(
      ctx.db,
      'SELECT worker_a, worker_b FROM duplicate_reviews',
    ).map((r) => `${r.worker_a}|${r.worker_b}`),
  );
  const brief = (w: (typeof ws)[number]): WorkerBrief => ({
    id: w.id,
    workerNo: w.worker_no,
    firstName: w.first_name,
    roleName: w.role_name,
    siteName: w.site_name,
    phoneMasked: w.phone_masked,
    daysLast28: w.days,
  });
  const out: DuplicatePair[] = [];
  for (let i = 0; i < ws.length; i += 1) {
    for (let j = i + 1; j < ws.length; j += 1) {
      const a = ws[i] as (typeof ws)[number];
      const b = ws[j] as (typeof ws)[number];
      if (reviewed.has(`${a.id}|${b.id}`)) continue;
      const reasons: string[] = [];
      if (a.phone_hash === b.phone_hash) reasons.push('Same phone number');
      const ka = nameKey(a.first_name);
      const kb = nameKey(b.first_name);
      if (a.site_id === b.site_id && ka.length >= 4 && kb.length >= 4 && distance(ka, kb) <= 1)
        reasons.push('Very similar first name on the same site');
      if (reasons.length) out.push({ a: brief(a), b: brief(b), reasons });
    }
  }
  return out;
}

/**
 * Record a person's decision about a pair. "Same person" asks which record to retire, which stops it being put on
 * future rolls; the days already recorded stay exactly as they were. "Different people" stops the pair being suggested.
 */
export function decideDuplicate(
  ctx: Ctx,
  input: {
    workerA: number;
    workerB: number;
    decision: 'same_person' | 'different_people';
    retireWorkerId?: number;
    note: string;
  },
): void {
  requirePerm(ctx, 'review.decide');
  const userId = requireUserId(ctx);
  const [a, b] =
    input.workerA < input.workerB ? [input.workerA, input.workerB] : [input.workerB, input.workerA];
  if (a === b) throw unprocessable('Choose two different workers.', 'workerA');
  tx(ctx.db, () => {
    for (const id of [a, b])
      if (!get(ctx.db, 'SELECT id FROM workers WHERE id = ?', id))
        throw notFound('We could not find that worker.');
    if (get(ctx.db, 'SELECT id FROM duplicate_reviews WHERE worker_a = ? AND worker_b = ?', a, b))
      throw conflict('That pair was already reviewed.', 'already_reviewed');
    let retired: number | null = null;
    if (input.decision === 'same_person') {
      if (input.retireWorkerId !== a && input.retireWorkerId !== b)
        throw unprocessable('Choose which of the two records to retire.', 'retireWorkerId');
      retired = input.retireWorkerId;
      run(ctx.db, 'UPDATE workers SET active = 0 WHERE id = ?', retired);
    }
    insert(
      ctx.db,
      `INSERT INTO duplicate_reviews (worker_a, worker_b, decision, retired_worker_id, note, decided_by, at) VALUES (?,?,?,?,?,?,?)`,
      a,
      b,
      input.decision,
      retired,
      input.note.trim().slice(0, 300),
      userId,
      ctx.now(),
    );
    audit(ctx, 'duplicate.decide', 'worker', a, { with: b, decision: input.decision, retired });
  });
}

export interface GhostRow {
  workerId: number;
  workerNo: string;
  firstName: string;
  siteName: string;
  reason: string;
  lastConfirmedDay: string | null;
}

/**
 * Workers who are being paid something (an approved advance or a paid payout in the last 28 days) but have no
 * confirmed attendance in the last 14. That is a pattern worth a look, not proof of anything.
 */
export function ghostCheck(ctx: Ctx): GhostRow[] {
  requirePerm(ctx, 'review.view');
  return ghostRows(ctx.db, nairobiDate(ctx.now()));
}

export function ghostRows(db: Db, today: string): GhostRow[] {
  const attFrom = addDays(today, -13);
  const ws = all<{
    id: number;
    worker_no: string;
    first_name: string;
    site_name: string;
    last_day: string | null;
  }>(
    db,
    `SELECT w.id, w.worker_no, w.first_name, si.name AS site_name,
            (SELECT MAX(e.date) FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id AND s.status = 'confirmed'
              WHERE e.worker_id = w.id AND e.status != 'absent') AS last_day
       FROM workers w JOIN sites si ON si.id = w.site_id WHERE w.active = 1 ORDER BY w.worker_no`,
  );
  const out: GhostRow[] = [];
  for (const w of ws) {
    if (w.last_day !== null && w.last_day >= attFrom) continue;
    const advance = get<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM advances WHERE worker_id = ? AND state = 'approved' AND decided_at >= ?`,
      w.id,
      Date.parse(`${addDays(today, -27)}T00:00:00Z`) - 3 * 3_600_000,
    );
    const paid = get<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM payout_attempts a JOIN payouts p ON p.id = a.payout_id WHERE p.worker_id = ? AND a.outcome = 'paid' AND a.at >= ?`,
      w.id,
      Date.parse(`${addDays(today, -27)}T00:00:00Z`) - 3 * 3_600_000,
    );
    const reasons: string[] = [];
    if ((advance?.n ?? 0) > 0) reasons.push('an advance was approved');
    if ((paid?.n ?? 0) > 0) reasons.push('a payout was made');
    if (reasons.length)
      out.push({
        workerId: w.id,
        workerNo: w.worker_no,
        firstName: w.first_name,
        siteName: w.site_name,
        reason: `In the last 28 days ${reasons.join(' and ')}, but there is no confirmed attendance in the last 14 days.`,
        lastConfirmedDay: w.last_day,
      });
  }
  return out;
}
