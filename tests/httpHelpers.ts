import { createApp } from '../server/app.ts';
import { DEFAULT_CONFIG, type Config } from '../server/config.ts';
import { hashSecret } from '../server/lib/crypto.ts';
import { openWorld, USERS, PHONE_KEY, type UserKey, type World } from './helpers.ts';

export const TEST_CONFIG: Config = {
  ...DEFAULT_CONFIG,
  phoneHashKey: PHONE_KEY,
  pbkdf2Iterations: 1000,
};
export const PIN = '246810';

/** A browser stand-in: keeps the session cookie and the CSRF token, and sends requests straight to the app. */
export class Client {
  cookie = '';
  csrf = '';
  private n = 0;
  constructor(private readonly app: ReturnType<typeof createApp>) {}

  async call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: JSON bodies are asserted field by field
  ): Promise<{ status: number; body: any; headers: Headers }> {
    const h: Record<string, string> = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    if (body !== undefined) h['content-type'] = 'application/json';
    if (method !== 'GET' && !('idempotency-key' in h) && !('Idempotency-Key' in h)) {
      this.n += 1;
      h['Idempotency-Key'] = `auto-key-${this.n}-${Math.random().toString(16).slice(2)}`;
    }
    const res = await this.app.request(`http://kibarua.test${path}`, {
      method,
      headers: { host: 'kibarua.test', ...h },
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const pair = line.split(';')[0] as string;
      this.cookie = /Max-Age=0|expires=Thu, 01 Jan 1970/i.test(line) ? '' : pair;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same reason
    let parsed: any = null;
    try {
      parsed = await res.json();
    } catch {
      /* no body */
    }
    return { status: res.status, body: parsed, headers: res.headers };
  }
  get = (path: string) => this.call('GET', path);
  post = (path: string, body: unknown, headers?: Record<string, string>) =>
    this.call('POST', path, body, headers);

  async signIn(username: string, pin: string) {
    const r = await this.post('/api/auth/login', { username, pin });
    if (r.status === 200) this.csrf = r.body.data.csrf;
    return r;
  }
}

export interface Rig {
  w: World;
  app: ReturnType<typeof createApp>;
  config: Config;
  client: (username?: UserKey | string, pin?: string) => Promise<Client>;
  workerClient: (workerId: number) => Promise<Client>;
}

/** The test world with logins for every staff user, behind the real HTTP app. */
export async function rig(over: Partial<Config> = {}): Promise<Rig> {
  const config: Config = { ...TEST_CONFIG, ...over };
  const w = await openWorld();
  const hash = await hashSecret(PIN, config.pbkdf2Iterations);
  w.db.prepare('UPDATE users SET pin_hash = ?').run(hash);
  const app = createApp({ db: w.db, config, now: w.clock.now });
  const nameOf = (k: UserKey) => USERS[k].name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return {
    w,
    app,
    config,
    client: async (user, pin = PIN) => {
      const c = new Client(app);
      if (user) {
        const username = user in USERS ? nameOf(user as UserKey) : user;
        const r = await c.signIn(username, pin);
        if (r.status !== 200)
          throw new Error(`sign-in failed for ${user}: ${JSON.stringify(r.body)}`);
      }
      return c;
    },
    workerClient: async (workerId) => {
      const c = new Client(app);
      const row = w.db.prepare('SELECT worker_no FROM workers WHERE id = ?').get(workerId) as {
        worker_no: string;
      };
      const phone = `0700000${100 + workerId}`;
      const r = await c.post('/api/auth/worker-login', { workerNo: row.worker_no, phone });
      if (r.status !== 200) throw new Error(`worker sign-in failed: ${JSON.stringify(r.body)}`);
      c.csrf = r.body.data.csrf;
      return c;
    },
  };
}
