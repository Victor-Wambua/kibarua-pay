/**
 * The muster roll's offline memory. A roll being marked is a draft kept on the phone; a roll the foreman has submitted
 * but the server has not yet acknowledged is in the outbox, with the idempotency key it will be sent under, so sending it
 * twice (a retry, a reload, two tabs) records it once. Both live in localStorage and survive a closed tab.
 */
import type { AttendanceStatus } from '../../../shared/pay.ts';
import { isUnreachable } from '../runtime/flags.ts';
import { api, ApiError } from './api.ts';

export interface Mark {
  status: AttendanceStatus;
  minutes?: number;
}

export interface Borrowed {
  id: number;
  workerNo: string;
  firstName: string;
  roleName: string;
  siteName: string;
}

export interface Draft {
  siteId: number;
  date: string;
  marks: Record<string, Mark>;
  extra: Borrowed[];
  savedAt: number;
}

export interface Queued {
  siteId: number;
  date: string;
  entries: { workerId: number; status: AttendanceStatus; minutes?: number }[];
  idemKey: string;
  queuedAt: number;
}

const draftKey = (siteId: number, date: string) => `kibarua-draft:${siteId}:${date}`;
const rosterKey = (siteId: number, date: string) => `kibarua-roster:${siteId}:${date}`;
const OUTBOX = 'kibarua-outbox';
const FAILED = 'kibarua-outbox-failed';

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
function remove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* nothing stored */
  }
}

export const loadDraft = (siteId: number, date: string): Draft | null =>
  read<Draft>(draftKey(siteId, date));
export const saveDraft = (d: Draft): boolean => write(draftKey(d.siteId, d.date), d);
export const clearDraft = (siteId: number, date: string): void => remove(draftKey(siteId, date));

/** The last roster this phone saw for a site and day, so a roll can still be marked with no signal. */
export const cacheRoster = (siteId: number, date: string, roster: unknown): void =>
  void write(rosterKey(siteId, date), roster);
export const cachedRoster = <T>(siteId: number, date: string): T | null =>
  read<T>(rosterKey(siteId, date));

export const outbox = (): Queued[] => read<Queued[]>(OUTBOX) ?? [];
export const queuedFor = (siteId: number, date: string): Queued | undefined =>
  outbox().find((q) => q.siteId === siteId && q.date === date);

/** Put a roll in the outbox before the first attempt to send it. Returns false if the browser refused to store it. */
export function enqueue(q: Queued): boolean {
  const rest = outbox().filter((x) => !(x.siteId === q.siteId && x.date === q.date));
  return write(OUTBOX, [...rest, q]);
}
const dequeue = (idemKey: string): void =>
  void write(
    OUTBOX,
    outbox().filter((q) => q.idemKey !== idemKey),
  );

export interface SendFailure {
  siteId: number;
  date: string;
  message: string;
}
export const failedSends = (): SendFailure[] => read<SendFailure[]>(FAILED) ?? [];
export const clearFailed = (siteId: number, date: string): void =>
  void write(
    FAILED,
    failedSends().filter((f) => !(f.siteId === siteId && f.date === date)),
  );

/**
 * Send every queued roll that can go. A rolled-up answer from the server (a roll already exists, a worker is on another
 * site) removes it from the outbox and records why, so it is never retried blindly; a dropped connection leaves it in place.
 */
export async function flushOutbox(): Promise<{ sent: number; left: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  if (isUnreachable()) return { sent, left: outbox().length, failed };
  for (const q of outbox()) {
    try {
      await api.post(
        '/api/muster',
        { siteId: q.siteId, date: q.date, entries: q.entries },
        q.idemKey,
      );
      dequeue(q.idemKey);
      clearDraft(q.siteId, q.date);
      sent += 1;
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 401 &&
        e.status !== 429
      ) {
        dequeue(q.idemKey);
        write(FAILED, [
          ...failedSends().filter((f) => !(f.siteId === q.siteId && f.date === q.date)),
          { siteId: q.siteId, date: q.date, message: e.message },
        ]);
        failed += 1;
      } else break;
    }
  }
  if (sent + failed > 0)
    window.dispatchEvent(new CustomEvent('kibarua:outbox', { detail: { sent, failed } }));
  return { sent, left: outbox().length, failed };
}
