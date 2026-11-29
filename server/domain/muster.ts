import { minutesFor, STATUSES, type AttendanceStatus } from '../../shared/pay.ts';
import { addDays, daysBetween, isDate, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { assertSite, requireUserId } from './scope.ts';
import { loadSettings } from './settings.ts';
import { rateOn } from './setup.ts';

/** A roll can be recorded for today or up to this many days back. */
export const BACKFILL_DAYS = 14;

export interface EntryInput {
  workerId: number;
  status: AttendanceStatus;
  minutes?: number;
  note?: string;
}

export interface Submitted {
  id: number;
  version: number;
  replayed: boolean;
}

/**
 * Record a roll for a site and day. The whole roll goes in together or not at all. The same idempotency key sent
 * again (a retry after a lost answer, or the phone sending a saved roll twice) returns the first result and writes
 * nothing. A day that already has a live roll is refused: change it by flagging and resubmitting, or by a correction.
 */
export function submitMuster(
  ctx: Ctx,
  input: { siteId: number; date: string; entries: EntryInput[]; idemKey: string },
): Submitted {
  requirePerm(ctx, 'muster.record');
  const userId = requireUserId(ctx);
  assertSite(ctx, input.siteId);
  const prior = get<{ id: number; version: number }>(
    ctx.db,
    'SELECT id, version FROM muster_submissions WHERE idem_key = ?',
    input.idemKey,
  );
  if (prior) return { id: prior.id, version: prior.version, replayed: true };

  if (!isDate(input.date)) throw unprocessable('Use a date like 2026-11-28.', 'date');
  const today = nairobiDate(ctx.now());
  if (input.date > today)
    throw unprocessable('A roll cannot be recorded for a future day.', 'date');
  if (daysBetween(input.date, today) > BACKFILL_DAYS)
    throw unprocessable(`A roll can only be recorded for the last ${BACKFILL_DAYS} days.`, 'date');
  if (input.entries.length === 0) throw unprocessable('Mark at least one worker.', 'entries');
  if (input.entries.length > 200)
    throw unprocessable('A roll can hold at most 200 workers.', 'entries');
  const site = get<{ active: number }>(
    ctx.db,
    'SELECT active FROM sites WHERE id = ?',
    input.siteId,
  );
  if (!site || site.active !== 1) throw unprocessable('That site is closed.', 'siteId');

  const rules = loadSettings(ctx.db).rules;
  const seen = new Set<number>();
  const rows: {
    workerId: number;
    roleId: number;
    status: AttendanceStatus;
    minutes: number;
    rate: number;
    note: string;
  }[] = [];
  for (const e of input.entries) {
    if (!STATUSES.includes(e.status))
      throw unprocessable('Choose present, half day, late or absent.', 'status');
    if (seen.has(e.workerId)) throw unprocessable('A worker can appear on a roll once.', 'entries');
    seen.add(e.workerId);
    const w = get<{
      id: number;
      worker_no: string;
      first_name: string;
      role_id: number;
      active: number;
    }>(
      ctx.db,
      'SELECT id, worker_no, first_name, role_id, active FROM workers WHERE id = ?',
      e.workerId,
    );
    if (!w) throw notFound('We could not find one of the workers.');
    const label = `${w.worker_no} ${w.first_name}`;
    if (w.active !== 1) throw unprocessable(`${label} is not active.`, 'entries');
    const minutes = minutesFor(e.status, e.minutes, rules);
    if (minutes === null)
      throw unprocessable(
        e.status === 'late'
          ? `Enter the hours ${label} worked.`
          : `${label}: that number of hours does not fit "${e.status}".`,
        'entries',
      );
    const rate = rateOn(ctx.db, w.role_id, input.date);
    if (rate === null)
      throw unprocessable(`There is no daily rate for ${label} on that day.`, 'entries');
    rows.push({
      workerId: w.id,
      roleId: w.role_id,
      status: e.status,
      minutes,
      rate,
      note: (e.note ?? '').slice(0, 120),
    });
  }

  return tx(ctx.db, () => {
    const live = get<{ id: number; status: string }>(
      ctx.db,
      `SELECT id, status FROM muster_submissions WHERE site_id = ? AND date = ? AND status IN ('submitted','confirmed')`,
      input.siteId,
      input.date,
    );
    if (live)
      throw conflict(
        live.status === 'confirmed'
          ? 'This day is confirmed and locked. Ask for a correction with a reason.'
          : 'This day already has a roll waiting for the manager. Ask them to flag it if it needs changing.',
        'roll_exists',
      );
    const clash = all<{ worker_no: string; first_name: string; site_name: string }>(
      ctx.db,
      `SELECT w.worker_no, w.first_name, si.name AS site_name
         FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id
         JOIN workers w ON w.id = e.worker_id JOIN sites si ON si.id = s.site_id
        WHERE e.date = ? AND s.status IN ('submitted','confirmed') AND e.worker_id IN (${rows.map(() => '?').join(',')})
        ORDER BY w.worker_no`,
      input.date,
      ...rows.map((r) => r.workerId),
    );
    if (clash.length)
      throw conflict(
        `${clash.map((c) => `${c.worker_no} ${c.first_name}`).join(', ')} ${clash.length === 1 ? 'is' : 'are'} already on the ${clash[0]?.site_name} roll for that day. Remove them from this roll.`,
        'worker_on_other_site',
      );
    const version =
      (get<{ v: number | null }>(
        ctx.db,
        'SELECT MAX(version) AS v FROM muster_submissions WHERE site_id = ? AND date = ?',
        input.siteId,
        input.date,
      )?.v ?? 0) + 1;
    const id = insert(
      ctx.db,
      `INSERT INTO muster_submissions (site_id, date, version, status, submitted_by, submitted_at, idem_key) VALUES (?,?,?,'submitted',?,?,?)`,
      input.siteId,
      input.date,
      version,
      userId,
      ctx.now(),
      input.idemKey,
    );
    for (const r of rows)
      insert(
        ctx.db,
        `INSERT INTO attendance_entries (submission_id, site_id, date, worker_id, role_id, status, minutes, rate_kes, note) VALUES (?,?,?,?,?,?,?,?,?)`,
        id,
        input.siteId,
        input.date,
        r.workerId,
        r.roleId,
        r.status,
        r.minutes,
        r.rate,
        r.note,
      );
    audit(ctx, 'muster.submit', 'muster', id, {
      siteId: input.siteId,
      date: input.date,
      version,
      workers: rows.length,
    });
    return { id, version, replayed: false };
  });
}

/**
 * The manager's decision on a roll. Confirming locks the day. Flagging sends it back to the foreman with a note, who
 * resubmits it as a new version. The person who recorded a roll cannot decide it, whatever their role.
 */
export function decideMuster(
  ctx: Ctx,
  submissionId: number,
  decision: 'confirmed' | 'flagged',
  note: string,
): void {
  requirePerm(ctx, 'muster.confirm');
  const userId = requireUserId(ctx);
  tx(ctx.db, () => {
    const s = get<{
      id: number;
      site_id: number;
      date: string;
      status: string;
      submitted_by: number;
      version: number;
    }>(
      ctx.db,
      'SELECT id, site_id, date, status, submitted_by, version FROM muster_submissions WHERE id = ?',
      submissionId,
    );
    if (!s) throw notFound('We could not find that roll.');
    if (s.status !== 'submitted')
      throw conflict(
        s.status === 'confirmed'
          ? 'That day is already confirmed.'
          : 'That roll was already flagged.',
        'already_decided',
      );
    if (s.submitted_by === userId)
      throw forbidden('You recorded this roll, so someone else has to confirm it.');
    if (decision === 'flagged' && note.trim().length < 3)
      throw unprocessable('Say what is wrong so the foreman can fix it.', 'note');
    run(
      ctx.db,
      `UPDATE muster_submissions SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'submitted'`,
      decision,
      userId,
      ctx.now(),
      note.trim().slice(0, 300),
      submissionId,
    );
    audit(
      ctx,
      decision === 'confirmed' ? 'muster.confirm' : 'muster.flag',
      'muster',
      submissionId,
      {
        siteId: s.site_id,
        date: s.date,
        version: s.version,
      },
    );
  });
}

export interface RosterRow {
  workerId: number;
  workerNo: string;
  firstName: string;
  roleName: string;
  rateKes: number | null;
  /** From the live roll, when there is one. */
  status: AttendanceStatus | null;
  minutes: number | null;
  entryId: number | null;
  /** Set when this worker is on another site's live roll for the day. */
  elsewhere: string | null;
}

export interface RollInfo {
  id: number;
  version: number;
  status: 'submitted' | 'confirmed' | 'flagged';
  submittedBy: string;
  submittedAt: number;
  decidedBy: string | null;
  decidedAt: number | null;
  note: string;
}

export interface RosterView {
  site: { id: number; name: string };
  date: string;
  /** The live roll, or the latest flagged one when there is no live roll. */
  roll: RollInfo | null;
  workers: RosterRow[];
  /** Whether a new roll can be submitted for this day. */
  open: boolean;
}

/** The workers of a site for a day, with whatever the live roll says about each. */
export function rosterView(ctx: Ctx, siteId: number, date: string): RosterView {
  assertSite(ctx, siteId);
  if (!isDate(date)) throw unprocessable('Use a date like 2026-11-28.', 'date');
  const site = get<{ id: number; name: string }>(
    ctx.db,
    'SELECT id, name FROM sites WHERE id = ?',
    siteId,
  );
  if (!site) throw notFound();
  const roll = get<{
    id: number;
    version: number;
    status: RollInfo['status'];
    submitted_at: number;
    decided_at: number | null;
    decision_note: string;
    sub_name: string;
    dec_name: string | null;
  }>(
    ctx.db,
    `SELECT s.id, s.version, s.status, s.submitted_at, s.decided_at, s.decision_note, u.name AS sub_name, d.name AS dec_name
       FROM muster_submissions s JOIN users u ON u.id = s.submitted_by LEFT JOIN users d ON d.id = s.decided_by
      WHERE s.site_id = ? AND s.date = ? ORDER BY CASE WHEN s.status = 'flagged' THEN 1 ELSE 0 END, s.version DESC LIMIT 1`,
    siteId,
    date,
  );
  const live = roll && roll.status !== 'flagged' ? roll.id : null;
  // A flagged roll's marks are shown again so the foreman can fix them and send the roll again.
  const basis = live ?? (roll?.status === 'flagged' ? roll.id : null);
  const workers = all<{
    id: number;
    worker_no: string;
    first_name: string;
    role_name: string;
    role_id: number;
    status: AttendanceStatus | null;
    minutes: number | null;
    entry_id: number | null;
    elsewhere: string | null;
  }>(
    ctx.db,
    `SELECT w.id, w.worker_no, w.first_name, r.name AS role_name, w.role_id,
            e.status, e.minutes, e.id AS entry_id,
            (SELECT si.name FROM attendance_entries x JOIN muster_submissions xs ON xs.id = x.submission_id JOIN sites si ON si.id = xs.site_id
              WHERE x.worker_id = w.id AND x.date = ? AND xs.status IN ('submitted','confirmed') AND xs.site_id != ? LIMIT 1) AS elsewhere
       FROM workers w JOIN job_roles r ON r.id = w.role_id
       LEFT JOIN attendance_entries e ON e.worker_id = w.id AND e.submission_id = ?
      WHERE (w.site_id = ? AND w.active = 1) OR e.id IS NOT NULL
      ORDER BY w.worker_no`,
    date,
    siteId,
    basis ?? 0,
    siteId,
  );
  return {
    site,
    date,
    roll: roll
      ? {
          id: roll.id,
          version: roll.version,
          status: roll.status,
          submittedBy: roll.sub_name,
          submittedAt: roll.submitted_at,
          decidedBy: roll.dec_name,
          decidedAt: roll.decided_at,
          note: roll.decision_note,
        }
      : null,
    workers: workers.map((w) => ({
      workerId: w.id,
      workerNo: w.worker_no,
      firstName: w.first_name,
      roleName: w.role_name,
      rateKes: rateOn(ctx.db, w.role_id, date),
      status: w.status,
      minutes: w.minutes,
      entryId: w.entry_id,
      elsewhere: w.elsewhere,
    })),
    open: live === null,
  };
}

export interface DaySummary {
  date: string;
  rollId: number | null;
  status: 'none' | 'submitted' | 'confirmed' | 'flagged';
  present: number;
  half: number;
  late: number;
  absent: number;
  overtimeMinutes: number;
  note: string;
}

/** The last days of a site, newest first, with what became of each roll. */
export function recentDays(ctx: Ctx, siteId: number, days = 14): DaySummary[] {
  assertSite(ctx, siteId);
  const today = nairobiDate(ctx.now());
  const from = addDays(today, -(days - 1));
  const rolls = all<{
    id: number;
    date: string;
    status: DaySummary['status'];
    decision_note: string;
  }>(
    ctx.db,
    `SELECT id, date, status, decision_note FROM muster_submissions s
      WHERE site_id = ? AND date >= ? AND id = (SELECT id FROM muster_submissions m WHERE m.site_id = s.site_id AND m.date = s.date
        ORDER BY CASE WHEN m.status = 'flagged' THEN 1 ELSE 0 END, m.version DESC LIMIT 1)`,
    siteId,
    from,
  );
  const byDate = new Map(rolls.map((r) => [r.date, r]));
  const out: DaySummary[] = [];
  const std = loadSettings(ctx.db).rules.standardMinutes;
  for (let i = 0; i < days; i += 1) {
    const date = addDays(today, -i);
    const r = byDate.get(date);
    const counts = r
      ? all<{ status: AttendanceStatus; n: number; ot: number }>(
          ctx.db,
          `SELECT status, COUNT(*) AS n, COALESCE(SUM(CASE WHEN minutes > ? THEN minutes - ? ELSE 0 END),0) AS ot FROM attendance_entries WHERE submission_id = ? GROUP BY status`,
          std,
          std,
          r.id,
        )
      : [];
    const n = (s: AttendanceStatus) => counts.find((c) => c.status === s)?.n ?? 0;
    out.push({
      date,
      rollId: r?.id ?? null,
      status: r?.status ?? 'none',
      present: n('present'),
      half: n('half'),
      late: n('late'),
      absent: n('absent'),
      overtimeMinutes: counts.reduce((s, c) => s + c.ot, 0),
      note: r?.decision_note ?? '',
    });
  }
  return out;
}

export interface InboxRoll {
  id: number;
  siteId: number;
  siteName: string;
  date: string;
  version: number;
  submittedBy: string;
  submittedAt: number;
  present: number;
  half: number;
  late: number;
  absent: number;
  overtimeMinutes: number;
  mine: boolean;
}

/** Rolls waiting for a decision, oldest first. `mine` marks the ones this person recorded and so cannot confirm. */
export function musterInbox(ctx: Ctx): InboxRoll[] {
  requirePerm(ctx, 'muster.confirm');
  const std = loadSettings(ctx.db).rules.standardMinutes;
  return all<{
    id: number;
    site_id: number;
    site_name: string;
    date: string;
    version: number;
    submitted_by: number;
    sub_name: string;
    submitted_at: number;
    present: number;
    half: number;
    late: number;
    absent: number;
    ot: number;
  }>(
    ctx.db,
    `SELECT s.id, s.site_id, si.name AS site_name, s.date, s.version, s.submitted_by, u.name AS sub_name, s.submitted_at,
            SUM(e.status = 'present') AS present, SUM(e.status = 'half') AS half, SUM(e.status = 'late') AS late, SUM(e.status = 'absent') AS absent,
            COALESCE(SUM(CASE WHEN e.minutes > ? THEN e.minutes - ? ELSE 0 END),0) AS ot
       FROM muster_submissions s JOIN sites si ON si.id = s.site_id JOIN users u ON u.id = s.submitted_by
       JOIN attendance_entries e ON e.submission_id = s.id
      WHERE s.status = 'submitted' GROUP BY s.id ORDER BY s.date, s.id`,
    std,
    std,
  ).map((r) => ({
    id: r.id,
    siteId: r.site_id,
    siteName: r.site_name,
    date: r.date,
    version: r.version,
    submittedBy: r.sub_name,
    submittedAt: r.submitted_at,
    present: r.present,
    half: r.half,
    late: r.late,
    absent: r.absent,
    overtimeMinutes: r.ot,
    mine: r.submitted_by === ctx.actor.id,
  }));
}

/** Look a worker up by number, for adding a person from another site to a roll. Names and numbers only. */
export function lookupWorker(
  ctx: Ctx,
  workerNo: string,
): { id: number; workerNo: string; firstName: string; siteName: string; roleName: string } {
  requirePerm(ctx, 'muster.record');
  const w = get<{
    id: number;
    worker_no: string;
    first_name: string;
    site_name: string;
    role_name: string;
    active: number;
  }>(
    ctx.db,
    `SELECT w.id, w.worker_no, w.first_name, si.name AS site_name, r.name AS role_name, w.active
       FROM workers w JOIN sites si ON si.id = w.site_id JOIN job_roles r ON r.id = w.role_id WHERE w.worker_no = ?`,
    workerNo.trim().toUpperCase(),
  );
  if (!w || w.active !== 1) throw notFound('No active worker has that number.');
  return {
    id: w.id,
    workerNo: w.worker_no,
    firstName: w.first_name,
    siteName: w.site_name,
    roleName: w.role_name,
  };
}
