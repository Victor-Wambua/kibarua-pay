/**
 * The demo's invented workforce, built by replaying four weeks of working days through the real domain code with a
 * movable clock, so every number on screen was produced by the same functions the live screens call. Nothing here is
 * real: names, numbers, sites and amounts are made up. The result depends only on `now`.
 */
import { createUser } from '../auth.ts';
import type { Config } from '../config.ts';
import { all, get, insert } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { requestCorrection } from '../domain/attendance.ts';
import {
  decideAdvance,
  decideDeduction,
  proposeDeduction,
  requestAdvance,
} from '../domain/charges.ts';
import type { Actor, Ctx } from '../domain/context.ts';
import { decideMuster, submitMuster, type EntryInput } from '../domain/muster.ts';
import { runPayouts } from '../domain/payouts.ts';
import { acknowledgePayslip, raiseDispute, resolveDispute } from '../domain/payslips.ts';
import { approveRun, prepareRun } from '../domain/runs.ts';
import { createRole, createSite, createWorker } from '../domain/setup.ts';
import { hmacHex } from '../lib/crypto.ts';
import { maskPhone, normalisePhone } from '../../shared/phone.ts';
import { dayOfWeek } from '../../shared/pay.ts';
import { addDays, nairobiDate, startOfNairobiDay } from '../../shared/time.ts';
import { initBooks } from './base.ts';

/** Shown on the sign-in page. Every account in the demo is invented. */
export const DEMO_PIN = '246810';

/** The staff logins, in the order they are shown. */
export const DEMO_STAFF = [
  { username: 'owner', name: 'Grace Wanjiru', role: 'owner', label: 'Employer' },
  {
    username: 'foreman',
    name: 'Peter Otieno',
    role: 'foreman',
    label: 'Foreman, Ruaka Apartments',
  },
  {
    username: 'foreman2',
    name: 'Mary Chebet',
    role: 'foreman',
    label: 'Foreman, Kitengela Greenhouse',
  },
  { username: 'manager', name: 'Samuel Kimani', role: 'manager', label: 'Site manager' },
  { username: 'accountant', name: 'Ann Njeri', role: 'accountant', label: 'Accountant' },
  { username: 'auditor', name: 'David Mutua', role: 'auditor', label: 'Auditor' },
] as const;

interface WorkerSeed {
  no: string;
  name: string;
  role: 'Mason' | 'Helper' | 'Guard' | 'Farm hand';
  site: 0 | 1;
  phone: string;
}

const NAMES_A = [
  ...['Kamau', 'Odhiambo', 'Mutua', 'Kiptoo', 'Wafula', 'Njoroge', 'Barasa', 'Mwangi'].map(
    (n) => [n, 'Mason'] as const,
  ),
  ...[
    'Achieng',
    'Wanjiku',
    'Wanjiko',
    'Otieno',
    'Chebet',
    'Kiplagat',
    'Nyambura',
    'Maina',
    'Atieno',
    'Karanja',
    'Wekesa',
    'Naliaka',
    'Mwikali',
    'Ndungu',
    'Cheruiyot',
    'Akinyi',
    'Muthoni',
    'Kiprono',
  ].map((n) => [n, 'Helper'] as const),
  ...['Ouma', 'Kilonzo', 'Lagat', 'Mumo'].map((n) => [n, 'Guard'] as const),
];
const NAMES_B = [
  'Wairimu',
  'Kipchumba',
  'Auma',
  'Mueni',
  'Kiprotich',
  'Nekesa',
  'Gitau',
  'Moraa',
  'Kerubo',
  'Rotich',
  'Anyango',
  'Chepkoech',
];

/** Worker numbers W1001 to W1042: thirty on the first site, twelve on the second. */
export const DEMO_WORKERS: WorkerSeed[] = [
  ...NAMES_A.map(([name, role], i): WorkerSeed => ({
    no: `W${1001 + i}`,
    name,
    role,
    site: 0,
    phone: `0700000${101 + i}`,
  })),
  ...NAMES_B.map((name, i): WorkerSeed => ({
    no: `W${1031 + i}`,
    name,
    role: 'Farm hand',
    site: 1,
    phone: `0700000${131 + i}`,
  })),
];
// W1007 is new this week and his number is not registered for mobile money (the simulator rejects numbers ending 000).
const W1007 = DEMO_WORKERS.find((w) => w.no === 'W1007') as WorkerSeed;
W1007.phone = '0700000000';
// W1026 and W1035 share a phone: a duplicate-worker suggestion for the review queue.
(DEMO_WORKERS.find((w) => w.no === 'W1035') as WorkerSeed).phone = (
  DEMO_WORKERS.find((w) => w.no === 'W1026') as WorkerSeed
).phone;

