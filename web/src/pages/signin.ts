import { DEMO_PIN, DEMO_STAFF, DEMO_WORKERS } from '../demoAccounts.ts';
import { ApiError } from '../lib/api.ts';
import { announce } from '../lib/announce.ts';
import { button, notice } from '../lib/components.ts';
import { h, nextId } from '../lib/dom.ts';
import { signInStaff, signInWorker } from '../lib/session.ts';
import { S } from '../strings/index.ts';

type Kind = 'staff' | 'worker';

/** The sign-in page is painted at once; the demo's database starts behind it, on the first touch of the form, and signing in waits for that. */
export function signInPage(
  onDone: () => void,
  reason: 'locked' | 'signed_out' | null,
  ready: () => Promise<unknown>,
): HTMLElement {
  let kind: Kind = 'staff';
  const status = h('p', { class: 'sr-only', role: 'status', id: 'boot-status' }, '');
  let loading = false;
  const load = (): Promise<unknown> => {
    status.textContent = S.demo.preparing;
    return ready().then(
      () => {
        status.textContent = S.demo.ready;
      },
      (e: unknown) => {
        status.textContent = S.demo.engineFailed;
        throw e;
      },
    );
  };
  const startLoading = () => {
    if (loading) return;
    loading = true;
    load().catch(() => {
      loading = false;
    });
  };

  const field = (id: string, label: string, opts: Record<string, unknown>, hint?: string) => {
    const input = h('input', {
      id,
      name: id,
      'aria-describedby': `${id}-err${hint ? ` ${id}-hint` : ''}`,
      ...opts,
    });
    const err = h('p', { id: `${id}-err`, class: 'field-error', hidden: true });
    const node = h(
      'div',
      { class: 'field' },
      h('label', { for: id }, label),
      hint ? h('p', { class: 'hint', id: `${id}-hint` }, hint) : null,
      input,
      err,
    );
    return { input, err, node };
  };
  const ids = nextId('s');
  const user = field(`${ids}-user`, S.signin.username, {
    type: 'text',
    autocomplete: 'username',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'next',
  });
  const pin = field(
    `${ids}-pin`,
    S.signin.pin,
    {
      type: 'password',
      inputmode: 'numeric',
      autocomplete: 'current-password',
      enterkeyhint: 'go',
    },
    S.signin.pinHint,
  );
  const wno = field(
    `${ids}-wno`,
    S.signin.workerNo,
    {
      type: 'text',
      autocomplete: 'off',
      autocapitalize: 'characters',
      spellcheck: 'false',
      enterkeyhint: 'next',
    },
    S.signin.workerNoHint,
  );
  const phone = field(
    `${ids}-phone`,
    S.signin.phone,
    { type: 'tel', inputmode: 'tel', autocomplete: 'tel', enterkeyhint: 'go' },
    S.signin.phoneHint,
  );
  const summary = h('div', { 'aria-live': 'assertive' });
  const submit = button(S.signin.submit, { kind: 'primary', type: 'submit', block: true });

  const setErr = (f: { input: HTMLElement; err: HTMLElement }, msg: string | null) => {
    f.err.textContent = msg ?? '';
    f.err.hidden = msg === null;
    if (msg) f.input.setAttribute('aria-invalid', 'true');
    else f.input.removeAttribute('aria-invalid');
  };

  const staffFields = h('div', { class: 'stack' }, user.node, pin.node);
  const workerFields = h('div', { class: 'stack', hidden: true }, wno.node, phone.node);
  const tabs = h(
    'div',
    { class: 'tabs', role: 'group', 'aria-label': 'Who is signing in' },
    ...(['staff', 'worker'] as const).map((k) =>
      h(
        'button',
        {
          type: 'button',
          class: 'tab',
          'aria-pressed': String(k === kind),
          onclick: () => choose(k),
        },
        k === 'staff' ? S.signin.tabStaff : S.signin.tabWorker,
      ),
    ),
  );
  function choose(k: Kind): void {
    kind = k;
    staffFields.hidden = k !== 'staff';
    workerFields.hidden = k !== 'worker';
    for (const [i, b] of [...tabs.querySelectorAll('button')].entries())
      b.setAttribute('aria-pressed', String((i === 0) === (k === 'staff')));
    summary.replaceChildren();
  }

  const form = h(
    'form',
    { class: 'form', novalidate: true, 'aria-label': S.signin.title },
    tabs,
    summary,
    staffFields,
    workerFields,
    submit,
  );
  form.addEventListener('focusin', startLoading);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    summary.replaceChildren();
    const fields = kind === 'staff' ? [user, pin] : [wno, phone];
    const missing = fields.filter((f) => (f.input as HTMLInputElement).value.trim() === '');
    for (const f of fields) setErr(f, missing.includes(f) ? S.errors.required : null);
    if (missing.length) {
      announce(S.errors.fixCount(missing.length));
      (missing[0]?.input as HTMLElement).focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = S.signin.working;
    try {
      try {
        await load();
      } catch {
        throw new ApiError(0, 'engine', S.demo.engineFailed);
      }
      if (kind === 'staff')
        await signInStaff(
          (user.input as HTMLInputElement).value.trim().toLowerCase(),
          (pin.input as HTMLInputElement).value,
        );
      else
        await signInWorker(
          (wno.input as HTMLInputElement).value.trim(),
          (phone.input as HTMLInputElement).value,
        );
      onDone();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : S.signin.wrong;
      const n = notice('bad', null, msg);
      n.setAttribute('tabindex', '-1');
      summary.replaceChildren(n);
      n.focus();
      submit.disabled = false;
      submit.textContent = S.signin.submit;
    }
  });

  const use = (label: string, fill: () => void) =>
    button(S.signin.use, {
      small: true,
      ariaLabel: `${S.signin.use} ${label}`,
      onclick: () => {
        fill();
        startLoading();
        submit.focus();
      },
    });

  return h(
    'div',
    { class: 'signin stack-l' },
    h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.signin.title),
      reason
        ? notice('info', null, reason === 'locked' ? S.signin.locked : S.signin.signedOut)
        : null,
      h('p', null, S.signin.lead),
      status,
    ),
    form,
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'accounts-title' },
      h('h2', { id: 'accounts-title' }, S.signin.accounts),
      h('p', null, S.signin.pinIs(DEMO_PIN)),
      h(
        'ul',
        { class: 'accounts' },
        ...DEMO_STAFF.map((u) =>
          h(
            'li',
            null,
            h(
              'div',
              null,
              h('strong', null, `${S.roles[u.role]}: ${u.name}`),
              h('br'),
              h('span', { class: 'muted' }, S.signin.roleNotes[u.username] ?? ''),
            ),
            use(`${S.roles[u.role]} ${u.name}`, () => {
              choose('staff');
              (user.input as HTMLInputElement).value = u.username;
              (pin.input as HTMLInputElement).value = DEMO_PIN;
            }),
          ),
        ),
      ),
    ),
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'workers-title' },
      h('h2', { id: 'workers-title' }, S.signin.workers),
      h('p', null, S.signin.workersLead),
      h(
        'ul',
        { class: 'accounts' },
        ...DEMO_WORKERS.map((w) =>
          h(
            'li',
            null,
            h(
              'div',
              null,
              h('strong', null, `${w.no} ${w.name}`),
              h('br'),
              h('span', { class: 'muted' }, w.note),
            ),
            use(`worker ${w.no} ${w.name}`, () => {
              choose('worker');
              (wno.input as HTMLInputElement).value = w.no;
              (phone.input as HTMLInputElement).value = w.phone;
            }),
          ),
        ),
      ),
    ),
  );
}
