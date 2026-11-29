import type { RosterRow, RosterView } from '../../../server/domain/muster.ts';
import { STATUSES, minutesFor, type AttendanceStatus } from '../../../shared/pay.ts';
import { addDays, isDate } from '../../../shared/time.ts';
import { api, ApiError } from '../lib/api.ts';
import { announce, toast } from '../lib/announce.ts';
import { askDialog, button, confirmDialog, notice, openDialog } from '../lib/components.ts';
import {
  cacheRoster,
  cachedRoster,
  clearFailed,
  enqueue,
  failedSends,
  flushOutbox,
  loadDraft,
  queuedFor,
  saveDraft,
  type Borrowed,
  type Draft,
  type Mark,
} from '../lib/draft.ts';
import { h } from '../lib/dom.ts';
import { formatDate, hoursText, shortDay, weekdayName } from '../lib/format.ts';
import { pageOf } from '../lib/page.ts';
import { go, refresh, type RenderResult } from '../lib/router.ts';
import { allowed, current, rules } from '../lib/session.ts';
import { isUnreachable } from '../runtime/flags.ts';
import { S } from '../strings/index.ts';

const M = S.muster;
const weekday = (date: string) => weekdayName(new Date(`${date}T00:00:00Z`).getUTCDay());

interface Row {
  workerId: number;
  workerNo: string;
  firstName: string;
  roleName: string;
  rateKes: number | null;
  entryId: number | null;
  elsewhere: string | null;
}

const statusWord = (m: Mark | undefined): string => {
  if (!m) return M.notMarked;
  if (m.status === 'present' && m.minutes && m.minutes !== rules().standardMinutes)
    return m.minutes > rules().standardMinutes
      ? `${S.status.present}, ${hoursText(m.minutes)}`
      : `${S.status.present}, ${hoursText(m.minutes)}`;
  if (m.status === 'late' && m.minutes) return `${S.status.late}, ${hoursText(m.minutes)}`;
  return S.status[m.status] ?? m.status;
};

let connectionWatch: AbortController | null = null;

