import type { StatutorySet } from '../../../server/domain/setup.ts';
import { parseKes } from '../../../shared/money.ts';
import { toast } from './announce.ts';
import { api, ApiError, keyFor } from './api.ts';
import { button, notice, openDialog } from './components.ts';
import { h, nextId } from './dom.ts';
import { isDate } from '../../../shared/time.ts';
import { refresh } from './router.ts';
import { S } from '../strings/index.ts';

const M = S.manage.setup.statutory;

interface Draft {
  name: string;
  kind: 'percent' | 'flat';
  value: string;
  min: string;
}

const fromSet = (set: StatutorySet | undefined): Draft[] =>
  (set?.lines ?? []).map((l) => ({
    name: l.name,
    kind: l.kind,
    value: l.kind === 'percent' ? String(l.value / 100) : String(l.value),
    min: String(l.minGrossKes),
  }));

/** Edit the example table as a new version. Lines can be changed, added and removed; the server checks the sums. */
export function editStatutory(current: StatutorySet | undefined, today: string): void {
  const rows = fromSet(current);
  const keys = new Map<string, string>();
  openDialog(M.editTitle, (close) => {
    const list = h('div', { class: 'line-rows' });
    const summary = h('div', { 'aria-live': 'assertive' });
    const when = h('input', {
      type: 'date',
      id: nextId('sd'),
      value: today,
      'aria-describedby': 'sd-hint',
    });
    const note = h('input', {
      type: 'text',
      id: nextId('sn'),
      value: current?.note || M.defaultNote,
      maxlength: 200,
    });

    const draw = () => {
      list.replaceChildren(
        ...rows.map((r, i) => {
          const id = nextId('sl');
          const field = (label: string, input: HTMLElement) =>
            h('div', { class: 'field' }, h('label', { for: input.id }, label), input);
          const name = h('input', {
            id: `${id}-n`,
            type: 'text',
            value: r.name,
            maxlength: 60,
            oninput: (e: Event) => void (r.name = (e.target as HTMLInputElement).value),
          });
          const kind = h(
            'select',
            {
              id: `${id}-k`,
              onchange: (e: Event) =>
                void (r.kind = (e.target as HTMLSelectElement).value as Draft['kind']),
            },
            h(
              'option',
              { value: 'percent', ...(r.kind === 'percent' ? { selected: true } : {}) },
              M.percentOf,
            ),
            h(
              'option',
              { value: 'flat', ...(r.kind === 'flat' ? { selected: true } : {}) },
              M.flat,
            ),
          );
          const value = h('input', {
            id: `${id}-v`,
            type: 'text',
            inputmode: 'decimal',
            value: r.value,
            oninput: (e: Event) => void (r.value = (e.target as HTMLInputElement).value),
          });
          const min = h('input', {
            id: `${id}-m`,
            type: 'text',
            inputmode: 'numeric',
            value: r.min,
            oninput: (e: Event) => void (r.min = (e.target as HTMLInputElement).value),
          });
          return h(
            'div',
            { class: 'line-row' },
            field(M.lineName, name),
            field(M.lineKind, kind),
            field(M.lineValue, value),
            field(M.lineMin, min),
            button(M.removeLine, {
              small: true,
              ariaLabel: `${M.removeLine} ${i + 1}`,
              onclick: () => {
                rows.splice(i, 1);
                draw();
              },
            }),
          );
        }),
      );
    };
    draw();

    const save = button(M.save, { kind: 'primary' });
    save.addEventListener('click', async () => {
      summary.replaceChildren();
      const lines: { name: string; kind: string; value: number; minGrossKes: number }[] = [];
      for (const r of rows) {
        const value =
          r.kind === 'percent'
            ? Math.round(Number(r.value.replace(',', '.')) * 100)
            : parseKes(r.value);
        const min = parseKes(r.min === '' ? '0' : r.min);
        if (r.name.trim() === '' || value === null || Number.isNaN(value) || min === null) {
          summary.replaceChildren(
            notice(
              'bad',
              S.errors.notSaved,
              'Each line needs a name, a rate or amount in numbers, and a whole-shilling minimum.',
            ),
          );
          return;
        }
        lines.push({ name: r.name.trim(), kind: r.kind, value, minGrossKes: min });
      }
      if (!isDate(when.value)) {
        summary.replaceChildren(notice('bad', S.errors.notSaved, S.errors.date));
        return;
      }
      const body = { effectiveFrom: when.value, note: note.value.trim(), lines };
      save.disabled = true;
      try {
        await api.post('/api/setup/statutory', body, keyFor(keys, 'statutory', body));
        toast(M.saved);
        close();
        refresh();
      } catch (e) {
        summary.replaceChildren(
          notice(
            'bad',
            S.errors.notSaved,
            e instanceof ApiError || e instanceof Error ? e.message : String(e),
          ),
        );
        save.disabled = false;
      }
    });

    return [
      notice('warn', M.warn, M.warnBody),
      h('p', null, M.editLead),
      summary,
      h(
        'div',
        { class: 'field' },
        h('label', { for: when.id }, M.effective),
        h('p', { class: 'hint', id: 'sd-hint' }, M.effectiveHint),
        when,
      ),
      h('div', { class: 'field' }, h('label', { for: note.id }, M.note), note),
      list,
      button(M.addLine, {
        small: true,
        onclick: () => {
          rows.push({ name: M.newLine, kind: 'percent', value: '1', min: '0' });
          draw();
        },
      }),
      h('div', { class: 'dialog-actions' }, button(S.common.cancel, { onclick: close }), save),
    ];
  }).classList.add('wide');
}
