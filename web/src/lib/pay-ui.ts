import { announce } from './announce.ts';
import { status } from './components.ts';
import { S } from '../strings/index.ts';

const P = S.pay;

type Kind = 'ok' | 'warn' | 'bad' | 'info';

/** A run's state as a word with a shape. */
export function stateChip(state: string): HTMLElement {
  const kind: Kind =
    state === 'approved'
      ? 'ok'
      : state === 'reversed'
        ? 'bad'
        : state === 'superseded'
          ? 'warn'
          : 'info';
  return status(kind, P.state[state] ?? state);
}

/** A simulated payout line's state as a word with a shape. */
export function payoutChip(state: string): HTMLElement {
  const kind: Kind = state === 'paid' ? 'ok' : state === 'rejected' ? 'bad' : 'warn';
  return status(kind, P.payoutState[state] ?? state);
}

/** Save text as a file the visitor can keep. Nothing is uploaded. */
export function downloadText(filename: string, text: string, type = 'text/csv'): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let pending: { id: string; message: string } | null = null;

/** After the page reloads from the server, bring a status panel into view and say what changed (rule 11). */
export function revealAfterRender(id: string, message: string): void {
  pending = { id, message };
}

/** Called by a page once it is on screen. The router moves focus to the heading after a render, so this waits a moment. */
export function runPendingReveal(): void {
  if (!pending) return;
  const { id, message } = pending;
  pending = null;
  setTimeout(() => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: 'auto' });
    el.focus({ preventScroll: true });
    announce(message);
  }, 120);
}