/** The roll for one site and day: the screen a foreman uses outdoors, with one hand, with or without a signal. */
export async function musterPage(q: URLSearchParams): Promise<RenderResult> {
  const me = current();
  if (!me) throw new ApiError(401, 'unauthorized', '');
  const queryDate = q.get('date');
  const date = queryDate && isDate(queryDate) ? queryDate : me.today;
  let siteId = me.user.siteId ?? Number(q.get('site') ?? 0);
  if (!siteId) {
    const sites = await api.get<{ id: number; name: string }[]>('/api/sites');
    if (sites.length === 1) siteId = (sites[0] as { id: number }).id;
    else
      return pageOf(
        M.title,
        h('h1', { id: 'page-title', tabindex: '-1' }, M.title),
        h('p', null, M.noSite),
        h(
          'ul',
          { class: 'plain' },
          ...sites.map((s) =>
            h('li', null, h('a', { href: `#/muster?site=${s.id}&date=${date}` }, s.name)),
          ),
        ),
      );
  }

  let roster: RosterView | null;
  let cached = false;
  try {
    roster = await api.get<RosterView>(`/api/muster?siteId=${siteId}&date=${date}`);
    cacheRoster(siteId, date, roster);
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== 'network') throw e;
    roster = cachedRoster<RosterView>(siteId, date);
    cached = true;
  }
  if (!roster) {
    return pageOf(
      M.title,
      h('h1', { id: 'page-title', tabindex: '-1' }, M.title),
      notice('warn', null, M.neverLoaded),
      button('Try again', { onclick: refresh }),
    );
  }

  const view = roster;
  const canRecord = allowed('muster.record');
  const editable = canRecord && view.open;
  const std = rules().standardMinutes;
  const rows: Row[] = view.workers.map((w: RosterRow) => ({
    workerId: w.workerId,
    workerNo: w.workerNo,
    firstName: w.firstName,
    roleName: w.roleName,
    rateKes: w.rateKes,
    entryId: w.entryId,
    elsewhere: w.elsewhere,
  }));
  const draft: Draft = loadDraft(siteId, date) ?? {
    siteId,
    date,
    marks: {},
    extra: [],
    savedAt: 0,
  };
  if (!loadDraft(siteId, date) && view.open)
    for (const w of view.workers)
      if (w.status)
        draft.marks[String(w.workerId)] = {
          status: w.status,
          ...(w.minutes && w.status !== 'half' ? { minutes: w.minutes } : {}),
        };
  for (const b of draft.extra)
    if (!rows.some((r) => r.workerId === b.id))
      rows.push({
        workerId: b.id,
        workerNo: b.workerNo,
        firstName: b.firstName,
        roleName: b.roleName,
        rateKes: null,
        entryId: null,
        elsewhere: null,
      });

  const markOf = (r: Row): Mark | undefined =>
    editable
      ? draft.marks[String(r.workerId)]
      : (() => {
          const w = view.workers.find((x) => x.workerId === r.workerId);
          return w?.status
            ? { status: w.status, ...(w.minutes ? { minutes: w.minutes } : {}) }
            : undefined;
        })();

  let filter: 'all' | 'open' | 'away' = 'all';
  let search = '';
  const list = h('ul', { class: 'roster', 'aria-label': 'Workers' });
  const bar = h('div', { class: 'roll-bar no-print' });
  const countsLine = h('p', { class: 'muted counts-line' });
  const stateBox = h('div', { class: 'stack-s' });

  const persist = () => {
    draft.savedAt = Date.now();
    saveDraft(draft);
  };
  const counts = () => {
    const c = { present: 0, half: 0, late: 0, absent: 0, none: 0 };
    for (const r of rows) {
      const m = markOf(r);
      if (m) c[m.status] += 1;
      else if (!r.elsewhere) c.none += 1;
    }
    return c;
  };

  function drawBar(): void {
    const c = counts();
    const marked = c.present + c.half + c.late + c.absent;
    const pending = queuedFor(siteId, date);
    bar.replaceChildren(
      h(
        'p',
        { class: 'roll-counts' },
        h('strong', null, `${marked} of ${marked + c.none}`),
        ' marked',
      ),
      pending
        ? button(M.sendNow, { kind: 'primary', onclick: () => void flushNow() })
        : button(M.submit, { kind: 'primary', onclick: () => void trySubmit() }),
    );
    countsLine.textContent = M.counts(c.present, c.half, c.late, c.absent, c.none);
    bar.hidden = !editable;
  }

  function drawList(): void {
    const q2 = search.trim().toLowerCase();
    const visible = rows.filter((r) => {
      const m = markOf(r);
      if (q2 && !`${r.workerNo} ${r.firstName}`.toLowerCase().includes(q2)) return false;
      if (filter === 'open') return !m && !r.elsewhere;
      if (filter === 'away') return !!m && m.status !== 'present';
      return true;
    });
    list.replaceChildren(
      ...visible.map((r) => {
        const m = markOf(r);
        const word = r.elsewhere ? M.elsewhere(r.elsewhere) : statusWord(m);
        const chip = h(
          'span',
          { class: `chip chip--${m?.status ?? 'none'}${r.elsewhere ? ' chip--none' : ''}` },
          word,
        );
        const who = h(
          'span',
          { class: 'row-who' },
          h('span', { class: 'mono row-no' }, r.workerNo),
          ' ',
          h('strong', null, r.firstName),
          h('small', { class: 'muted' }, r.roleName),
        );
        if (editable && !r.elsewhere)
          return h(
            'li',
            null,
            h(
              'button',
              {
                type: 'button',
                class: 'row',
                'data-worker': String(r.workerId),
                onclick: () => markSheet(r),
              },
              who,
              chip,
              h('span', { class: 'sr-only' }, M.rowHint),
            ),
          );
        const canCorrect =
          canRecord && !view.open && view.roll?.status === 'confirmed' && r.entryId !== null && m;
        return h(
          'li',
          { class: 'row row--static' },
          who,
          chip,
          canCorrect
            ? button(M.correct, { small: true, onclick: () => correction(r, m as Mark) })
            : null,
        );
      }),
    );
    if (visible.length === 0)
      list.replaceChildren(
        h(
          'li',
          { class: 'muted row--static' },
          filter === 'open' ? 'Everyone is marked.' : 'No one matches.',
        ),
      );
  }

  function drawState(): void {
    const parts: HTMLElement[] = [];
    const queued = queuedFor(siteId, date);
    const failed = failedSends().find((f) => f.siteId === siteId && f.date === date);
    if (isUnreachable() || cached)
      parts.push(notice('warn', null, cached ? M.cachedNotice : M.offlineNotice));
    if (failed) parts.push(notice('bad', null, M.state.failed(failed.message)));
    const roll = view.roll;
    if (queued) parts.push(notice('warn', null, M.state.queued));
    else if (!view.open && roll) {
      parts.push(
        roll.status === 'confirmed'
          ? notice('ok', null, M.state.confirmed(roll.decidedBy ?? 'the manager'))
          : notice('info', null, M.state.submitted(roll.submittedBy)),
      );
    } else if (view.roll?.status === 'flagged')
      parts.push(notice('warn', null, M.state.flagged(view.roll.note)));
    else {
      const n = rows.filter((r) => markOf(r)).length;
      parts.push(h('p', { class: 'state' }, n > 0 ? M.state.draft(n) : M.state.none));
    }
    stateBox.replaceChildren(...parts);
  }

  const redraw = () => {
    drawState();
    drawList();
    drawBar();
  };
  // The no-signal switch and the browser's own online and offline events change the notice at once.
  connectionWatch?.abort();
  connectionWatch = new AbortController();
  for (const ev of ['online', 'offline'])
    window.addEventListener(ev, () => drawState(), { signal: connectionWatch.signal });

  function setMark(r: Row, m: Mark | null): void {
    if (m) draft.marks[String(r.workerId)] = m;
    else delete draft.marks[String(r.workerId)];
    persist();
    redraw();
  }

  function markSheet(r: Row): void {
    const current0 = draft.marks[String(r.workerId)];
    let status: AttendanceStatus | null = current0?.status ?? null;
    let minutes = current0?.minutes ?? std;
    const sheet = openDialog(M.sheetTitle(r.workerNo, r.firstName), (close) => {
      const hoursBox = h('div', { class: 'stack-s' });
      const buttons = h('div', { class: 'status-grid', role: 'group', 'aria-label': 'Status' });
      const draw = () => {
        buttons.replaceChildren(
          ...STATUSES.map((s) =>
            h(
              'button',
              {
                type: 'button',
                class: `btn status-btn status-btn--${s}`,
                'aria-pressed': String(status === s),
                onclick: () => {
                  status = s;
                  if (s === 'half') minutes = std / 2;
                  else if (s === 'absent') minutes = 0;
                  else if (
                    s === 'late' &&
                    (minutes === 0 || minutes === std / 2 || minutes === std)
                  )
                    minutes = std - 30;
                  else if (minutes === 0 || minutes === std / 2) minutes = std;
                  apply(s === 'half' || s === 'absent');
                },
              },
              S.status[s] as string,
            ),
          ),
        );
        const showHours = status === 'present' || status === 'late';
        hoursBox.replaceChildren(
          ...(showHours
            ? [
                h('p', { class: 'field-label' }, M.hours),
                h(
                  'div',
                  { class: 'stepper' },
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'btn',
                      'aria-label': M.less30,
                      onclick: () => step(-30),
                    },
                    '−',
                  ),
                  h('output', { 'aria-live': 'polite' }, hoursText(minutes)),
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'btn',
                      'aria-label': M.more30,
                      onclick: () => step(30),
                    },
                    '+',
                  ),
                ),
                minutes > std
                  ? h('p', { class: 'hint' }, M.overtime(hoursText(minutes - std)))
                  : h('p', { class: 'hint' }, M.hoursHint),
              ]
            : []),
        );
      };
      const step = (d: number) => {
        const next = minutes + d;
        if (minutesFor(status === 'late' ? 'late' : 'present', next, rules()) !== null)
          minutes = next;
        draw();
        commit();
      };
      const commit = () => {
        if (!status) return;
        const m: Mark =
          status === 'present' || status === 'late' ? { status, minutes } : { status };
        if (status === 'present' && minutes === std) delete m.minutes;
        draft.marks[String(r.workerId)] = m;
        persist();
        redraw();
      };
      const apply = (closeNow: boolean) => {
        commit();
        draw();
        announce(`${r.firstName}: ${statusWord(draft.marks[String(r.workerId)])}`);
        if (closeNow) close();
      };
      draw();
      return [
        h('p', { class: 'muted' }, M.rateLine(r.rateKes)),
        buttons,
        hoursBox,
        h(
          'div',
          { class: 'dialog-actions' },
          button(M.clear, {
            onclick: () => {
              setMark(r, null);
              close();
            },
          }),
          button(M.done, { kind: 'primary', onclick: close }),
        ),
      ];
    });
    sheet.classList.add('sheet');
    // The list is redrawn while the sheet is open, so focus goes back to this worker's row by number, not to a removed element.
    sheet.addEventListener('close', () =>
      setTimeout(
        () =>
          (
            document.querySelector(`button.row[data-worker="${r.workerId}"]`) as HTMLElement | null
          )?.focus(),
        0,
      ),
    );
  }

  function correction(r: Row, m: Mark): void {
    askDialog({
      title: M.correctTitle(r.firstName, shortDay(date)),
      body: [h('p', null, M.correctLead)],
      fields: [
        {
          name: 'status',
          label: M.correctStatus,
          kind: 'select',
          required: true,
          value: m.status,
          options: STATUSES.map((s) => ({ value: s, label: S.status[s] as string })),
        },
        {
          name: 'hours',
          label: M.correctHours,
          hint: M.correctHoursHint,
          inputmode: 'decimal',
          value: m.minutes ? String(m.minutes / 60) : '',
        },
        {
          name: 'reason',
          label: M.correctReason,
          hint: M.correctReasonHint,
          kind: 'textarea',
          required: true,
          maxlength: 200,
        },
      ],
      submitLabel: M.correctSubmit,
      onSubmit: async (v, key) => {
        const hoursText0 = v.hours ?? '';
        const hours = hoursText0 === '' ? undefined : Number(hoursText0.replace(',', '.'));
        const minutes =
          hours === undefined || Number.isNaN(hours) ? undefined : Math.round(hours * 60);
        await api.post(
          '/api/corrections',
          {
            entryId: r.entryId,
            status: v.status,
            ...(minutes === undefined ? {} : { minutes }),
            reason: v.reason,
          },
          key,
        );
        toast(M.correctDone);
      },
    });
  }

  async function flushNow(): Promise<void> {
    stateBox.replaceChildren(h('p', { class: 'state' }, M.state.sending));
    const r = await flushOutbox();
    if (r.left === 0) {
      toast(r.failed ? M.state.failed(failedSends()[0]?.message ?? '') : M.sentLater);
      refresh();
    } else {
      redraw();
      toast(M.queuedToast);
    }
  }

  function entriesNow() {
    return rows
      .filter((r) => !r.elsewhere)
      .flatMap((r) => {
        const m = draft.marks[String(r.workerId)];
        return m
          ? [
              {
                workerId: r.workerId,
                status: m.status,
                ...(m.minutes !== undefined && m.status !== 'half' ? { minutes: m.minutes } : {}),
              },
            ]
          : [];
      });
  }

  async function trySubmit(): Promise<void> {
    const entries = entriesNow();
    if (entries.length === 0) {
      toast(M.nothingToSubmit);
      return;
    }
    const open = rows.filter((r) => !draft.marks[String(r.workerId)] && !r.elsewhere).length;
    const run = async () => {
      clearFailed(siteId, date);
      // The key is stored with the roll before the first attempt, so a retry after a lost answer cannot record it twice.
      const key = queuedFor(siteId, date)?.idemKey ?? `kibarua-roll-${crypto.randomUUID()}`;
      if (!enqueue({ siteId, date, entries, idemKey: key, queuedAt: Date.now() })) {
        toast('This browser would not save the roll on the phone. Stay online and try again.');
        return;
      }
      if (isUnreachable()) {
        toast(M.queuedToast);
        redraw();
        return;
      }
      await flushNow();
      if (
        !queuedFor(siteId, date) &&
        !failedSends().some((f) => f.siteId === siteId && f.date === date)
      )
        toast(M.sent);
    };
    if (open > 0)
      confirmDialog(M.confirmTitle, [h('p', null, M.confirmBody(open))], M.confirmOk, run);
    else await run();
  }

  function borrowDialog(): void {
    askDialog({
      title: M.borrow,
      body: [h('p', null, M.borrowHint)],
      fields: [
        { name: 'no', label: M.borrowNo, required: true, autocomplete: 'off', maxlength: 5 },
      ],
      submitLabel: M.borrowAdd,
      onSubmit: async (v) => {
        const w = await api.get<{
          id: number;
          workerNo: string;
          firstName: string;
          siteName: string;
          roleName: string;
        }>(`/api/workers/lookup?no=${encodeURIComponent(v.no ?? '')}`);
        if (rows.some((x) => x.workerId === w.id))
          throw new ApiError(422, 'duplicate', 'That worker is already on this list.', 'no');
        const b: Borrowed = {
          id: w.id,
          workerNo: w.workerNo,
          firstName: w.firstName,
          roleName: w.roleName,
          siteName: w.siteName,
        };
        draft.extra.push(b);
        rows.push({
          workerId: b.id,
          workerNo: b.workerNo,
          firstName: b.firstName,
          roleName: b.roleName,
          rateKes: null,
          entryId: null,
          elsewhere: null,
        });
        persist();
        redraw();
        toast(M.borrowAdded(b.firstName));
      },
    });
  }

  // ---- the page ---------------------------------------------------------------------------------------------------
  const prev = addDays(date, -1);
  const next = addDays(date, 1);
  const q0 = me.user.siteId ? '' : `site=${siteId}&`;
  const dateNav = h(
    'nav',
    { class: 'date-nav no-print', 'aria-label': M.day },
    h('a', { class: 'btn', href: `#/muster?${q0}date=${prev}`, 'aria-label': M.prevDay }, '←'),
    h('input', {
      type: 'date',
      id: 'day-pick',
      value: date,
      max: me.today,
      'aria-label': M.day,
      onchange: (e: Event) => {
        const v = (e.target as HTMLInputElement).value;
        if (isDate(v)) go(`/muster?${q0}date=${v}`);
      },
    }),
    h(
      'a',
      {
        class: 'btn',
        href: `#/muster?${q0}date=${next}`,
        'aria-label': M.nextDay,
        ...(next > me.today ? { 'aria-disabled': 'true', tabindex: '-1' } : {}),
      },
      '→',
    ),
    date !== me.today
      ? h(
          'a',
          { class: 'btn btn--quiet', href: `#/muster${me.user.siteId ? '' : `?site=${siteId}`}` },
          M.today,
        )
      : null,
  );

  const tools = editable
    ? h(
        'div',
        { class: 'roll-tools no-print' },
        button(M.everyone, {
          onclick: () => {
            let n = 0;
            for (const r of rows)
              if (!r.elsewhere && !draft.marks[String(r.workerId)]) {
                draft.marks[String(r.workerId)] = { status: 'present' };
                n += 1;
              }
            persist();
            redraw();
            toast(n ? M.everyoneDone(n) : M.everyoneNone);
          },
        }),
        h(
          'details',
          { class: 'find' },
          h('summary', null, M.find),
          h(
            'div',
            { class: 'stack-s' },
            h(
              'div',
              { class: 'field' },
              h('label', { for: 'find' }, M.findHint),
              h('input', {
                id: 'find',
                type: 'search',
                autocomplete: 'off',
                enterkeyhint: 'search',
                oninput: (e: Event) => {
                  search = (e.target as HTMLInputElement).value;
                  drawList();
                },
              }),
            ),
            h(
              'div',
              { class: 'tabs', role: 'group', 'aria-label': M.show },
              ...(['all', 'open', 'away'] as const).map((f) =>
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'tab',
                    'aria-pressed': String(f === filter),
                    onclick: (e: Event) => {
                      filter = f;
                      for (const b of (
                        e.currentTarget as HTMLElement
                      ).parentElement?.querySelectorAll('button') ?? [])
                        b.setAttribute('aria-pressed', String(b === e.currentTarget));
                      drawList();
                    },
                  },
                  M.filters[f],
                ),
              ),
            ),
          ),
        ),
      )
    : null;

  redraw();
  const title = `${M.title}, ${view.site.name}`;
  return {
    title,
    node: h(
      'div',
      { class: 'stack roll-page' },
      h(
        'div',
        { class: 'page-head' },
        h(
          'div',
          null,
          h('h1', { id: 'page-title', tabindex: '-1' }, title),
          h('p', null, `${weekday(date)} ${formatDate(date)}`),
        ),
      ),
      dateNav,
      stateBox,
      tools,
      list,
      editable
        ? button(M.borrow, { small: true, onclick: borrowDialog })
        : !canRecord
          ? h('p', { class: 'muted' }, M.readOnly)
          : null,
      bar,
    ),
  };
}
