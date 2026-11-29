import '../styles/manage.css';
import type { SetupView } from '../../../server/domain/reports.ts';
import { toast } from '../lib/announce.ts';
import { api, ApiError } from '../lib/api.ts';
import {
  askDialog,
  buildForm,
  button,
  dataTable,
  empty,
  kv,
  money,
  notice,
  pageHead,
  status,
  tabBar,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDate, kesOf } from '../lib/format.ts';
import { editStatutory } from '../lib/manage-statutory.ts';
import { pageOf } from '../lib/page.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { allowed, current, role } from '../lib/session.ts';
import { S } from '../strings/index.ts';

const M = S.manage.setup;
type Worker = SetupView['workers'][number];

const num = (v: string | undefined): number => Number((v ?? '').replace(',', '.'));
const positive = (what: string) => (v: string) =>
  Number.isFinite(num(v)) && num(v) > 0 ? null : what;

function sitesAndRoles(v: SetupView, canEdit: boolean): HTMLElement {
  const today = current()?.today ?? '';
  const siteForm = buildForm({
    name: M.sites.add,
    fields: [
      { name: 'name', label: M.sites.addName, required: true, maxlength: 60 },
      {
        name: 'kind',
        label: M.sites.addKind,
        kind: 'select',
        required: true,
        options: Object.entries(M.sites.kinds).map(([value, label]) => ({ value, label })),
      },
    ],
    submitLabel: M.sites.addSubmit,
    onSubmit: async (f, key) => {
      await api.post('/api/setup/sites', { name: f.name, kind: f.kind }, key);
      toast(M.sites.added);
      refresh();
    },
  });
  const roleForm = buildForm({
    name: M.roles.add,
    fields: [
      { name: 'name', label: M.roles.addName, required: true, maxlength: 40 },
      {
        name: 'rateKes',
        label: M.roles.addRate,
        kind: 'kes',
        required: true,
        min: 1,
        max: 100_000,
      },
    ],
    submitLabel: M.roles.addSubmit,
    onSubmit: async (f, key) => {
      await api.post('/api/setup/roles', { name: f.name, rateKes: kesOf(f.rateKes) }, key);
      toast(M.roles.added);
      refresh();
    },
  });
  const newRate = (r: SetupView['roles'][number]) =>
    askDialog({
      title: M.roles.newRateTitle(r.name),
      body: [h('p', { class: 'hint' }, M.roles.newRateHint)],
      fields: [
        {
          name: 'rateKes',
          label: M.roles.newRateAmount,
          kind: 'kes',
          required: true,
          min: 1,
          max: 100_000,
        },
        {
          name: 'from',
          label: M.roles.newRateFrom,
          kind: 'date',
          required: true,
          value: today,
          min: undefined,
        },
      ],
      submitLabel: M.roles.newRateSubmit,
      onSubmit: async (f, key) => {
        await api.post(
          `/api/setup/roles/${r.id}/rate`,
          { rateKes: kesOf(f.rateKes), effectiveFrom: f.from },
          key,
        );
        toast(M.roles.newRateDone);
        refresh();
      },
    });
  return h(
    'div',
    { class: 'stack-l' },
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'su-sites' },
      h('h2', { id: 'su-sites' }, M.sites.title),
      h('p', { class: 'muted' }, M.sites.employer(v.employer)),
      dataTable<SetupView['sites'][number]>({
        caption: M.sites.title,
        hideCaption: true,
        compact: true,
        columns: [
          { label: M.sites.colName, rowHeader: true, cell: (s) => s.name },
          { label: M.sites.colKind, cell: (s) => M.sites.kinds[s.kind] ?? s.kind },
          { label: M.sites.colWorkers, num: true, cell: (s) => String(s.workers) },
        ],
        rows: v.sites,
      }),
      canEdit ? h('div', { class: 'panel stack' }, h('h3', null, M.sites.add), siteForm.el) : null,
    ),
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'su-roles' },
      h('h2', { id: 'su-roles' }, M.roles.title),
      h('p', { class: 'muted' }, M.roles.lead),
      dataTable<SetupView['roles'][number]>({
        caption: M.roles.title,
        hideCaption: true,
        cardsBelowRem: 34,
        columns: [
          { label: M.roles.colRole, rowHeader: true, cell: (r) => r.name },
          {
            label: M.roles.colRate,
            num: true,
            cell: (r) => (r.rateKes === null ? M.roles.noRate : money(r.rateKes)),
          },
          {
            label: M.roles.colHistory,
            cell: (r) =>
              h(
                'details',
                null,
                h('summary', null, `${M.roles.colHistory} (${r.history.length})`),
                h(
                  'ul',
                  { class: 'plain' },
                  ...r.history.map((x) => h('li', null, M.roles.from(x.effectiveFrom, x.rateKes))),
                ),
              ),
          },
          ...(canEdit
            ? [
                {
                  label: M.roles.newRate,
                  cell: (r: SetupView['roles'][number]) =>
                    button(M.roles.newRate, {
                      small: true,
                      ariaLabel: `${M.roles.newRate}: ${r.name}`,
                      onclick: () => newRate(r),
                    }),
                },
              ]
            : []),
        ],
        rows: v.roles,
      }),
      canEdit ? h('div', { class: 'panel stack' }, h('h3', null, M.roles.add), roleForm.el) : null,
    ),
  );
}

