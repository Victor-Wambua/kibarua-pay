import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/print.css';
import { SESSION_KEY } from './runtime/flags.ts';
import type { Demo } from './runtime/runtime.ts';
import { buildShell } from './shell.ts';
import { signInPage } from './pages/signin.ts';
import { ApiError, onSessionEnd } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { route, start, type RenderResult } from './lib/router.ts';
import { clearLocal, current, restore } from './lib/session.ts';
import { showUpdateBanner, watchForUpdate } from './lib/swUpdate.ts';
import { S } from './strings/index.ts';
import { notice } from './lib/components.ts';
import { announce, clearToasts } from './lib/announce.ts';
import { flushOutbox } from './lib/draft.ts';
import { refresh } from './lib/router.ts';
import { failure, type Handler } from './lib/page.ts';

const boot = document.getElementById('boot');
const mount = document.getElementById('app') as HTMLElement;

const hadSession = (): boolean => {
  try {
    return sessionStorage.getItem(SESSION_KEY) !== null;
  } catch {
    return false;
  }
};

async function main(): Promise<void> {
  // The sign-in page is painted at once and is small. The database engine (SQLite as WebAssembly) and the server code are
  // fetched only when the visitor first touches the sign-in form, or at once when a session is being resumed.
  let started: Promise<Demo> | null = null;
  const ensureDemo = (): Promise<Demo> => {
    const p = (started ??= import('./runtime/runtime.ts').then((m) => m.startDemo()));
    p.catch(() => {
      if (started === p) started = null;
    });
    return p;
  };
  let real: Demo | null = null;
  const demo: Demo = {
    persistence: () => real?.persistence() ?? 'saved',
    seededOn: '',
    reset: async () => (await ensureDemo()).reset(),
  };
  let signedOutReason: 'locked' | 'signed_out' | null = null;
  let sessionLive = false;
  const shell = buildShell(demo, () => showSignIn(null));
  mount.replaceChildren(shell.root);
  if (!hadSession()) {
    boot?.remove();
    showSignIn(null, false);
  }

  function showSignIn(reason: 'locked' | 'signed_out' | null, moveFocus = true): void {
    sessionLive = false;
    clearToasts();
    clearLocal();
    shell.root.querySelector('.frame')?.classList.add('no-nav');
    shell.root.querySelector('.nav')?.replaceChildren();
    shell.root.querySelector('.who')?.replaceChildren();
    shell.outlet.replaceChildren(signInPage(() => void begin(), reason, ensureDemo));
    // The next person to sign in starts at their own first page, not at the page the last person was on.
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    document.title = `${S.signin.title} · ${S.appName}`;
    if (moveFocus) (document.getElementById('page-title') as HTMLElement | null)?.focus();
  }

  onSessionEnd((reason) => {
    // Several requests can fail together when a session ends. The first one names the reason; the rest are ignored.
    if (!sessionLive) return;
    sessionLive = false;
    signedOutReason = reason;
    showSignIn(reason);
    announce(reason === 'locked' ? S.signin.locked : S.signin.signedOut);
  });

  async function begin(): Promise<void> {
    real ??= await ensureDemo();
    const me = await restore();
    if (!me) return showSignIn(signedOutReason);
    signedOutReason = null;
    sessionLive = true;
    shell.root.querySelector('.frame')?.classList.remove('no-nav');
    shell.mountAuthed();
    await registerRoutes();
    location.hash = location.hash && location.hash !== '#/signin' ? location.hash : '#/';
    start(shell.outlet, {
      notFound: () => ({
        title: S.errors.notFound,
        node: h(
          'div',
          { class: 'stack' },
          h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.notFound),
          h('a', { href: '#/' }, 'Go to the start'),
        ),
      }),
      after: (path) => {
        shell.setActive(path);
        const heading = document.getElementById('page-title');
        (heading ?? shell.outlet).focus();
        window.scrollTo(0, 0);
      },
    });
    void flushOutbox();
    // A roll saved on the phone goes out when the signal is back, and the page then shows what the server says.
    const resend = () => void flushOutbox();
    window.addEventListener('online', resend);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') resend();
    });
    window.addEventListener('kibarua:outbox', () => {
      if (location.hash.startsWith('#/muster') || location.hash === '#/' || location.hash === '')
        refresh();
    });
  }

  const wrap =
    (fn: Handler) =>
    async (c: {
      query: URLSearchParams;
      params: Record<string, string>;
    }): Promise<RenderResult | null> => {
      try {
        return await fn(c.query, c.params);
      } catch (e) {
        // The session ended while loading: the sign-in page is already showing, so leave it alone.
        if (e instanceof ApiError && e.status === 401) return null;
        return failure(e);
      }
    };

  let registered = false;
  const denied = (): RenderResult => ({
    title: S.errors.forbidden,
    node: h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.forbidden),
      notice('info', null, 'Sign in with another role to see this page.'),
      h('a', { href: '#/' }, 'Go to the start'),
    ),
  });
  async function registerRoutes(): Promise<void> {
    if (registered) return;
    registered = true;
    const pages = await import('./pages/index.ts');
    const roleIs =
      (...roles: string[]) =>
      (fn: Handler): ReturnType<typeof wrap> =>
        wrap(async (q, p) =>
          roles.includes(current()?.user.role ?? '') ? await fn(q, p) : denied(),
        );
    const staff = roleIs('owner', 'manager', 'accountant', 'auditor');
    const foreman = roleIs('foreman');
    const worker = roleIs('worker');
    const anyStaff = roleIs('owner', 'foreman', 'manager', 'accountant', 'auditor');
    const everyone = (fn: Handler) => wrap(fn);
    route(
      '/',
      everyone((q, p) => pages.home(q, p)),
    );
    route(
      '/muster',
      anyStaff((q, p) => pages.muster(q, p)),
    );
    route(
      '/days',
      foreman((q, p) => pages.days(q, p)),
    );
    route(
      '/advances',
      foreman((q, p) => pages.advances(q, p)),
    );
    route(
      '/more',
      anyStaff((q, p) => pages.more(q, p)),
    );
    route(
      '/inbox',
      roleIs('manager')((q, p) => pages.inbox(q, p)),
    );
    route(
      '/dashboard',
      staff((q, p) => pages.dashboard(q, p)),
    );
    route(
      '/review',
      roleIs('manager', 'auditor')((q, p) => pages.review(q, p)),
    );
    route(
      '/audit',
      roleIs('owner', 'manager', 'auditor')((q, p) => pages.audit(q, p)),
    );
    route(
      '/setup',
      staff((q, p) => pages.setup(q, p)),
    );
    route(
      '/runs',
      staff((q, p) => pages.runs(q, p)),
    );
    route(
      '/run/:id',
      staff((q, p) => pages.run(q, p)),
    );
    route(
      '/deductions',
      staff((q, p) => pages.deductions(q, p)),
    );
    route(
      '/payslip/:id',
      roleIs('worker', 'owner', 'manager', 'accountant', 'auditor')((q, p) => pages.payslip(q, p)),
    );
    route(
      '/me',
      worker((q, p) => pages.me(q, p)),
    );
  }

  if (hadSession()) {
    // A session from before a reload: the engine is needed at once to restore it.
    real = await ensureDemo();
    if (await restore()) {
      boot?.remove();
      await begin();
    } else if (boot?.isConnected) {
      boot.remove();
      showSignIn(null, false);
    }
  }

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const register = () =>
      navigator.serviceWorker
        .register(`${import.meta.env.BASE_URL}sw.js`)
        .then((registration) =>
          watchForUpdate(navigator.serviceWorker, registration, () => showUpdateBanner(document)),
        )
        .catch(() => undefined);
    if (document.readyState === 'complete') void register();
    else window.addEventListener('load', () => void register());
  }
}

main().catch((err: unknown) => {
  console.error(err);
  const message = `The demo could not start in this browser (${err instanceof Error ? err.message : 'unknown error'}). It needs a recent browser with WebAssembly. Try a private window if storage is blocked.`;
  mount.replaceChildren(
    h('div', { class: 'boot', role: 'alert' }, h('h1', null, S.appName), h('p', null, message)),
  );
  boot?.remove();
});
