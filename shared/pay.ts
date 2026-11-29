/**
 * The pay computation. Pure functions over integers: no clock, no database, no floats near an amount.
 *
 * Units: money is whole Kenyan shillings; durations are whole minutes; the overtime multiplier is in basis
 * points (15000 = 1.5 times). There is one rounding rule: a division is rounded half up, once, at the point where
 * a component of pay is produced (base pay for a day, overtime pay for a day, one statutory line). A week is a sum of
 * those integers, so rounding never accumulates and the parts always add up to the whole.
 */
import { roundDiv } from './money.ts';
import { addDays, dayNumber } from './time.ts';

export interface PayRules {
  /** Minutes in a standard day. Pay for a day is the daily rate for this many minutes. */
  standardMinutes: number;
  /** Overtime pay multiplier in basis points, for minutes beyond the standard day. */
  overtimeBp: number;
  /** The most one worker-day can record. */
  maxMinutes: number;
}

export const DEFAULT_RULES: PayRules = {
  standardMinutes: 480,
  overtimeBp: 15_000,
  maxMinutes: 960,
};

export const STATUSES = ['present', 'half', 'late', 'absent'] as const;
export type AttendanceStatus = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<AttendanceStatus, string> = {
  present: 'Present',
  half: 'Half day',
  late: 'Late',
  absent: 'Absent',
};

/** Whether the rules are internally sane; the setup screen and the tests both use it. */
export function rulesProblem(r: PayRules): string | null {
  if (!Number.isInteger(r.standardMinutes) || r.standardMinutes < 240 || r.standardMinutes > 720)
    return 'A standard day must be between 4 and 12 hours.';
  if (r.standardMinutes % 2 !== 0) return 'A standard day must be a whole number of half-minutes.';
  if (!Number.isInteger(r.overtimeBp) || r.overtimeBp < 10_000 || r.overtimeBp > 30_000)
    return 'The overtime multiplier must be between 1 and 3 times.';
  if (!Number.isInteger(r.maxMinutes) || r.maxMinutes < r.standardMinutes || r.maxMinutes > 1_080)
    return 'The longest day must be at least a standard day and at most 18 hours.';
  return null;
}

/**
 * The minutes a status means, checked. Present with no figure is a standard day; a half day is exactly half a
 * standard day; absent is zero; late needs the hours actually worked. Returns null when the figure is not allowed.
 */
export function minutesFor(
  status: AttendanceStatus,
  minutes: number | undefined,
  rules: PayRules,
): number | null {
  switch (status) {
    case 'absent':
      return minutes === undefined || minutes === 0 ? 0 : null;
    case 'half':
      return minutes === undefined || minutes === rules.standardMinutes / 2
        ? rules.standardMinutes / 2
        : null;
    case 'present': {
      const m = minutes ?? rules.standardMinutes;
      return Number.isInteger(m) && m >= 1 && m <= rules.maxMinutes ? m : null;
    }
    case 'late':
      return minutes !== undefined &&
        Number.isInteger(minutes) &&
        minutes >= 1 &&
        minutes <= rules.maxMinutes
        ? minutes
        : null;
  }
}

export interface DayPay {
  regularMinutes: number;
  overtimeMinutes: number;
  baseKes: number;
  overtimeKes: number;
  totalKes: number;
}

/** One worker-day. `minutes` must already be valid for the status (see `minutesFor`). */
export function dayPay(rateKes: number, minutes: number, rules: PayRules): DayPay {
  if (!Number.isInteger(rateKes) || rateKes < 0)
    throw new RangeError('rate must be whole shillings');
  if (!Number.isInteger(minutes) || minutes < 0) throw new RangeError('minutes must be whole');
  const regularMinutes = Math.min(minutes, rules.standardMinutes);
  const overtimeMinutes = Math.max(0, minutes - rules.standardMinutes);
  const baseKes = roundDiv(rateKes * regularMinutes, rules.standardMinutes);
  const overtimeKes = roundDiv(
    rateKes * overtimeMinutes * rules.overtimeBp,
    rules.standardMinutes * 10_000,
  );
  return { regularMinutes, overtimeMinutes, baseKes, overtimeKes, totalKes: baseKes + overtimeKes };
}

export interface StatutoryLine {
  name: string;
  kind: 'percent' | 'flat';
  /** Basis points for `percent`; shillings for `flat`. */
  value: number;
  /** The line applies only when gross is at least this much. */
  minGrossKes: number;
}

export function statutoryAmount(grossKes: number, line: StatutoryLine): number {
  if (grossKes <= 0 || grossKes < line.minGrossKes) return 0;
  return line.kind === 'percent' ? roundDiv(grossKes * line.value, 10_000) : line.value;
}

export function statutoryProblem(lines: StatutoryLine[]): string | null {
  if (lines.length > 8) return 'Use at most 8 lines.';
  let percent = 0;
  for (const l of lines) {
    if (l.name.trim().length < 1 || l.name.length > 60)
      return 'Each line needs a name of up to 60 characters.';
    if (!Number.isInteger(l.value) || l.value < 0) return 'Values must be whole numbers.';
    if (!Number.isInteger(l.minGrossKes) || l.minGrossKes < 0)
      return 'Thresholds must be whole shillings.';
    if (l.kind === 'percent') {
      if (l.value > 2_500) return 'A single percentage line cannot be more than 25 %.';
      percent += l.value;
    } else if (l.value > 100_000) return 'A flat line cannot be more than KES 100,000.';
  }
  return percent > 4_000 ? 'The percentage lines together cannot be more than 40 %.' : null;
}