function workersTab(v: SetupView, canEdit: boolean): HTMLElement {
  const canPhone = allowed('worker.phone');
  let search = '';
  const holder = h('div');
  const fix = (w: Worker) => {
    const who = `${w.workerNo} ${w.firstName}`;
    askDialog({
      title: M.workers.fixTitle(who),
      body: [h('p', null, M.workers.fixLead)],
      fields: [
        {
          name: 'phone',
          label: M.workers.phone,
          hint: M.workers.phoneHint,
          kind: 'tel',
          required: true,
          autocomplete: 'off',
          maxlength: 20,
        },
      ],
      submitLabel: M.workers.fixSubmit,
      onSubmit: async (f, key) => {
        await api.post(`/api/workers/${w.id}/phone`, { phone: f.phone }, key);
        toast(M.workers.fixDone);
        refresh();
      },
    });
  };
  const draw = () => {
    const q = search.trim().toLowerCase();
    const rows = v.workers.filter(
      (w) => !q || `${w.workerNo} ${w.firstName}`.toLowerCase().includes(q),
    );
    holder.replaceChildren(
      dataTable<Worker>({
        caption: M.workers.title,
        hideCaption: true,
        wide: true,
        empty: empty(M.workers.none),
        columns: [
          {
            label: M.workers.colNo,
            rowHeader: true,
            cell: (w) => h('span', { class: 'mono' }, w.workerNo),
          },
          { label: M.workers.colName, cell: (w) => w.firstName },
          { label: M.workers.colRole, cell: (w) => w.roleName },
          { label: M.workers.colSite, cell: (w) => w.siteName },
          {
            label: M.workers.colPhone,
            cell: (w) => h('span', { class: 'mono nowrap' }, w.phoneMasked),
          },
          {
            label: M.workers.colStatus,
            cell: (w) =>
              status(w.active ? 'ok' : 'warn', w.active ? M.workers.active : M.workers.retired),
          },
          ...(canPhone
            ? [
                {
                  label: M.workers.fixPhone,
                  cell: (w: Worker) =>
                    button(M.workers.fixPhone, {
                      small: true,
                      ariaLabel: `${M.workers.fixPhone}: ${w.workerNo} ${w.firstName}`,
                      onclick: () => fix(w),
                    }),
                },
              ]
            : []),
        ],
        rows,
      }),
    );
  };
  draw();
  const addForm = buildForm({
    name: M.workers.add,
    fields: [
      { name: 'firstName', label: M.workers.addName, required: true, maxlength: 40 },
      {
        name: 'roleId',
        label: M.workers.addRole,
        kind: 'select',
        required: true,
        options: [
          { value: '', label: M.workers.addChoose },
          ...v.roles.map((r) => ({ value: String(r.id), label: r.name })),
        ],
        validate: (x) => (x === '' ? S.errors.required : null),
      },
      {
        name: 'siteId',
        label: M.workers.addSite,
        kind: 'select',
        required: true,
        options: [
          { value: '', label: M.workers.addChoose },
          ...v.sites.map((s) => ({ value: String(s.id), label: s.name })),
        ],
        validate: (x) => (x === '' ? S.errors.required : null),
      },
      {
        name: 'phone',
        label: M.workers.phone,
        hint: M.workers.phoneHint,
        kind: 'tel',
        required: true,
        maxlength: 20,
      },
    ],
    submitLabel: M.workers.addSubmit,
    onSubmit: async (f, key) => {
      const r = await api.post<{ id: number; workerNo: string }>(
        '/api/setup/workers',
        {
          firstName: f.firstName,
          roleId: Number(f.roleId),
          siteId: Number(f.siteId),
          phone: f.phone,
        },
        key,
      );
      toast(M.workers.added(r.workerNo));
      refresh();
    },
  });
  return h(
    'div',
    { class: 'stack' },
    h('h2', null, M.workers.title),
    h('p', { class: 'muted' }, M.workers.lead),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'w-find' }, M.workers.find),
      h('p', { class: 'hint' }, M.workers.findHint),
      h('input', {
        id: 'w-find',
        type: 'search',
        autocomplete: 'off',
        oninput: (e: Event) => {
          search = (e.target as HTMLInputElement).value;
          draw();
        },
      }),
    ),
    holder,
    canEdit ? h('div', { class: 'panel stack' }, h('h3', null, M.workers.add), addForm.el) : null,
  );
}