/** A few workers to show on the sign-in page, with their invented numbers. */
export const DEMO_WORKER_LOGINS = ['W1004', 'W1010', 'W1019'];

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SeedOptions {
  now: number;
  config: Config;
  pinHash: string;
  /** Let the page breathe between days of history. */
  yieldToMain?: () => Promise<void>;
}

export interface SeedResult {
  today: string;
  lastPayDay: string;
}

export async function seedDemo(db: Db, opts: SeedOptions): Promise<SeedResult> {
  const today = nairobiDate(opts.now);
  // The latest pay day on or before today.
  let L = today;
  while (dayOfWeek(L) !== 5) L = addDays(L, -1);
  const first = addDays(L, -20);
  let t = startOfNairobiDay(first) + 6 * 3_600_000;
  const clock = () => t;
  /** Stamp the next record this many minutes before the demo's "now", so nothing seeded is dated in the future. */
  const before = (minutes: number) => {
    t = opts.now - minutes * 60_000;
  };
  const at = (date: string, hour: number, minute = 0) => {
    t = startOfNairobiDay(date) + hour * 3_600_000 + minute * 60_000;
  };

  initBooks(db, { now: t, employerName: 'Mwangaza Works Ltd', effectiveFrom: addDays(first, -30) });
  const ownerId = insert(
    db,
    `INSERT INTO users (username, name, role, pin_hash, created_at) VALUES ('owner','Grace Wanjiru','owner',?,?)`,
    opts.pinHash,
    t,
  );
  const actorOf = (
    id: number | null,
    name: string,
    role: Actor['role'],
    siteId: number | null = null,
  ): Actor => ({
    id,
    name,
    role,
    siteId,
    workerId: null,
  });
  const ctxOf = (a: Actor): Ctx => ({ db, now: clock, actor: a, requestId: 'seed' });
  const owner = ctxOf(actorOf(ownerId, 'Grace Wanjiru', 'owner'));

  const siteIds = [
    createSite(owner, { name: 'Ruaka Apartments', kind: 'building' }),
    createSite(owner, { name: 'Kitengela Greenhouse', kind: 'farm' }),
  ];
  const roleIds: Record<string, number> = {};
  for (const [name, rate] of [
    ['Mason', 1_200],
    ['Helper', 700],
    ['Guard', 600],
    ['Farm hand', 650],
  ] as const)
    roleIds[name] = createRole(owner, { name, rateKes: rate });

  const userId: Record<string, number> = { owner: ownerId };
  for (const u of DEMO_STAFF.filter((s) => s.role !== 'owner')) {
    const siteId =
      u.username === 'foreman' ? siteIds[0] : u.username === 'foreman2' ? siteIds[1] : null;
    userId[u.username] = await createUser(owner, opts.config, {
      username: u.username,
      name: u.name,
      role: u.role,
      siteId: siteId ?? null,
      pin: '',
      pinHash: opts.pinHash,
    });
  }
  const as = (username: string): Ctx => {
    const u = DEMO_STAFF.find((s) => s.username === username) as (typeof DEMO_STAFF)[number];
    const siteId =
      username === 'foreman'
        ? (siteIds[0] as number)
        : username === 'foreman2'
          ? (siteIds[1] as number)
          : null;
    return ctxOf(actorOf(userId[username] as number, u.name, u.role, siteId));
  };

  const workerId: Record<string, number> = {};
  for (const w of DEMO_WORKERS) {
    const phone = normalisePhone(w.phone) as string;
    const r = createWorker(owner, {
      firstName: w.name,
      roleId: roleIds[w.role] as number,
      siteId: siteIds[w.site] as number,
      phoneMasked: maskPhone(phone),
      phoneHash: await hmacHex(opts.config.phoneHashKey, phone),
    });
    workerId[w.no] = r.id;
    if (r.workerNo !== w.no) throw new Error(`Worker numbering drifted: ${r.workerNo} vs ${w.no}`);
  }

  const noRoll = new Set(['W1007']); // joins late in the last week
  const rng = mulberry32(20_261_128);
  /** One site's roll for one day, generated deterministically. */
  const rollFor = (date: string, site: 0 | 1): EntryInput[] => {
    const entries: EntryInput[] = [];
    for (const w of DEMO_WORKERS.filter((x) => x.site === site)) {
      const wid = workerId[w.no] as number;
      const r = rng();
      const r2 = rng();
      if (w.no === 'W1033' && date > addDays(L, -16)) continue; // stopped coming (see the ghost check)
      if (noRoll.has(w.no) && date < addDays(L, -4)) continue;
      if (w.no === 'W1019' && date !== addDays(L, -2)) continue; // returned for one day in the last week
      if (w.no === 'W1019') {
        entries.push({ workerId: wid, status: 'present' });
        continue;
      }
      if (r < 0.08) entries.push({ workerId: wid, status: 'absent' });
      else if (r < 0.14) entries.push({ workerId: wid, status: 'half' });
      else if (r < 0.2)
        entries.push({ workerId: wid, status: 'late', minutes: 360 + Math.floor(r2 * 4) * 30 });
      else if (r2 < 0.12 && w.role !== 'Guard')
        entries.push({ workerId: wid, status: 'present', minutes: 540 + Math.floor(r2 * 8) * 30 });
      else entries.push({ workerId: wid, status: 'present' });
    }
    return entries;
  };

  let step = 0;
  const breathe = async () => {
    step += 1;
    if (opts.yieldToMain && step % 3 === 0) await opts.yieldToMain();
  };

  // ---- the past: each working day, rolls at 17:30, confirmation next morning ------------------------------------
  const yesterday = addDays(today, -1);
  const confirmUntil = yesterday; // rolls up to yesterday exist
  const keepWaiting = (date: string, site: number) => date === yesterday && date > L && site === 0; // yesterday's first-site roll waits for the manager
  const pending: { id: number; date: string; site: number }[] = [];
  const submitDay = (date: string) => {
    for (const site of [0, 1] as const) {
      const entries = rollFor(date, site);
      if (entries.length === 0) continue;
      at(date, 17, 30 + site);
      const r = submitMuster(as(site === 0 ? 'foreman' : 'foreman2'), {
        siteId: siteIds[site] as number,
        date,
        entries,
        idemKey: `seed-roll-${date}-${site}`,
      });
      pending.push({ id: r.id, date, site });
    }
  };
  const confirmDue = (date: string) => {
    for (const p of pending.splice(0, pending.length)) {
      if (keepWaiting(p.date, p.site)) {
        pending.push(p);
        continue;
      }
      at(date, 8, 10 + p.site);
      decideMuster(as('manager'), p.id, 'confirmed', '');
    }
  };

  const advances: { who: string; amount: number; reason: string; ask: string; atDate: string }[] = [
    {
      who: 'W1012',
      amount: 2_000,
      reason: 'School fees balance',
      ask: addDays(L, -12),
      atDate: addDays(L, -12),
    },
    {
      who: 'W1021',
      amount: 3_000,
      reason: 'Rent shortfall',
      ask: addDays(L, -5),
      atDate: addDays(L, -5),
    },
    { who: 'W1033', amount: 1_000, reason: 'Medical', ask: addDays(L, -6), atDate: addDays(L, -6) },
  ];
  const runsDone = new Set<string>();

  for (let d = first; d <= confirmUntil; d = addDays(d, 1)) {
    // morning: confirm yesterday's rolls, advances for the day
    confirmDue(d);
    for (const a of advances.filter((x) => x.atDate === d)) {
      at(d, 9);
      const siteTwo = DEMO_WORKERS.find((w) => w.no === a.who)?.site === 1;
      const id = requestAdvance(as(siteTwo ? 'foreman2' : 'foreman'), {
        workerId: workerId[a.who] as number,
        amountKes: a.amount,
        reason: a.reason,
        idemKey: `seed-adv-${a.who}`,
      });
      at(d, 9, 30);
      decideAdvance(as('manager'), id, 'approved', '');
    }
    // the Saturday after a pay day: prepare, approve and pay out that week's run, once the Friday roll is confirmed
    if (dayOfWeek(d) === 6) {
      const end = addDays(d, -1);
      if (end <= addDays(L, -7) && end >= addDays(L, -14) && !runsDone.has(end)) {
        runsDone.add(end);
        for (const site of [0, 1]) {
          at(d, 10, site * 5);
          const r = prepareRun(as('accountant'), {
            siteId: siteIds[site] as number,
            periodEnd: end,
            idemKey: `seed-run-${end}-${site}`,
          });
          at(d, 14, site * 5);
          approveRun(as('manager'), r.id);
          at(d, 15, site * 5);
          runPayouts(as('accountant'), r.id);
        }
      }
    }
    if (d < confirmUntil || d === confirmUntil) {
      if (dayOfWeek(d) !== 0) submitDay(d);
    }
    await breathe();
  }
  // Anything still pending after the loop is the waiting roll(s); older ones are confirmed this morning.
  if (pending.length) {
    for (const p of [...pending]) {
      if (!keepWaiting(p.date, p.site)) {
        before(60);
        decideMuster(as('manager'), p.id, 'confirmed', '');
        pending.splice(pending.indexOf(p), 1);
      }
    }
  }

  // ---- the last week: slips acknowledged, a dispute upheld, a correction asked, a deduction, requests waiting -------
  const prevEnd = addDays(L, -7);
  const slips = all<{ id: number; worker_no: string; worker_id: number }>(
    db,
    `SELECT p.id, l.worker_no, p.worker_id FROM payslips p JOIN pay_runs r ON r.id = p.run_id JOIN pay_lines l ON l.id = p.line_id WHERE r.period_end = ? ORDER BY l.worker_no`,
    prevEnd,
  );
  const workerCtx = (wid: number, name: string): Ctx =>
    ctxOf({ id: null, name, role: 'worker', siteId: null, workerId: wid });
  at(addDays(prevEnd, 2), 18);
  for (const s of slips.filter((_, i) => i % 3 === 0))
    acknowledgePayslip(workerCtx(s.worker_id, s.worker_no), s.id);

  const dispSlip = slips.find((s) => s.worker_no === 'W1010');
  if (dispSlip) {
    at(addDays(prevEnd, 3), 12);
    const id = raiseDispute(workerCtx(dispSlip.worker_id, 'Wanjiku'), {
      payslipId: dispSlip.id,
      message: 'I worked Friday until 7 pm but the slip shows 5 pm.',
      idemKey: 'seed-dispute-1',
    });
    at(addDays(prevEnd, 4), 9);
    resolveDispute(as('manager'), id, {
      outcome: 'upheld',
      note: 'Checked with the foreman. Two extra hours added.',
      amountKes: 260,
    });
  }

  at(addDays(L, -1), 10);
  const toolId = proposeDeduction(as('accountant'), {
    workerId: workerId.W1019 as number,
    kind: 'tool_loss',
    amountKes: 1_500,
    reason: 'Lost power drill, KES 1,500 agreed with the worker',
    idemKey: 'seed-tool',
  });
  at(addDays(L, -1), 11);
  decideDeduction(as('manager'), toolId, 'approved', '');

  // waiting for a person today
  before(50);
  const entry = get<{ id: number }>(
    db,
    `SELECT e.id FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id AND s.status = 'confirmed'
      WHERE e.worker_id = ? AND e.date <= ? AND e.date > ? AND e.status = 'present' ORDER BY e.date DESC LIMIT 1`,
    workerId.W1002 as number,
    L,
    addDays(L, -7),
  );
  if (entry)
    requestCorrection(as('foreman'), {
      entryId: entry.id,
      status: 'half',
      reason: 'He left at noon, I marked the whole day by mistake',
      idemKey: 'seed-correction',
    });
  before(40);
  requestAdvance(as('foreman'), {
    workerId: workerId.W1025 as number,
    amountKes: 1_500,
    reason: 'Family emergency',
    idemKey: 'seed-adv-pending',
  });
  before(30);
  proposeDeduction(as('accountant'), {
    workerId: workerId.W1015 as number,
    kind: 'damage',
    amountKes: 400,
    reason: 'Cracked wheelbarrow tyre',
    idemKey: 'seed-damage',
  });
  const pendingSlip = slips.find((s) => s.worker_no === 'W1004');
  if (pendingSlip) {
    before(20);
    raiseDispute(workerCtx(pendingSlip.worker_id, 'Kiptoo'), {
      date: addDays(prevEnd, -2),
      message: 'My Wednesday is missing from the list.',
      idemKey: 'seed-dispute-2',
    });
  }
  // Leave the clock where the page will find it: now.
  t = opts.now;
  return { today, lastPayDay: L };
}
