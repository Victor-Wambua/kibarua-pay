import type { Role } from '../../shared/permissions.ts';
import { OFFLINE_KEY } from './runtime/flags.ts';
import type { Demo } from './runtime/runtime.ts';
import { S } from './strings/index.ts';
import { announce, mountLive } from './lib/announce.ts';
import { button, confirmDialog } from './lib/components.ts';
import { h } from './lib/dom.ts';
import { parseHash } from './lib/router.ts';
import { current, signOut } from './lib/session.ts';

interface NavItem {
  href: string;
  label: string;
  /** Shown in the phone bottom bar. The rest sit under More. */
  primary?: boolean;
  match?: (path: string) => boolean;
}

const startsWith =
  (...prefixes: string[]) =>
  (p: string) =>
    prefixes.some((x) => p.startsWith(x));

const N = {
  muster: {
    href: '/',
    label: S.nav.muster,
    primary: true,
    match: (p: string) => p === '/' || p.startsWith('/muster'),
  },
  days: { href: '/days', label: S.nav.days, primary: true, match: startsWith('/days') },
  advances: {
    href: '/advances',
    label: S.nav.advances,
    primary: true,
    match: startsWith('/advances'),
  },
  inbox: {
    href: '/',
    label: S.nav.inbox,
    primary: true,
    match: (p: string) => p === '/' || p.startsWith('/inbox'),
  },
  dashboard: {
    href: '/dashboard',
    label: S.nav.dashboard,
    primary: true,
    match: startsWith('/dashboard'),
  },
  dashboardHome: {
    href: '/',
    label: S.nav.dashboard,
    primary: true,
    match: (p: string) => p === '/' || p.startsWith('/dashboard'),
  },
  runs: { href: '/runs', label: S.nav.runs, primary: true, match: startsWith('/runs', '/run/') },
  runsHome: {
    href: '/',
    label: S.nav.runs,
    primary: true,
    match: (p: string) => p === '/' || startsWith('/runs', '/run/')(p),
  },
  deductions: {
    href: '/deductions',
    label: S.nav.deductions,
    primary: true,
    match: startsWith('/deductions'),
  },
  review: { href: '/review', label: S.nav.review, primary: true, match: startsWith('/review') },
  audit: { href: '/audit', label: S.nav.audit, match: startsWith('/audit') },
  auditPrimary: { href: '/audit', label: S.nav.audit, primary: true, match: startsWith('/audit') },
  setup: { href: '/setup', label: S.nav.setup, match: startsWith('/setup') },
  setupPrimary: { href: '/setup', label: S.nav.setup, primary: true, match: startsWith('/setup') },
  myPay: {
    href: '/',
    label: S.nav.myPay,
    primary: true,
    match: (p: string) => p === '/' || startsWith('/payslip/')(p),
  },
} satisfies Record<string, NavItem>;

const NAV: Record<Role, NavItem[]> = {
  foreman: [N.muster, N.days, N.advances],
  manager: [N.inbox, N.dashboard, N.runs, N.review, N.audit, N.setup],
  accountant: [N.runsHome, N.deductions, N.dashboard],
  owner: [N.dashboardHome, N.runs, N.setupPrimary, N.auditPrimary],
  auditor: [N.dashboardHome, N.review, N.runs, N.auditPrimary],
  worker: [N.myPay],
};

export const navFor = (r: Role): NavItem[] => NAV[r];

export interface Shell {
  root: HTMLElement;
  outlet: HTMLElement;
  setActive: (path: string) => void;
  mountAuthed: () => void;
}

