import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  computeLine,
  dayOfWeek,
  dayPay,
  DEFAULT_RULES,
  isPayDay,
  minutesFor,
  periodFor,
  rulesProblem,
  statutoryAmount,
  statutoryProblem,
  STATUSES,
  type LineInput,
  type PayRules,
  type StatutoryLine,
  type WorkDay,
} from '../shared/pay.ts';
import { addDays } from '../shared/time.ts';

const R = DEFAULT_RULES;
const rate = fc.integer({ min: 1, max: 5_000 });
const minutes = fc.integer({ min: 1, max: R.maxMinutes });

describe('dayPay: one worker-day', () => {
  it('a standard day pays exactly the daily rate', () =>
    fc.assert(
      fc.property(rate, (r) => {
        const p = dayPay(r, R.standardMinutes, R);
        assert.equal(p.totalKes, r);
        assert.equal(p.overtimeKes, 0);
      }),
    ));

  it('overtime applies only above the threshold', () =>
    fc.assert(
      fc.property(rate, fc.integer({ min: 0, max: R.standardMinutes }), (r, m) => {
        const p = dayPay(r, m, R);
        assert.equal(p.overtimeMinutes, 0);
        assert.equal(p.overtimeKes, 0);
        assert.equal(p.regularMinutes, m);
      }),
    ));

  it('minutes above the threshold are overtime, and only those', () =>
    fc.assert(
      fc.property(rate, fc.integer({ min: R.standardMinutes + 1, max: R.maxMinutes }), (r, m) => {
        const p = dayPay(r, m, R);
        assert.equal(p.regularMinutes, R.standardMinutes);
        assert.equal(p.overtimeMinutes, m - R.standardMinutes);
        assert.equal(p.baseKes, r);
        assert.ok(
          p.overtimeKes > 0 ||
            r * (m - R.standardMinutes) * R.overtimeBp < 5 * R.standardMinutes * 1000,
        );
      }),
    ));

  it('pay never decreases as minutes worked increase', () =>
    fc.assert(
      fc.property(rate, minutes, minutes, (r, a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        assert.ok(dayPay(r, lo, R).totalKes <= dayPay(r, hi, R).totalKes);
      }),
    ));

  it('is exact for 1.5 times overtime: KES 800, 10 hours', () => {
    const p = dayPay(800, 600, R);
    assert.deepEqual([p.baseKes, p.overtimeKes, p.totalKes], [800, 300, 1100]);
  });

  it('rounds halves up, once per component', () => {
    // 700 * 1/480 = 1.458 -> 1; 700 * 241/480 = 351.46 -> 351
    assert.equal(dayPay(700, 1, R).baseKes, 1);
    assert.equal(dayPay(700, 241, R).baseKes, 351);
    // exactly .5: rate 3, 160 minutes = 1 -> exact; rate 1, 240 minutes = 0.5 -> 1
    assert.equal(dayPay(1, 240, R).baseKes, 1);
    assert.equal(dayPay(1, 239, R).baseKes, 0);
  });

  it('is within half a shilling of the exact figure', () =>
    fc.assert(
      fc.property(rate, minutes, (r, m) => {
        const p = dayPay(r, m, R);
        const exact =
          (r * Math.min(m, R.standardMinutes)) / R.standardMinutes +
          (r * Math.max(0, m - R.standardMinutes) * 1.5) / R.standardMinutes;
        assert.ok(Math.abs(p.totalKes - exact) <= 1);
      }),
    ));

  it('a half day pays exactly half the rate rounded half up, with no overtime', () =>
    fc.assert(
      fc.property(rate, (r) => {
        const p = dayPay(r, R.standardMinutes / 2, R);
        assert.equal(p.overtimeKes, 0);
        assert.equal(p.totalKes, Math.floor((r + 1) / 2));
      }),
    ));

  it('a changed overtime multiplier changes only the overtime', () => {
    const rules: PayRules = { ...R, overtimeBp: 20_000 };
    assert.equal(dayPay(800, 600, rules).totalKes, 800 + 400);
    assert.equal(dayPay(800, 480, rules).totalKes, 800);
  });

  it('refuses fractional or negative inputs', () => {
    assert.throws(() => dayPay(800.5, 480, R), RangeError);
    assert.throws(() => dayPay(-1, 480, R), RangeError);
    assert.throws(() => dayPay(800, 480.5, R), RangeError);
    assert.throws(() => dayPay(800, -1, R), RangeError);
  });
});