export interface WorkDay {
  /** Identifies the entry this day came from. */
  entryId: number;
  date: string;
  status: AttendanceStatus;
  minutes: number;
  rateKes: number;
}

export interface Charge {
  id: number;
  label: string;
  amountKes: number;
}

export interface OpenAdvance {
  id: number;
  label: string;
  outstandingKes: number;
}

export interface LineInput {
  days: WorkDay[];
  /** Positive amounts owed to the worker from earlier corrections and resolved disputes. */
  adjustmentsPlus: Charge[];
  /** Positive amounts to take back (an earlier overpayment). */
  adjustmentsMinus: Charge[];
  /** Approved deductions (tool loss and the like), in order. */
  deductions: Charge[];
  advances: OpenAdvance[];
  statutory: StatutoryLine[];
  rules: PayRules;
  /** The most of what is left that advance recovery may take, in basis points. */
  recoveryCapBp: number;
}

export type ItemKind =
  | 'base'
  | 'overtime'
  | 'adjustment_plus'
  | 'adjustment_minus'
  | 'advance_recovery'
  | 'deduction'
  | 'statutory';

export interface Item {
  kind: ItemKind;
  label: string;
  amountKes: number;
  refType?: 'advance' | 'deduction' | 'adjustment';
  refId?: number;
}

export interface DayResult extends DayPay {
  entryId: number;
  date: string;
  status: AttendanceStatus;
  minutes: number;
  rateKes: number;
}

export interface LineResult {
  days: DayResult[];
  items: Item[];
  regularMinutes: number;
  overtimeMinutes: number;
  grossKes: number;
  adjustPlusKes: number;
  deductionsKes: number;
  recoveryKes: number;
  carriedKes: number;
  netKes: number;
  negative: boolean;
}

/**
 * One worker's line for a run. Gross is the sum of day pays. Deductions are statutory lines (on gross), approved
 * deductions, repayments of earlier overpayments, and advance recovery, which comes last and takes at most
 * `recoveryCapBp` of what is left so the worker is never paid nothing because of an advance. Net can still be
 * negative when the other deductions are larger than the pay; that is reported, never hidden, and never paid.
 */
export function computeLine(input: LineInput): LineResult {
  const days: DayResult[] = [...input.days]
    .sort((a, b) => a.date.localeCompare(b.date) || a.entryId - b.entryId)
    .map((d) => ({ ...d, ...dayPay(d.rateKes, d.minutes, input.rules) }));
  const base = days.reduce((s, d) => s + d.baseKes, 0);
  const overtime = days.reduce((s, d) => s + d.overtimeKes, 0);
  const gross = base + overtime;
  const items: Item[] = [];
  if (base > 0) items.push({ kind: 'base', label: 'Days worked', amountKes: base });
  if (overtime > 0) items.push({ kind: 'overtime', label: 'Overtime', amountKes: overtime });

  let plus = 0;
  for (const a of input.adjustmentsPlus) {
    plus += a.amountKes;
    items.push({
      kind: 'adjustment_plus',
      label: a.label,
      amountKes: a.amountKes,
      refType: 'adjustment',
      refId: a.id,
    });
  }

  let deductions = 0;
  for (const s of input.statutory) {
    const amount = statutoryAmount(gross + plus, s);
    if (amount > 0) {
      deductions += amount;
      items.push({ kind: 'statutory', label: s.name, amountKes: amount });
    }
  }
  for (const a of input.adjustmentsMinus) {
    deductions += a.amountKes;
    items.push({
      kind: 'adjustment_minus',
      label: a.label,
      amountKes: a.amountKes,
      refType: 'adjustment',
      refId: a.id,
    });
  }
  for (const d of input.deductions) {
    deductions += d.amountKes;
    items.push({
      kind: 'deduction',
      label: d.label,
      amountKes: d.amountKes,
      refType: 'deduction',
      refId: d.id,
    });
  }

  const outstanding = input.advances.reduce((s, a) => s + a.outstandingKes, 0);
  const left = Math.max(0, gross + plus - deductions);
  const cap = Math.floor((left * input.recoveryCapBp) / 10_000);
  let toTake = Math.min(outstanding, cap);
  let recovery = 0;
  for (const a of [...input.advances].sort((x, y) => x.id - y.id)) {
    if (toTake <= 0) break;
    const take = Math.min(a.outstandingKes, toTake);
    if (take > 0) {
      recovery += take;
      toTake -= take;
      items.push({
        kind: 'advance_recovery',
        label: a.label,
        amountKes: take,
        refType: 'advance',
        refId: a.id,
      });
    }
  }

  const totalDeductions = deductions + recovery;
  const net = gross + plus - totalDeductions;
  return {
    days,
    items,
    regularMinutes: days.reduce((s, d) => s + d.regularMinutes, 0),
    overtimeMinutes: days.reduce((s, d) => s + d.overtimeMinutes, 0),
    grossKes: gross,
    adjustPlusKes: plus,
    deductionsKes: totalDeductions,
    recoveryKes: recovery,
    carriedKes: outstanding - recovery,
    netKes: net,
    negative: net < 0,
  };
}

/** The pay week that contains `date`: seven days ending on the next (or same) pay day. `payDow` is 0 (Sunday) to 6. */
export function periodFor(date: string, payDow: number): { start: string; end: string } {
  const dow = (dayNumber(date) + 4) % 7; // 1970-01-01 was a Thursday
  const ahead = (payDow - dow + 7) % 7;
  const end = addDays(date, ahead);
  return { start: addDays(end, -6), end };
}

export const isPayDay = (date: string, payDow: number): boolean =>
  (dayNumber(date) + 4) % 7 === payDow;

export const dayOfWeek = (date: string): number => (dayNumber(date) + 4) % 7;
