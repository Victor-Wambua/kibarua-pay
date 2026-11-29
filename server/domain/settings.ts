import { DEFAULT_RULES, rulesProblem, type PayRules } from '../../shared/pay.ts';
import { get, run } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';

export interface Settings {
  rules: PayRules;
  /** 0 (Sunday) to 6: the day a pay week ends. */
  payDow: number;
  /** The most one worker may owe in approved advances at once. */
  advanceLimitKes: number;
  /** The most of a week's pay that advance recovery may take, in basis points. */
  recoveryCapBp: number;
}

export const DEFAULT_SETTINGS: Settings = {
  rules: DEFAULT_RULES,
  payDow: 5,
  advanceLimitKes: 3_000,
  recoveryCapBp: 5_000,
};

const KEY = 'pay_settings';

export function loadSettings(db: Db): Settings {
  const row = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', KEY);
  if (!row) return DEFAULT_SETTINGS;
  return { ...DEFAULT_SETTINGS, ...(JSON.parse(row.value) as Partial<Settings>) };
}

export function settingsProblem(s: Settings): string | null {
  const rules = rulesProblem(s.rules);
  if (rules) return rules;
  if (!Number.isInteger(s.payDow) || s.payDow < 0 || s.payDow > 6) return 'Choose a pay day.';
  if (!Number.isInteger(s.advanceLimitKes) || s.advanceLimitKes < 0 || s.advanceLimitKes > 100_000)
    return 'The advance limit must be from KES 0 to KES 100,000.';
  if (!Number.isInteger(s.recoveryCapBp) || s.recoveryCapBp < 0 || s.recoveryCapBp > 10_000)
    return 'The recovery cap must be from 0 to 100 %.';
  return null;
}

/** The rules the employer sets. Runs copy the rules they used, so a change never rewrites a frozen run. */
export function saveSettings(ctx: Ctx, next: Settings): Settings {
  requirePerm(ctx, 'setup.manage');
  const problem = settingsProblem(next);
  if (problem) throw unprocessable(problem, 'settings');
  const before = loadSettings(ctx.db);
  run(
    ctx.db,
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    KEY,
    JSON.stringify(next),
  );
  audit(ctx, 'settings.change', 'settings', KEY, { before, after: next });
  return next;
}