describe('minutesFor: what a status means', () => {
  it('absent is zero, half is half a day, present defaults to a standard day', () => {
    assert.equal(minutesFor('absent', undefined, R), 0);
    assert.equal(minutesFor('half', undefined, R), 240);
    assert.equal(minutesFor('present', undefined, R), 480);
  });
  it('refuses figures a status does not allow', () => {
    assert.equal(minutesFor('absent', 60, R), null);
    assert.equal(minutesFor('half', 300, R), null);
    assert.equal(minutesFor('late', undefined, R), null);
    assert.equal(minutesFor('present', 0, R), null);
    assert.equal(minutesFor('present', R.maxMinutes + 1, R), null);
    assert.equal(minutesFor('late', 90.5, R), null);
  });
  it('accepts overtime on present and late up to the longest day', () => {
    assert.equal(minutesFor('present', 600, R), 600);
    assert.equal(minutesFor('late', 420, R), 420);
    assert.equal(minutesFor('present', R.maxMinutes, R), R.maxMinutes);
  });
  it('a half day can never earn overtime, for any status and figure it accepts', () =>
    fc.assert(
      fc.property(fc.constantFrom(...STATUSES), fc.option(minutes, { nil: undefined }), (s, m) => {
        const v = minutesFor(s, m, R);
        if (s === 'half' && v !== null) assert.equal(dayPay(900, v, R).overtimeKes, 0);
      }),
    ));
});

const workDay = (i: number, date: string, m: number, r: number): WorkDay => ({
  entryId: i,
  date,
  status: 'present',
  minutes: m,
  rateKes: r,
});
const NO_STAT: StatutoryLine[] = [];
const base = (over: Partial<LineInput> = {}): LineInput => ({
  days: [],
  adjustmentsPlus: [],
  adjustmentsMinus: [],
  deductions: [],
  advances: [],
  statutory: NO_STAT,
  rules: R,
  recoveryCapBp: 5_000,
  ...over,
});

const charge = fc.record({
  id: fc.integer({ min: 1, max: 1_000 }),
  label: fc.constant('x'),
  amountKes: fc.integer({ min: 1, max: 4_000 }),
});
const lineInput = fc.record({
  days: fc
    .array(fc.tuple(minutes, rate), { maxLength: 7 })
    .map((xs) => xs.map(([m, r], i) => workDay(i + 1, addDays('2026-11-09', i), m, r))),
  adjustmentsPlus: fc.array(charge, { maxLength: 2 }),
  adjustmentsMinus: fc.array(charge, { maxLength: 2 }),
  deductions: fc.array(charge, { maxLength: 3 }),
  advances: fc.array(
    fc.record({
      id: fc.integer({ min: 1, max: 1_000 }),
      label: fc.constant('a'),
      outstandingKes: fc.integer({ min: 1, max: 6_000 }),
    }),
    { maxLength: 3 },
  ),
  statutory: fc.array(
    fc.record({
      name: fc.constant('s'),
      kind: fc.constantFrom('percent' as const, 'flat' as const),
      value: fc.integer({ min: 0, max: 1_500 }),
      minGrossKes: fc.integer({ min: 0, max: 2_000 }),
    }),
    { maxLength: 3 },
  ),
  rules: fc.constant(R),
  recoveryCapBp: fc.integer({ min: 0, max: 10_000 }),
});

