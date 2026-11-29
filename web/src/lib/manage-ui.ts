import type { AttendanceStatus } from '../../../shared/pay.ts';
import { toast } from './announce.ts';
import { api } from './api.ts';
import { askDialog, confirmDialog, type FieldSpec } from './components.ts';
import { h, type Child } from './dom.ts';
import { hoursText } from './format.ts';
import { refresh } from './router.ts';
import { S } from '../strings/index.ts';

/** "Present, 10 h", "Half day", for a status and the minutes recorded with it. */
export function markText(status: AttendanceStatus, minutes: number): string {
  const word = S.status[status] ?? status;
  return (status === 'present' || status === 'late') && minutes > 0
    ? `${word}, ${hoursText(minutes)}`
    : word;
}

/** A confirmation that posts a decision, shows the server's own words if it refuses, and reloads the page after. */
export function confirmDecision(opts: {
  title: string;
  body: Child[];
  label: string;
  path: string;
  payload: Record<string, unknown>;
  done: string;
}): void {
  confirmDialog(opts.title, opts.body, opts.label, async () => {
    await api.post(opts.path, opts.payload);
    toast(opts.done);
    refresh();
  });
}

/** A dialog that asks for a note (and optionally more fields) and posts the decision. */
export function noteDecision(opts: {
  title: string;
  body?: Child[];
  noteLabel: string;
  noteHint?: string;
  noteRequired: boolean;
  extra?: FieldSpec[];
  label: string;
  path: string;
  payload: (values: Record<string, string>) => Record<string, unknown>;
  done: string;
}): void {
  askDialog({
    title: opts.title,
    ...(opts.body ? { body: opts.body } : {}),
    fields: [
      ...(opts.extra ?? []),
      {
        name: 'note',
        label: opts.noteLabel,
        ...(opts.noteHint ? { hint: opts.noteHint } : {}),
        kind: 'textarea',
        required: opts.noteRequired,
        maxlength: 300,
      },
    ],
    submitLabel: opts.label,
    onSubmit: async (v, key) => {
      await api.post(opts.path, opts.payload(v), key);
      toast(opts.done);
      refresh();
    },
  });
}

/** A section with a visible heading and a count. */
export function section(
  id: string,
  title: string,
  count: number | null,
  ...children: Child[]
): HTMLElement {
  return h(
    'section',
    { class: 'qsection', 'aria-labelledby': id },
    h('h2', { id }, title, count === null ? null : h('span', { class: 'qcount' }, `(${count})`)),
    ...children,
  );
}