export function buildShell(demo: Demo, onSignedOut: () => void): Shell {
  const root = h('div', { class: 'app' });
  const outlet = h('main', { id: 'main', tabindex: '-1' });
  const nav = h('nav', { class: 'nav no-print', 'aria-label': S.nav.label });
  const who = h('div', { class: 'who' });
  const frame = h('div', { class: 'frame' }, nav, outlet);

  const offline = h('input', {
    type: 'checkbox',
    id: 'offline-switch',
    onchange: (e: Event) => {
      try {
        if ((e.target as HTMLInputElement).checked) sessionStorage.setItem(OFFLINE_KEY, '1');
        else sessionStorage.removeItem(OFFLINE_KEY);
      } catch {
        /* the switch then does nothing */
      }
      window.dispatchEvent(new Event(offline.checked ? 'offline' : 'online'));
      announce(offline.checked ? 'Pretending there is no signal.' : 'Signal is back.');
    },
  });
  try {
    offline.checked = sessionStorage.getItem(OFFLINE_KEY) === '1';
  } catch {
    /* unchecked */
  }

  // One line on a phone: a short statement and a Details button. The full text, the guided path, Reset demo and the source link are inside.
  const details = h(
    'div',
    { id: 'demo-details', class: 'try-panel', hidden: true },
    h('p', null, S.demo.statement),
    h('p', null, h('strong', null, S.demo.tryTitle)),
    h('ol', null, ...S.demo.steps.map((step) => h('li', null, step))),
    h(
      'div',
      { class: 'check' },
      offline,
      h('label', { for: 'offline-switch' }, S.demo.offlineSwitch),
    ),
    h('p', { class: 'hint' }, S.demo.offlineSwitchHint),
    h(
      'div',
      { class: 'cluster' },
      button(S.demo.reset, {
        small: true,
        onclick: () =>
          confirmDialog(
            S.demo.resetConfirmTitle,
            [h('p', null, S.demo.resetConfirmBody)],
            S.demo.reset,
            () => demo.reset(),
            true,
          ),
      }),
      h('a', { href: 'https://github.com/Victor-Wambua/kibarua-pay' }, S.footer.source),
    ),
  );
  const toggle = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--small',
      'aria-expanded': 'false',
      'aria-controls': 'demo-details',
      onclick: () => {
        const open = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', String(open));
        details.hidden = !open;
      },
    },
    S.demo.detailsLabel,
  );
  const demoBar = h(
    'aside',
    { class: 'demo-bar no-print', 'aria-label': 'About this demo' },
    h(
      'div',
      { class: 'demo-line' },
      h('p', null, h('strong', null, 'Demo. '), S.demo.short),
      toggle,
    ),
    details,
  );

  const top = h(
    'header',
    { class: 'top' },
    h('a', { class: 'wordmark', href: '#/' }, 'Kibarua ', h('span', null, 'Pay')),
    who,
  );
  const foot = h(
    'footer',
    { class: 'foot' },
    h('p', null, S.footer.line),
    h('p', null, S.footer.privacy),
    h('p', { class: 'no-print' }, h('span', { id: 'persist-note' }, '')),
  );

  root.append(
    h(
      'a',
      {
        class: 'skip',
        href: '#main',
        onclick: (e: Event) => {
          e.preventDefault();
          outlet.focus();
        },
      },
      'Skip to content',
    ),
    demoBar,
    top,
    frame,
    foot,
  );
  mountLive(root);

  const note = foot.querySelector('#persist-note') as HTMLElement;
  setInterval(() => {
    note.textContent = demo.persistence() === 'memory' ? S.demo.notSaved : '';
  }, 4000);

  // The phone navigation bar can grow (large text wraps its items), so the page keeps clear of it by its real height.
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      requestAnimationFrame(() => {
        const fixed = getComputedStyle(nav).position === 'fixed';
        document.documentElement.style.setProperty(
          '--nav-h',
          fixed ? `${nav.offsetHeight}px` : '0px',
        );
      });
    }).observe(nav);
  }

  function mountAuthed(): void {
    const me = current();
    if (!me) return;
    who.replaceChildren(
      h(
        'span',
        null,
        h('strong', null, me.user.name),
        ' · ',
        S.roles[me.user.role] ?? me.user.role,
      ),
      button(S.top.signOut, {
        small: true,
        onclick: async () => {
          await signOut();
          announce('Signed out.');
          onSignedOut();
        },
      }),
    );
    const items = navFor(me.user.role);
    const primary = items.filter((i) => i.primary);
    const more = items.filter((i) => !i.primary);
    const li = (i: { href: string; label: string }, cls = '') =>
      h(
        'li',
        { class: cls },
        h('a', { href: `#${i.href}`, 'data-path': i.href, 'data-label': i.label }, i.label),
      );
    const list = h('ul', null);
    for (const i of primary) list.append(li(i));
    if (more.length) {
      // On a phone the extra pages live on the More page; on a wide screen they are listed here.
      list.append(li({ href: '/more', label: S.nav.more }, 'more-only'));
      list.append(h('li', { class: 'nav-group', 'aria-hidden': 'true' }, S.nav.manage));
      for (const i of more) list.append(li(i, 'desktop-only'));
    }
    nav.replaceChildren(list);
  }

  function setActive(path: string): void {
    const me = current();
    if (!me) return;
    const items: NavItem[] = [
      ...navFor(me.user.role),
      { href: '/more', label: S.nav.more, match: (p: string) => p === '/more' },
    ];
    for (const a of nav.querySelectorAll('a')) {
      const label = a.getAttribute('data-label');
      const item = items.find((i) => i.label === label && `#${i.href}` === a.getAttribute('href'));
      const active = item?.match ? item.match(path) : parseHash().path === item?.href;
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }

  return { root, outlet, setActive, mountAuthed };
}
