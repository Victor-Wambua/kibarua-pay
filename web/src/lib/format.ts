import { formatAmount, formatKes, parseKes } from '../../../shared/money.ts';
import { addDays, formatDate, formatDateTime } from '../../../shared/time.ts';

export { formatAmount, formatDate, formatDateTime, formatKes };

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekdayName = (n: number): string => WEEKDAYS[n] ?? '';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Mon 23 Nov", short and unambiguous, from a calendar date. */
export function shortDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${weekdayName(d.getUTCDay()).slice(0, 3)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "21 to 27 Nov 2026" for the week ending `end`. */
export function weekText(end: string): string {
  const a = new Date(`${addDays(end, -6)}T00:00:00Z`);
  const b = new Date(`${end}T00:00:00Z`);
  const sameMonth = a.getUTCMonth() === b.getUTCMonth();
  return `${a.getUTCDate()}${sameMonth ? '' : ` ${MONTHS[a.getUTCMonth()]}`} to ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]} ${b.getUTCFullYear()}`;
}

/** 450 -> "7 h 30 min", 480 -> "8 h", 45 -> "45 min". */
export function hoursText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Hours with the figure first, for narrow cells: 480 -> "8.0", 450 -> "7.5". */
export const hoursFigure = (minutes: number): string => (minutes / 60).toFixed(1);

export const percentText = (bp: number): string =>
  `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 1)} %`;

/** The whole shillings in a form value, or null when it is missing or not a whole-shilling amount. */
export const kesOf = (value: string | undefined): number | null => parseKes(value ?? '');
