import { insert, run } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { DEFAULT_SETTINGS } from '../domain/settings.ts';

/** The empty books: one employer and the default rules and example statutory table. Everything else goes through the domain code. */
export function initBooks(
  db: Db,
  opts: { now: number; employerName: string; effectiveFrom: string },
): number {
  const employerId = insert(
    db,
    'INSERT INTO employers (name, created_at) VALUES (?,?)',
    opts.employerName,
    opts.now,
  );
  run(
    db,
    'INSERT INTO settings (key, value) VALUES (?, ?)',
    'pay_settings',
    JSON.stringify(DEFAULT_SETTINGS),
  );
  // An invented example set, labelled "illustrative, not current law" wherever it is shown. Editable by the employer.
  const setId = insert(
    db,
    'INSERT INTO statutory_sets (effective_from, note, created_by, created_at) VALUES (?,?,?,?)',
    opts.effectiveFrom,
    'Illustrative example, not current law',
    null,
    opts.now,
  );
  const lines: [string, 'percent' | 'flat', number, number][] = [
    ['Example contribution A (illustrative)', 'percent', 600, 1_000],
    ['Example levy B (illustrative)', 'percent', 275, 1_000],
    ['Example levy C (illustrative)', 'percent', 150, 1_000],
  ];
  lines.forEach(([name, kind, value, min], i) =>
    insert(
      db,
      'INSERT INTO statutory_lines (set_id, position, name, kind, value, min_gross_kes) VALUES (?,?,?,?,?,?)',
      setId,
      i,
      name,
      kind,
      value,
      min,
    ),
  );
  return employerId;
}