function rulesTab(v: SetupView, canEdit: boolean): HTMLElement {
  const s = v.settings;
  const today = current()?.today ?? '';
  const R = M.rules;
  const rulesView = kv([
    [R.standard, R.hours(s.rules.standardMinutes)],
    [R.overtime, R.times(s.rules.overtimeBp)],
    [R.longest, R.hours(s.rules.maxMinutes)],
    [R.payDay, R.days[s.payDow] ?? ''],
    [R.advanceLimit, money(s.advanceLimitKes)],
    [R.recoveryCap, R.percent(s.recoveryCapBp)],
  ]);
  const form = canEdit
    ? buildForm({
        name: R.title,
        fields: [
          {
            name: 'standard',
            label: R.standard,
            hint: R.standardHint,
            inputmode: 'decimal',
            required: true,
            value: s.rules.standardMinutes / 60,
            validate: positive(S.errors.wholeNumber),
          },
          {
            name: 'overtime',
            label: R.overtime,
            hint: R.overtimeHint,
            inputmode: 'decimal',
            required: true,
            value: s.rules.overtimeBp / 10_000,
            validate: positive(S.errors.wholeNumber),
          },
          {
            name: 'longest',
            label: R.longest,
            hint: R.longestHint,
            inputmode: 'decimal',
            required: true,
            value: s.rules.maxMinutes / 60,
            validate: positive(S.errors.wholeNumber),
          },
          {
            name: 'payDow',
            label: R.payDay,
            kind: 'select',
            required: true,
            value: s.payDow,
            options: R.days.map((d, i) => ({ value: String(i), label: d })),
          },
          {
            name: 'advance',
            label: R.advanceLimit,
            kind: 'kes',
            required: true,
            min: 0,
            max: 100_000,
            value: s.advanceLimitKes,
          },
          {
            name: 'cap',
            label: R.recoveryCap,
            hint: R.recoveryHint,
            inputmode: 'decimal',
            required: true,
            value: s.recoveryCapBp / 100,
            validate: (x) =>
              Number.isFinite(num(x)) && num(x) >= 0 && num(x) <= 100
                ? null
                : S.errors.atMostN(100),
          },
        ],
        submitLabel: R.save,
        onSubmit: async (f) => {
          try {
            await api.put('/api/setup/settings', {
              standardMinutes: Math.round(num(f.standard) * 60),
              overtimeBp: Math.round(num(f.overtime) * 10_000),
              maxMinutes: Math.round(num(f.longest) * 60),
              payDow: Number(f.payDow),
              advanceLimitKes: kesOf(f.advance),
              recoveryCapBp: Math.round(num(f.cap) * 100),
            });
          } catch (e) {
            throw e instanceof ApiError ? e : new Error(String(e));
          }
          toast(R.saved);
          refresh();
        },
      })
    : null;

  const set = v.statutory.find((x) => x.effectiveFrom <= today) ?? v.statutory[0];
  const T = M.statutory;
  return h(
    'div',
    { class: 'stack-l' },
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'su-rules' },
      h('h2', { id: 'su-rules' }, R.title),
      h('p', { class: 'muted' }, R.lead),
      rulesView,
      form ? h('div', { class: 'panel stack' }, form.el) : h('p', { class: 'muted' }, M.readOnly),
    ),
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'su-stat' },
      h('h2', { id: 'su-stat' }, T.title),
      notice('warn', T.warn, T.warnBody),
      set
        ? h(
            'p',
            { class: 'muted' },
            `${T.from(formatDate(set.effectiveFrom))} ${T.versions(v.statutory.length)}`,
          )
        : null,
      set && set.lines.length
        ? dataTable<(typeof set.lines)[number]>({
            caption: T.title,
            hideCaption: true,
            cardsBelowRem: 34,
            columns: [
              { label: T.colName, rowHeader: true, cell: (l) => l.name },
              { label: T.colKind, cell: (l) => (l.kind === 'percent' ? T.percentOf : T.flat) },
              {
                label: T.colValue,
                num: true,
                cell: (l) => (l.kind === 'percent' ? R.percent(l.value) : money(l.value)),
              },
              { label: T.colMin, num: true, cell: (l) => money(l.minGrossKes) },
            ],
            rows: set.lines,
          })
        : empty(T.none),
      canEdit ? button(T.edit, { onclick: () => editStatutory(set, today) }) : null,
    ),
  );
}