describe('computeLine: a worker for a period', () => {
  it('net equals gross plus adjustments minus deductions, and the items add up', () =>
    fc.assert(
      fc.property(lineInput, (input) => {
        const r = computeLine(input);
        assert.equal(r.netKes, r.grossKes + r.adjustPlusKes - r.deductionsKes);
        const earn = r.items
          .filter((i) => ['base', 'overtime', 'adjustment_plus'].includes(i.kind))
          .reduce((s, i) => s + i.amountKes, 0);
        const take = r.items
          .filter((i) => !['base', 'overtime', 'adjustment_plus'].includes(i.kind))
          .reduce((s, i) => s + i.amountKes, 0);
        assert.equal(earn, r.grossKes + r.adjustPlusKes);
        assert.equal(take, r.deductionsKes);
        assert.equal(
          r.days.reduce((s, d) => s + d.totalKes, 0),
          r.grossKes,
        );
      }),
    ));

  it('every amount is a whole non-negative shilling', () =>
    fc.assert(
      fc.property(lineInput, (input) => {
        const r = computeLine(input);
        for (const i of r.items) assert.ok(Number.isSafeInteger(i.amountKes) && i.amountKes > 0);
        for (const v of [r.grossKes, r.adjustPlusKes, r.deductionsKes, r.recoveryKes, r.carriedKes])
          assert.ok(Number.isSafeInteger(v) && v >= 0);
        assert.ok(Number.isSafeInteger(r.netKes));
      }),
    ));

  it('advance recovery never exceeds the cap or the outstanding amount, and never causes a negative net', () =>
    fc.assert(
      fc.property(lineInput, (input) => {
        const r = computeLine(input);
        const outstanding = input.advances.reduce((s, a) => s + a.outstandingKes, 0);
        assert.ok(r.recoveryKes <= outstanding);
        assert.equal(r.carriedKes, outstanding - r.recoveryKes);
        const others = r.deductionsKes - r.recoveryKes;
        const left = Math.max(0, r.grossKes + r.adjustPlusKes - others);
        assert.ok(r.recoveryKes <= Math.floor((left * input.recoveryCapBp) / 10_000));
        if (r.netKes < 0) assert.equal(r.recoveryKes, 0);
        assert.ok(r.netKes >= Math.min(0, r.grossKes + r.adjustPlusKes - others));
      }),
    ));

  it('with no manual deductions and sane statutory lines the net is never negative', () =>
    fc.assert(
      fc.property(lineInput, (input) => {
        const clean: LineInput = {
          ...input,
          adjustmentsMinus: [],
          deductions: [],
          statutory: input.statutory.filter((s) => s.kind === 'percent').slice(0, 2),
        };
        const r = computeLine(clean);
        assert.ok(r.netKes >= 0, `net ${r.netKes}`);
      }),
    ));

  it('is a function of its input: the order of the days does not matter', () =>
    fc.assert(
      fc.property(lineInput, (input) => {
        const a = computeLine(input);
        const b = computeLine({ ...input, days: [...input.days].reverse() });
        assert.deepEqual(a, b);
      }),
    ));

  it('a negative net is flagged, with the reason visible in the items', () => {
    const r = computeLine(
      base({
        days: [workDay(1, '2026-11-09', 480, 800)],
        deductions: [{ id: 7, label: 'Lost drill', amountKes: 1_500 }],
      }),
    );
    assert.equal(r.grossKes, 800);
    assert.equal(r.netKes, -700);
    assert.equal(r.negative, true);
    assert.equal(r.recoveryKes, 0);
  });

  it('caps advance recovery so the worker still receives something', () => {
    const r = computeLine(
      base({
        days: [workDay(1, '2026-11-09', 480, 800), workDay(2, '2026-11-10', 480, 800)],
        advances: [{ id: 1, label: 'Advance 12 Nov', outstandingKes: 3_000 }],
      }),
    );
    assert.equal(r.grossKes, 1_600);
    assert.equal(r.recoveryKes, 800);
    assert.equal(r.carriedKes, 2_200);
    assert.equal(r.netKes, 800);
  });

  it('recovers the oldest advance first', () => {
    const r = computeLine(
      base({
        days: [workDay(1, '2026-11-09', 480, 1_000)],
        recoveryCapBp: 10_000,
        advances: [
          { id: 2, label: 'second', outstandingKes: 600 },
          { id: 1, label: 'first', outstandingKes: 700 },
        ],
      }),
    );
    assert.deepEqual(
      r.items.filter((i) => i.kind === 'advance_recovery').map((i) => [i.refId, i.amountKes]),
      [
        [1, 700],
        [2, 300],
      ],
    );
  });

  it('statutory lines apply to gross, in whole shillings, above their threshold', () => {
    const stat: StatutoryLine[] = [
      { name: 'Example A', kind: 'percent', value: 600, minGrossKes: 0 },
      { name: 'Example B', kind: 'percent', value: 275, minGrossKes: 2_000 },
      { name: 'Example C', kind: 'flat', value: 50, minGrossKes: 1_000 },
    ];
    const low = computeLine(base({ days: [workDay(1, '2026-11-09', 480, 800)], statutory: stat }));
    assert.deepEqual(
      low.items.filter((i) => i.kind === 'statutory').map((i) => i.amountKes),
      [48],
    );
    const high = computeLine(
      base({
        days: [
          workDay(1, '2026-11-09', 480, 800),
          workDay(2, '2026-11-10', 480, 800),
          workDay(3, '2026-11-11', 480, 800),
        ],
        statutory: stat,
      }),
    );
    // gross 2400: 6 % = 144, 2.75 % = 66, flat 50
    assert.deepEqual(
      high.items.filter((i) => i.kind === 'statutory').map((i) => i.amountKes),
      [144, 66, 50],
    );
    assert.equal(high.netKes, 2_400 - 144 - 66 - 50);
  });

  it('a week of day pays equals the sum, with no cumulative rounding drift', () => {
    const days = Array.from({ length: 6 }, (_, i) =>
      workDay(i + 1, addDays('2026-11-09', i), 481, 733),
    );
    const r = computeLine(base({ days }));
    assert.equal(
      r.grossKes,
      days.reduce((s, d) => s + dayPay(d.rateKes, d.minutes, R).totalKes, 0),
    );
  });

  it('adjustments: a positive one adds to pay, a negative one is taken back, both itemised', () => {
    const r = computeLine(
      base({
        days: [workDay(1, '2026-11-09', 480, 800)],
        adjustmentsPlus: [{ id: 1, label: 'Missed Thursday', amountKes: 800 }],
        adjustmentsMinus: [{ id: 2, label: 'Overpaid hours', amountKes: 100 }],
      }),
    );
    assert.equal(r.netKes, 1_500);
    assert.deepEqual(
      r.items.map((i) => i.kind),
      ['base', 'adjustment_plus', 'adjustment_minus'],
    );
  });
});

