import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all } from '../server/db/core.ts';
import { openNodeDb } from '../server/db/nodeSqlite.ts';
import { APPEND_ONLY_TABLES } from '../server/db/schema.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { runPayouts } from '../server/domain/payouts.ts';
import { approveRun, prepareRun } from '../server/domain/runs.ts';
import { trialBalance } from '../server/domain/journal.ts';
import { key, openWorld, WEEK_END } from './helpers.ts';

describe('append-only tables', () => {
  it('every table on the list refuses UPDATE and DELETE (a trigger exists for each)', () => {
    const db = openNodeDb();
    const triggers = all<{ name: string }>(
      db,
      `SELECT name FROM sqlite_master WHERE type = 'trigger'`,
    ).map((t) => t.name);
    for (const t of APPEND_ONLY_TABLES) {
      assert.ok(triggers.includes(`${t}_no_update`), `${t} has no update trigger`);
      assert.ok(triggers.includes(`${t}_no_delete`), `${t} has no delete trigger`);
    }
    assert.ok(APPEND_ONLY_TABLES.includes('journal_entries'));
    assert.ok(APPEND_ONLY_TABLES.includes('audit_log'));
    assert.ok(APPEND_ONLY_TABLES.includes('attendance_entries'));
    assert.ok(APPEND_ONLY_TABLES.includes('pay_lines'));
  });

  it('the journal, the audit log and confirmed attendance refuse changes in a live database', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    approveRun(w.as('manager'), id);
    for (const sql of [
      'UPDATE journal_lines SET amount_kes = 1',
      'DELETE FROM journal_entries',
      "UPDATE audit_log SET action = 'x'",
      'DELETE FROM audit_log',
      'UPDATE attendance_entries SET rate_kes = 1',
      'DELETE FROM attendance_entries',
      "UPDATE job_roles SET name = 'x'",
      'UPDATE role_rates SET rate_kes = 1',
    ])
      assert.throws(() => w.db.prepare(sql).run(), /append-only/, sql);
  });

  it('a journal side can never exceed the entry total', async () => {
    const w = await openWorld();
    const id = Number(
      w.db
        .prepare(
          `INSERT INTO journal_entries (at, biz_date, kind, ref_type, ref_id, total_kes) VALUES (1, '2026-11-27', 't', 't', '1', 100)`,
        )
        .run().lastInsertRowid,
    );
    w.db
      .prepare(
        `INSERT INTO journal_lines (entry_id, account, side, amount_kes) VALUES (?, '1000', 'D', 100)`,
      )
      .run(id);
    assert.throws(
      () =>
        w.db
          .prepare(
            `INSERT INTO journal_lines (entry_id, account, side, amount_kes) VALUES (?, '1000', 'D', 1)`,
          )
          .run(id),
      /exceeds the entry total/,
    );
  });
});

describe('the books check', () => {
  it('is clean after a full cycle, and the trial balance balances', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present', h1: ['present', 600] });
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    approveRun(w.as('manager'), id);
    runPayouts(w.as('accountant'), id);
    const checks = verifyBooks(w.db);
    assert.equal(checks.length, 11);
    assert.deepEqual(
      checks.filter((c) => !c.ok),
      [],
    );
    const tb = trialBalance(w.db);
    assert.equal(
      tb.reduce((s, r) => s + r.debit, 0),
      tb.reduce((s, r) => s + r.credit, 0),
    );
    assert.equal(
      tb.find((r) => r.account === '2100')?.debit,
      tb.find((r) => r.account === '2100')?.credit,
      'all wages payable were paid out',
    );
  });

  it('notices tampering that bypasses the triggers (it recomputes from the rows)', async () => {
    const w = await openWorld();
    w.day('a', '2026-11-27', { m1: 'present' });
    const { id } = prepareRun(w.as('accountant'), {
      siteId: w.siteA,
      periodEnd: WEEK_END,
      idemKey: key(),
    });
    approveRun(w.as('manager'), id);
    runPayouts(w.as('accountant'), id);
    w.db.exec('DROP TRIGGER pay_lines_no_update');
    w.db.exec('DROP TRIGGER journal_lines_no_update');
    w.db.exec('DROP TRIGGER payout_attempts_no_update');
    w.db.exec('UPDATE pay_lines SET gross_kes = gross_kes + 100, net_kes = net_kes + 100');
    w.db.exec('UPDATE journal_lines SET amount_kes = amount_kes + 5 WHERE id = 1');
    const failed = verifyBooks(w.db)
      .filter((c) => !c.ok)
      .map((c) => c.id);
    assert.ok(failed.includes('lines'), failed.join());
    assert.ok(failed.includes('runs'), failed.join());
    assert.ok(failed.includes('balanced'), failed.join());
    assert.ok(failed.includes('payouts'), failed.join());
  });
});
