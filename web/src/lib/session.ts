import { api, ApiError, setCsrf } from './api.ts';
import type { Role } from '../../../shared/permissions.ts';
import { can, type Permission } from '../../../shared/permissions.ts';
import type { PayRules } from '../../../shared/pay.ts';

export interface Me {
  user: {
    id: number | null;
    name: string;
    role: Role;
    siteId: number | null;
    workerId: number | null;
  };
  csrf: string;
  today: string;
  demo: boolean;
  idleTimeoutMs: number;
  rules: PayRules;
  payDow: number;
  advanceLimitKes: number;
}

let me: Me | null = null;

export const current = (): Me | null => me;
export const role = (): Role | null => me?.user.role ?? null;
export const allowed = (p: Permission): boolean => !!me && can(me.user.role, p);
export const rules = (): PayRules => (me as Me).rules;

const ME_KEY = 'kibarua-demo:me';

function remember(m: Me | null): void {
  try {
    if (m) sessionStorage.setItem(ME_KEY, JSON.stringify(m));
    else sessionStorage.removeItem(ME_KEY);
  } catch {
    /* the page then cannot reopen offline */
  }
}

/**
 * Ask the server who is signed in. With no signal the server cannot answer, so a page that was already signed in opens from
 * what it last heard (kept for this tab only): the roll can then still be marked. Every call that needs the server still fails
 * and says so.
 */
export async function restore(): Promise<Me | null> {
  try {
    me = await api.get<Me>('/api/auth/me');
    setCsrf(me.csrf);
    remember(me);
  } catch (e) {
    me = null;
    if (e instanceof ApiError && e.code === 'network') {
      try {
        const raw = sessionStorage.getItem(ME_KEY);
        if (raw) {
          me = JSON.parse(raw) as Me;
          setCsrf(me.csrf);
        }
      } catch {
        me = null;
      }
    } else remember(null);
  }
  return me;
}

export async function signInStaff(username: string, pin: string): Promise<Me> {
  await api.post<{ csrf: string }>('/api/auth/login', { username, pin });
  return finish();
}

export async function signInWorker(workerNo: string, phone: string): Promise<Me> {
  await api.post<{ csrf: string }>('/api/auth/worker-login', { workerNo, phone });
  return finish();
}

async function finish(): Promise<Me> {
  const m = await restore();
  if (!m) throw new Error('Sign-in did not start a session.');
  return m;
}

export async function signOut(): Promise<void> {
  try {
    await api.post('/api/auth/logout', {});
  } finally {
    me = null;
    remember(null);
    setCsrf('');
  }
}

export const clearLocal = (): void => {
  me = null;
  remember(null);
  setCsrf('');
};