describe('statutory lines', () => {
  it('is zero below the threshold or for zero gross', () => {
    const l: StatutoryLine = { name: 'x', kind: 'percent', value: 600, minGrossKes: 1_000 };
    assert.equal(statutoryAmount(999, l), 0);
    assert.equal(statutoryAmount(0, { ...l, minGrossKes: 0 }), 0);
    assert.equal(statutoryAmount(1_000, l), 60);
  });
  it('rejects nonsense tables', () => {
    const ok: StatutoryLine = { name: 'x', kind: 'percent', value: 600, minGrossKes: 0 };
    assert.equal(statutoryProblem([ok]), null);
    assert.match(statutoryProblem([{ ...ok, value: 2_600 }]) ?? '', /25 %/);
    assert.match(statutoryProblem([ok, ok, ok, ok, ok, ok, ok]) ?? '', /40 %/);
    assert.match(statutoryProblem([{ ...ok, name: ' ' }]) ?? '', /name/);
    assert.match(statutoryProblem([{ ...ok, kind: 'flat', value: 100_001 }]) ?? '', /flat/);
    assert.match(
      statutoryProblem(Array.from({ length: 9 }, () => ({ ...ok, value: 1 }))) ?? '',
      /at most 8/,
    );
    assert.match(statutoryProblem([{ ...ok, value: 1.5 }]) ?? '', /whole/);
    assert.match(statutoryProblem([{ ...ok, minGrossKes: -1 }]) ?? '', /whole/);
  });
});

describe('rules', () => {
  it('accepts the defaults and rejects nonsense', () => {
    assert.equal(rulesProblem(R), null);
    assert.ok(rulesProblem({ ...R, standardMinutes: 100 }));
    assert.ok(rulesProblem({ ...R, standardMinutes: 481 }));
    assert.ok(rulesProblem({ ...R, overtimeBp: 9_000 }));
    assert.ok(rulesProblem({ ...R, maxMinutes: 100 }));
  });
});

describe('pay weeks', () => {
  it('a week is seven days ending on the pay day, for every date', () =>
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 3_000 }), fc.integer({ min: 0, max: 6 }), (n, dow) => {
        const date = addDays('2024-01-01', n);
        const p = periodFor(date, dow);
        assert.ok(isPayDay(p.end, dow));
        assert.equal(dayOfWeek(p.end), dow);
        assert.ok(p.start <= date && date <= p.end);
        assert.equal(addDays(p.start, 6), p.end);
      }),
    ));
  it('knows 2026-11-27 is a Friday', () => {
    assert.equal(dayOfWeek('2026-11-27'), 5);
    assert.deepEqual(periodFor('2026-11-23', 5), { start: '2026-11-21', end: '2026-11-27' });
    assert.deepEqual(periodFor('2026-11-27', 5), { start: '2026-11-21', end: '2026-11-27' });
    assert.deepEqual(periodFor('2026-11-28', 5), { start: '2026-11-28', end: '2026-12-04' });
  });
});
