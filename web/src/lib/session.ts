import { api, setCsrf } from './api.ts';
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

export async function restore(): Promise<Me | null> {
  try {
    me = await api.get<Me>('/api/auth/me');
    setCsrf(me.csrf);
  } catch {
    me = null;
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
    setCsrf('');
  }
}

export const clearLocal = (): void => {
  me = null;
  setCsrf('');
};
