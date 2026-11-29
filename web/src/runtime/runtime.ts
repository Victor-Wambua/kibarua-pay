/**
 * Boots the demo: SQLite (WebAssembly) -> the repo's own schema, seed and Hono app -> a fetch handler for /api/*.
 * Which database file is used, where it is kept and how a request reaches the app are the only things that differ from a
 * Node deployment; the server and domain code are the same files. This module and everything it imports is loaded only
 * after a visitor starts to sign in, so the first screen stays small.
 */
import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { createApp } from '../../../server/app.ts';
import { DEFAULT_CONFIG, type Config } from '../../../server/config.ts';
import { get, run } from '../../../server/db/core.ts';
import { SCHEMA_VERSION } from '../../../server/db/schema.ts';
import { openSqlJsDb, type SqlJsDb } from '../../../server/db/sqljs.ts';
import { randomHex } from '../../../server/lib/crypto.ts';
import { DEMO_PIN_HASH } from '../../../server/seed/demoPinHash.ts';
import { seedDemo } from '../../../server/seed/seed.ts';
import { nairobiDate } from '../../../shared/time.ts';
import { CookieJar } from './cookies.ts';
import { isUnreachable, SESSION_KEY } from './flags.ts';
import { clearSnapshot, loadSnapshot, saveSnapshot } from './storage.ts';
import { installResponseCookieCapture, makeApiFetch } from './transport.ts';

export interface Demo {
  /** Whether the demo is being written to IndexedDB (false when the browser blocks storage). */
  persistence: () => 'saved' | 'memory';
  seededOn: string;
  reset: () => Promise<void>;
}

export async function startDemo(): Promise<Demo> {
  installResponseCookieCapture();
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });

  const stored = await loadSnapshot();
  const reuse = !!stored && stored.schema === SCHEMA_VERSION;
  let db: SqlJsDb;
  let seededOn = nairobiDate(Date.now());
  let phoneKey: string;
  try {
    if (!reuse || !stored) throw new Error('seed');
    db = openSqlJsDb(SQL, stored.bytes);
    seededOn = stored.seededOn;
    phoneKey =
      get<{ value: string }>(db, `SELECT value FROM settings WHERE key = 'phone_hash_key'`)
        ?.value ?? '';
    if (!phoneKey) throw new Error('seed');
  } catch {
    db = openSqlJsDb(SQL);
    phoneKey = randomHex(24);
    const now = Date.now();
    await seedDemo(db, {
      now,
      config: { ...DEFAULT_CONFIG, phoneHashKey: phoneKey },
      pinHash: DEMO_PIN_HASH,
      yieldToMain: () => new Promise((resolve) => setTimeout(resolve, 0)),
    });
    seededOn = nairobiDate(now);
    run(db, `INSERT INTO settings (key, value) VALUES ('phone_hash_key', ?)`, phoneKey);
  }

  const config: Config = {
    ...DEFAULT_CONFIG,
    phoneHashKey: phoneKey,
    idleTimeoutMs: 20 * 60_000,
    demo: true,
  };
  const app = createApp({ db, config });
  const jar = new CookieJar(Date.now, SESSION_KEY);

  let saved = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const persist = async () => {
    timer = undefined;
    if (db.isTransaction) return schedule();
    saved = await saveSnapshot({ bytes: db.export(), schema: SCHEMA_VERSION, seededOn });
  };
  const schedule = () => {
    timer ??= setTimeout(() => void persist(), 60);
  };
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      void persist();
    }
  };
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  if (!reuse) await persist();

  window.fetch = makeApiFetch({
    app,
    jar,
    realFetch: window.fetch.bind(window),
    unreachable: isUnreachable,
    // A create, an edit or a sign-in is saved before the page is told it worked.
    onWrite: async (_path, method) => {
      if (method === 'GET') return schedule();
      if (timer) clearTimeout(timer);
      await persist();
    },
  });

  return {
    persistence: () => (saved ? 'saved' : 'memory'),
    seededOn,
    reset: async () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      removeEventListener('pagehide', flush);
      await clearSnapshot();
      try {
        for (const k of Object.keys(localStorage))
          if (k.startsWith('kibarua-')) localStorage.removeItem(k);
        sessionStorage.clear();
      } catch {
        /* ignore */
      }
      window.location.hash = '';
      window.location.reload();
    },
  };
}