function loginsTab(v: SetupView): HTMLElement {
  const L = M.logins;
  const form = buildForm({
    name: L.add,
    fields: [
      {
        name: 'username',
        label: L.addUser,
        hint: L.addUserHint,
        required: true,
        maxlength: 40,
        autocomplete: 'off',
      },
      { name: 'name', label: L.addName, required: true, maxlength: 80 },
      {
        name: 'role',
        label: L.addRole,
        kind: 'select',
        required: true,
        options: Object.entries(S.roles)
          .filter(([k]) => k !== 'worker')
          .map(([value, label]) => ({ value, label })),
      },
      {
        name: 'siteId',
        label: L.addSite,
        hint: L.addSiteHint,
        kind: 'select',
        options: [
          { value: '', label: S.common.none },
          ...v.sites.map((s) => ({ value: String(s.id), label: s.name })),
        ],
      },
      {
        name: 'pin',
        label: L.addPin,
        hint: L.addPinHint,
        kind: 'password',
        required: true,
        inputmode: 'numeric',
        autocomplete: 'new-password',
        maxlength: 12,
      },
    ],
    submitLabel: L.addSubmit,
    onSubmit: async (f, key) => {
      const foreman = f.role === 'foreman';
      if (foreman && !f.siteId) throw new ApiError(422, 'siteId', L.siteNeeded, 'siteId');
      if (!foreman && f.siteId) throw new ApiError(422, 'siteId', L.siteNotForRole, 'siteId');
      await api.post(
        '/api/setup/users',
        {
          username: f.username,
          name: f.name,
          role: f.role,
          ...(f.siteId ? { siteId: Number(f.siteId) } : {}),
          pin: f.pin,
        },
        key,
      );
      toast(L.added);
      refresh();
    },
  });
  return h(
    'div',
    { class: 'stack' },
    h('h2', null, L.title),
    h('p', { class: 'muted' }, L.lead),
    dataTable<SetupView['users'][number]>({
      caption: L.title,
      hideCaption: true,
      cardsBelowRem: 34,
      columns: [
        {
          label: L.colUser,
          rowHeader: true,
          cell: (u) => h('span', { class: 'mono' }, u.username),
        },
        { label: L.colName, cell: (u) => u.name },
        { label: L.colRole, cell: (u) => S.roles[u.role] ?? u.role },
        { label: L.colSite, cell: (u) => v.sites.find((s) => s.id === u.siteId)?.name ?? L.none },
      ],
      rows: v.users,
    }),
    h('div', { class: 'panel stack' }, h('h3', null, L.add), form.el),
  );
}

/** What the employer has set up, with forms for the employer to change it; every other staff role sees it read-only. */
export async function setupPage(q: URLSearchParams): Promise<RenderResult> {
  const v = await api.get<SetupView>('/api/setup');
  const owner = role() === 'owner';
  const tabs: (readonly [string, string])[] = [...M.tabs, ...(owner ? [M.tabLogins] : [])];
  const asked = q.get('tab') ?? 'sites';
  const tab = tabs.some(([id]) => id === asked) ? asked : 'sites';
  const body =
    tab === 'workers'
      ? workersTab(v, owner)
      : tab === 'rules'
        ? rulesTab(v, owner)
        : tab === 'logins'
          ? loginsTab(v)
          : sitesAndRoles(v, owner);
  return pageOf(
    M.title,
    pageHead(M.title, owner ? M.leadOwner : M.leadReadOnly),
    tabBar('/setup', tabs, tab),
    body,
  );
}
