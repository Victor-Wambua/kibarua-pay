import { ACCOUNT_NAME, type AccountId } from '../../shared/accounts.ts';
import { isPositiveKes } from '../../shared/money.ts';
import { all, insert } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import type { Ctx } from './context.ts';

export interface JournalLine {
  account: AccountId;
  side: 'D' | 'C';
  amount: number;
  workerId?: number | null;
  siteId?: number | null;
}

export interface JournalInput {
  kind: string;
  refType: string;
  refId: number | string;
  /** The business day the entry counts for (a Nairobi date). */
  bizDate: string;
  memo?: string;
  lines: JournalLine[];
}

/**
 * Post one balanced entry. Debits must equal credits, every amount is a positive whole shilling and every account
 * exists. The database independently refuses UPDATE and DELETE on the journal and refuses a side that exceeds the
 * entry's stated total.
 */
export function post(ctx: Ctx, input: JournalInput): number {
  if (input.lines.length < 2) throw new Error('A journal entry needs at least two lines');
  let debit = 0;
  let credit = 0;
  for (const l of input.lines) {
    if (!isPositiveKes(l.amount))
      throw new Error('Journal amounts must be positive whole shillings');
    if (!(l.account in ACCOUNT_NAME)) throw new Error(`Unknown account ${l.account}`);
    if (l.side === 'D') debit += l.amount;
    else credit += l.amount;
  }
  if (debit !== credit)
    throw new Error(`Unbalanced journal entry: debits ${debit}, credits ${credit}`);
  const entryId = insert(
    ctx.db,
    `INSERT INTO journal_entries (at, biz_date, kind, ref_type, ref_id, memo, total_kes, created_by) VALUES (?,?,?,?,?,?,?,?)`,
    ctx.now(),
    input.bizDate,
    input.kind,
    input.refType,
    String(input.refId),
    input.memo ?? '',
    debit,
    ctx.actor.id,
  );
  for (const l of input.lines) {
    insert(
      ctx.db,
      `INSERT INTO journal_lines (entry_id, account, side, amount_kes, worker_id, site_id) VALUES (?,?,?,?,?,?)`,
      entryId,
      l.account,
      l.side,
      l.amount,
      l.workerId ?? null,
      l.siteId ?? null,
    );
  }
  return entryId;
}

/** Post the exact opposite of an earlier entry, for a reversal. */
export function reverse(ctx: Ctx, entryId: number, bizDate: string, memo: string): number {
  const entry = all<{ kind: string; ref_type: string; ref_id: string }>(
    ctx.db,
    'SELECT kind, ref_type, ref_id FROM journal_entries WHERE id = ?',
    entryId,
  )[0];
  if (!entry) throw new Error('No such journal entry');
  const lines = all<{
    account: AccountId;
    side: 'D' | 'C';
    amount_kes: number;
    worker_id: number | null;
    site_id: number | null;
  }>(
    ctx.db,
    'SELECT account, side, amount_kes, worker_id, site_id FROM journal_lines WHERE entry_id = ? ORDER BY id',
    entryId,
  );
  return post(ctx, {
    kind: `${entry.kind}.reversal`,
    refType: entry.ref_type,
    refId: entry.ref_id,
    bizDate,
    memo,
    lines: lines.map((l) => ({
      account: l.account,
      side: l.side === 'D' ? 'C' : 'D',
      amount: l.amount_kes,
      workerId: l.worker_id,
      siteId: l.site_id,
    })),
  });
}

export interface TrialBalanceRow {
  account: string;
  name: string;
  debit: number;
  credit: number;
}

export function trialBalance(db: Db): TrialBalanceRow[] {
  const rows = all<{ account: AccountId; d: number; c: number }>(
    db,
    `SELECT account,
            COALESCE(SUM(CASE WHEN side='D' THEN amount_kes END),0) AS d,
            COALESCE(SUM(CASE WHEN side='C' THEN amount_kes END),0) AS c
       FROM journal_lines GROUP BY account ORDER BY account`,
  );
  return rows.map((r) => ({
    account: r.account,
    name: ACCOUNT_NAME[r.account] ?? r.account,
    debit: r.d,
    credit: r.c,
  }));
}
