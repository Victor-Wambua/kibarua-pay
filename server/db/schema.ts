import type { Db } from './core.ts';

/**
 * Schema, in numbered migrations. The tables that record what happened are append-only: triggers refuse UPDATE and
 * DELETE. The few that move through a state (a roll, a correction, an advance, a deduction, a dispute, a pay run)
 * allow exactly one transition, enforced by a trigger that also checks the two-person rule against identities:
 * the person who decides cannot be the person who recorded, requested, proposed or prepared.
 */
export const APPEND_ONLY_TABLES = [
  'role_rates',
  'job_roles',
  'attendance_entries',
  'adjustments',
  'advance_recoveries',
  'run_claims',
  'pay_lines',
  'pay_line_items',
  'pay_line_days',
  'run_exceptions',
  'payouts',
  'payout_attempts',
  'payslips',
  'acknowledgements',
  'duplicate_reviews',
  'statutory_sets',
  'statutory_lines',
  'journal_entries',
  'journal_lines',
  'audit_log',
];

const MIGRATION_1 = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
INSERT INTO counters (name, value) VALUES ('payslip', 0);

CREATE TABLE employers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at INTEGER NOT NULL
);

CREATE TABLE sites (
  id INTEGER PRIMARY KEY,
  employer_id INTEGER NOT NULL REFERENCES employers(id),
  name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 60),
  kind TEXT NOT NULL CHECK (kind IN ('building','farm','factory','other')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL
);

CREATE TABLE job_roles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 40),
  created_at INTEGER NOT NULL
);

CREATE TABLE role_rates (
  id INTEGER PRIMARY KEY,
  role_id INTEGER NOT NULL REFERENCES job_roles(id),
  effective_from TEXT NOT NULL,
  rate_kes INTEGER NOT NULL CHECK (rate_kes BETWEEN 1 AND 100000),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX role_rates_role ON role_rates(role_id, effective_from);

CREATE TABLE workers (
  id INTEGER PRIMARY KEY,
  worker_no TEXT NOT NULL UNIQUE CHECK (worker_no GLOB 'W[0-9][0-9][0-9][0-9]'),
  first_name TEXT NOT NULL CHECK (length(first_name) BETWEEN 1 AND 40),
  role_id INTEGER NOT NULL REFERENCES job_roles(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  phone_hash TEXT NOT NULL,
  phone_masked TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX workers_site ON workers(site_id);
CREATE TRIGGER workers_identity BEFORE UPDATE ON workers
BEGIN
  SELECT RAISE(ABORT, 'a worker number cannot change') WHERE NEW.worker_no != OLD.worker_no OR NEW.created_at != OLD.created_at;
END;
CREATE TRIGGER workers_no_delete BEFORE DELETE ON workers BEGIN SELECT RAISE(ABORT, 'workers cannot be deleted'); END;

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE CHECK (username GLOB '[a-z0-9]*' AND length(username) BETWEEN 2 AND 40),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  role TEXT NOT NULL CHECK (role IN ('owner','foreman','manager','accountant','auditor')),
  pin_hash TEXT NOT NULL,
  site_id INTEGER REFERENCES sites(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL,
  CHECK ((role = 'foreman') = (site_id IS NOT NULL))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  worker_id INTEGER REFERENCES workers(id),
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK ((user_id IS NULL) != (worker_id IS NULL))
);

CREATE TABLE login_attempts (
  username TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE idempotency_keys (
  key TEXT NOT NULL,
  scope TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (key, scope)
);

-- An editable example set of statutory lines. Versions are appended, never edited; the run uses the set in force on its last day.
CREATE TABLE statutory_sets (
  id INTEGER PRIMARY KEY,
  effective_from TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE statutory_lines (
  id INTEGER PRIMARY KEY,
  set_id INTEGER NOT NULL REFERENCES statutory_sets(id),
  position INTEGER NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  kind TEXT NOT NULL CHECK (kind IN ('percent','flat')),
  value INTEGER NOT NULL CHECK (value >= 0),
  min_gross_kes INTEGER NOT NULL DEFAULT 0 CHECK (min_gross_kes >= 0)
);

-- A roll: who was on site one day. One live roll per site and day; a flagged one is replaced by a new version.
CREATE TABLE muster_submissions (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  date TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  status TEXT NOT NULL CHECK (status IN ('submitted','confirmed','flagged')),
  submitted_by INTEGER NOT NULL REFERENCES users(id),
  submitted_at INTEGER NOT NULL,
  idem_key TEXT NOT NULL UNIQUE,
  decided_by INTEGER REFERENCES users(id),
  decided_at INTEGER,
  decision_note TEXT NOT NULL DEFAULT '' CHECK (length(decision_note) <= 300),
  UNIQUE (site_id, date, version),
  CHECK (decided_by IS NULL OR decided_by != submitted_by),
  CHECK ((status = 'submitted') = (decided_by IS NULL))
);
CREATE UNIQUE INDEX muster_one_live ON muster_submissions(site_id, date) WHERE status IN ('submitted','confirmed');
CREATE TRIGGER muster_decide_once BEFORE UPDATE ON muster_submissions
BEGIN
  SELECT RAISE(ABORT, 'a decided roll cannot change') WHERE OLD.status != 'submitted';
  SELECT RAISE(ABORT, 'a roll cannot be decided by the person who recorded it') WHERE NEW.decided_by IS OLD.submitted_by;
  SELECT RAISE(ABORT, 'only the decision can change') WHERE NEW.site_id != OLD.site_id OR NEW.date != OLD.date
    OR NEW.version != OLD.version OR NEW.submitted_by != OLD.submitted_by OR NEW.submitted_at != OLD.submitted_at OR NEW.idem_key != OLD.idem_key;
END;
CREATE TRIGGER muster_no_delete BEFORE DELETE ON muster_submissions BEGIN SELECT RAISE(ABORT, 'rolls cannot be deleted'); END;

CREATE TABLE attendance_entries (
  id INTEGER PRIMARY KEY,
  submission_id INTEGER NOT NULL REFERENCES muster_submissions(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  date TEXT NOT NULL,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  role_id INTEGER NOT NULL REFERENCES job_roles(id),
  status TEXT NOT NULL CHECK (status IN ('present','half','late','absent')),
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 0 AND 1080),
  rate_kes INTEGER NOT NULL CHECK (rate_kes BETWEEN 1 AND 100000),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 120),
  UNIQUE (submission_id, worker_id),
  CHECK ((status = 'absent') = (minutes = 0))
);
CREATE INDEX entries_worker_date ON attendance_entries(worker_id, date);
CREATE INDEX entries_site_date ON attendance_entries(site_id, date);
CREATE TRIGGER entries_one_live_per_day BEFORE INSERT ON attendance_entries
BEGIN
  SELECT RAISE(ABORT, 'worker is already on another live roll that day') WHERE EXISTS (
    SELECT 1 FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id
     WHERE e.worker_id = NEW.worker_id AND e.date = NEW.date AND e.submission_id != NEW.submission_id
       AND s.status IN ('submitted','confirmed'));
  SELECT RAISE(ABORT, 'entry does not match its roll') WHERE NOT EXISTS (
    SELECT 1 FROM muster_submissions s WHERE s.id = NEW.submission_id AND s.site_id = NEW.site_id AND s.date = NEW.date AND s.status = 'submitted');
END;

-- A correction to a confirmed day: a new entry with a reason, decided by someone other than the requester.
CREATE TABLE corrections (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES attendance_entries(id),
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  date TEXT NOT NULL,
  new_status TEXT NOT NULL CHECK (new_status IN ('present','half','late','absent')),
  new_minutes INTEGER NOT NULL CHECK (new_minutes BETWEEN 0 AND 1080),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  requested_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('requested','confirmed','rejected')),
  decided_by INTEGER REFERENCES users(id),
  decided_at INTEGER,
  decision_note TEXT NOT NULL DEFAULT '' CHECK (length(decision_note) <= 300),
  idem_key TEXT NOT NULL UNIQUE,
  CHECK (decided_by IS NULL OR decided_by != requested_by),
  CHECK ((state = 'requested') = (decided_by IS NULL))
);
CREATE UNIQUE INDEX corrections_one_open ON corrections(entry_id) WHERE state = 'requested';
CREATE TRIGGER corrections_need_confirmed_day BEFORE INSERT ON corrections
BEGIN
  SELECT RAISE(ABORT, 'only a confirmed day can be corrected') WHERE NOT EXISTS (
    SELECT 1 FROM attendance_entries e JOIN muster_submissions s ON s.id = e.submission_id
     WHERE e.id = NEW.entry_id AND s.status = 'confirmed' AND e.worker_id = NEW.worker_id AND e.date = NEW.date AND e.site_id = NEW.site_id);
END;
CREATE TRIGGER corrections_decide_once BEFORE UPDATE ON corrections
BEGIN
  SELECT RAISE(ABORT, 'a decided correction cannot change') WHERE OLD.state != 'requested';
  SELECT RAISE(ABORT, 'a correction cannot be decided by its requester') WHERE NEW.decided_by IS OLD.requested_by;
  SELECT RAISE(ABORT, 'only the decision can change') WHERE NEW.entry_id != OLD.entry_id OR NEW.new_status != OLD.new_status
    OR NEW.new_minutes != OLD.new_minutes OR NEW.reason != OLD.reason OR NEW.requested_by != OLD.requested_by OR NEW.requested_at != OLD.requested_at OR NEW.idem_key != OLD.idem_key;
END;
CREATE TRIGGER corrections_no_delete BEFORE DELETE ON corrections BEGIN SELECT RAISE(ABORT, 'corrections cannot be deleted'); END;

-- Money owed to (positive) or by (negative) a worker from an earlier week, carried into the next run.
CREATE TABLE adjustments (
  id INTEGER PRIMARY KEY,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes != 0 AND amount_kes BETWEEN -1000000 AND 1000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  source TEXT NOT NULL CHECK (source IN ('correction','dispute')),
  source_id INTEGER NOT NULL,
  entry_id INTEGER REFERENCES attendance_entries(id),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX adjustments_worker ON adjustments(worker_id);

CREATE TABLE advances (
  id INTEGER PRIMARY KEY,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 1000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  requested_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('requested','approved','rejected')),
  decided_by INTEGER REFERENCES users(id),
  decided_at INTEGER,
  decision_note TEXT NOT NULL DEFAULT '' CHECK (length(decision_note) <= 300),
  idem_key TEXT NOT NULL UNIQUE,
  CHECK (decided_by IS NULL OR decided_by != requested_by),
  CHECK ((state = 'requested') = (decided_by IS NULL))
);
CREATE INDEX advances_worker ON advances(worker_id);
CREATE TRIGGER advances_decide_once BEFORE UPDATE ON advances
BEGIN
  SELECT RAISE(ABORT, 'a decided advance cannot change') WHERE OLD.state != 'requested';
  SELECT RAISE(ABORT, 'an advance cannot be decided by its requester') WHERE NEW.decided_by IS OLD.requested_by;
  SELECT RAISE(ABORT, 'only the decision can change') WHERE NEW.worker_id != OLD.worker_id OR NEW.amount_kes != OLD.amount_kes
    OR NEW.reason != OLD.reason OR NEW.requested_by != OLD.requested_by OR NEW.requested_at != OLD.requested_at OR NEW.idem_key != OLD.idem_key;
END;
CREATE TRIGGER advances_no_delete BEFORE DELETE ON advances BEGIN SELECT RAISE(ABORT, 'advances cannot be deleted'); END;

CREATE TABLE deductions (
  id INTEGER PRIMARY KEY,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  kind TEXT NOT NULL CHECK (kind IN ('tool_loss','damage','other')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 1000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  proposed_by INTEGER NOT NULL REFERENCES users(id),
  proposed_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('proposed','approved','rejected')),
  decided_by INTEGER REFERENCES users(id),
  decided_at INTEGER,
  decision_note TEXT NOT NULL DEFAULT '' CHECK (length(decision_note) <= 300),
  idem_key TEXT NOT NULL UNIQUE,
  CHECK (decided_by IS NULL OR decided_by != proposed_by),
  CHECK ((state = 'proposed') = (decided_by IS NULL))
);
CREATE INDEX deductions_worker ON deductions(worker_id);
CREATE TRIGGER deductions_decide_once BEFORE UPDATE ON deductions
BEGIN
  SELECT RAISE(ABORT, 'a decided deduction cannot change') WHERE OLD.state != 'proposed';
  SELECT RAISE(ABORT, 'a deduction cannot be decided by its proposer') WHERE NEW.decided_by IS OLD.proposed_by;
  SELECT RAISE(ABORT, 'only the decision can change') WHERE NEW.worker_id != OLD.worker_id OR NEW.amount_kes != OLD.amount_kes
    OR NEW.kind != OLD.kind OR NEW.reason != OLD.reason OR NEW.proposed_by != OLD.proposed_by OR NEW.proposed_at != OLD.proposed_at OR NEW.idem_key != OLD.idem_key;
END;
CREATE TRIGGER deductions_no_delete BEFORE DELETE ON deductions BEGIN SELECT RAISE(ABORT, 'deductions cannot be deleted'); END;

-- Pay runs: per site and pay week. Prepared, then approved by a different person; superseded by a rebuild or reversed.
CREATE TABLE pay_runs (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular','reversal')),
  version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK (state IN ('prepared','approved','superseded','reversed','reversal')),
  supersedes_run_id INTEGER REFERENCES pay_runs(id),
  reverses_run_id INTEGER REFERENCES pay_runs(id),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  prepared_by INTEGER NOT NULL REFERENCES users(id),
  prepared_at INTEGER NOT NULL,
  approved_by INTEGER REFERENCES users(id),
  approved_at INTEGER,
  options TEXT NOT NULL DEFAULT '{}',
  rules TEXT NOT NULL DEFAULT '{}',
  gross_kes INTEGER NOT NULL CHECK (gross_kes >= 0),
  adjust_kes INTEGER NOT NULL CHECK (adjust_kes >= 0),
  deductions_kes INTEGER NOT NULL CHECK (deductions_kes >= 0),
  net_kes INTEGER NOT NULL,
  line_count INTEGER NOT NULL CHECK (line_count >= 0),
  idem_key TEXT NOT NULL UNIQUE,
  CHECK (approved_by IS NULL OR approved_by != prepared_by),
  CHECK (net_kes = gross_kes + adjust_kes - deductions_kes),
  CHECK ((kind = 'reversal') = (state = 'reversal')),
  CHECK ((kind = 'reversal') = (reverses_run_id IS NOT NULL)),
  CHECK (state != 'approved' OR approved_by IS NOT NULL)
);
CREATE INDEX pay_runs_site ON pay_runs(site_id, period_end);
CREATE UNIQUE INDEX pay_runs_one_live ON pay_runs(site_id, period_end) WHERE kind = 'regular' AND state IN ('prepared','approved');

CREATE TABLE pay_lines (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES pay_runs(id),
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  worker_no TEXT NOT NULL,
  first_name TEXT NOT NULL,
  role_name TEXT NOT NULL,
  regular_minutes INTEGER NOT NULL CHECK (regular_minutes >= 0),
  overtime_minutes INTEGER NOT NULL CHECK (overtime_minutes >= 0),
  gross_kes INTEGER NOT NULL CHECK (gross_kes >= 0),
  adjust_kes INTEGER NOT NULL CHECK (adjust_kes >= 0),
  deductions_kes INTEGER NOT NULL CHECK (deductions_kes >= 0),
  net_kes INTEGER NOT NULL,
  carried_kes INTEGER NOT NULL DEFAULT 0 CHECK (carried_kes >= 0),
  UNIQUE (run_id, worker_id),
  CHECK (net_kes = gross_kes + adjust_kes - deductions_kes)
);
CREATE INDEX pay_lines_worker ON pay_lines(worker_id);

CREATE TABLE pay_line_items (
  id INTEGER PRIMARY KEY,
  line_id INTEGER NOT NULL REFERENCES pay_lines(id),
  kind TEXT NOT NULL CHECK (kind IN ('base','overtime','adjustment_plus','adjustment_minus','advance_recovery','deduction','statutory')),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  ref_type TEXT CHECK (ref_type IN ('advance','deduction','adjustment')),
  ref_id INTEGER
);
CREATE INDEX pay_line_items_line ON pay_line_items(line_id);

CREATE TABLE pay_line_days (
  id INTEGER PRIMARY KEY,
  line_id INTEGER NOT NULL REFERENCES pay_lines(id),
  entry_id INTEGER NOT NULL REFERENCES attendance_entries(id),
  date TEXT NOT NULL,
  status TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  rate_kes INTEGER NOT NULL,
  base_kes INTEGER NOT NULL CHECK (base_kes >= 0),
  overtime_kes INTEGER NOT NULL CHECK (overtime_kes >= 0)
);
CREATE INDEX pay_line_days_line ON pay_line_days(line_id);

-- What a run has taken: a day (entry), an adjustment or a deduction. Nothing may be taken by two live runs.
CREATE TABLE run_claims (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES pay_runs(id),
  kind TEXT NOT NULL CHECK (kind IN ('day','adjustment','deduction')),
  ref_id INTEGER NOT NULL,
  UNIQUE (run_id, kind, ref_id)
);
CREATE INDEX run_claims_ref ON run_claims(kind, ref_id);
CREATE TRIGGER run_claims_once BEFORE INSERT ON run_claims
BEGIN
  SELECT RAISE(ABORT, 'already included in another live pay run') WHERE EXISTS (
    SELECT 1 FROM run_claims c JOIN pay_runs r ON r.id = c.run_id
     WHERE c.kind = NEW.kind AND c.ref_id = NEW.ref_id AND r.state IN ('prepared','approved'));
END;

CREATE TABLE advance_recoveries (
  id INTEGER PRIMARY KEY,
  advance_id INTEGER NOT NULL REFERENCES advances(id),
  run_id INTEGER NOT NULL REFERENCES pay_runs(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  UNIQUE (advance_id, run_id)
);
CREATE TRIGGER advance_recoveries_within BEFORE INSERT ON advance_recoveries
BEGIN
  SELECT RAISE(ABORT, 'recovery exceeds what is outstanding') WHERE NEW.amount_kes > (
    SELECT a.amount_kes - COALESCE((SELECT SUM(x.amount_kes) FROM advance_recoveries x JOIN pay_runs r ON r.id = x.run_id
      WHERE x.advance_id = a.id AND r.state IN ('prepared','approved')), 0) FROM advances a WHERE a.id = NEW.advance_id);
END;

CREATE TABLE run_exceptions (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES pay_runs(id),
  kind TEXT NOT NULL CHECK (kind IN ('negative_net','unconfirmed_day','duplicate_day','advance_carried')),
  severity TEXT NOT NULL CHECK (severity IN ('blocking','info')),
  worker_id INTEGER REFERENCES workers(id),
  date TEXT,
  amount_kes INTEGER,
  detail TEXT NOT NULL CHECK (length(detail) <= 300),
  ref_type TEXT CHECK (ref_type IN ('deduction','adjustment','submission')),
  ref_id INTEGER
);
CREATE INDEX run_exceptions_run ON run_exceptions(run_id);

CREATE TRIGGER pay_lines_within_run AFTER INSERT ON pay_lines
BEGIN
  SELECT RAISE(ABORT, 'lines exceed the run total') WHERE
    (SELECT SUM(gross_kes) FROM pay_lines WHERE run_id = NEW.run_id) > (SELECT gross_kes FROM pay_runs WHERE id = NEW.run_id)
 OR (SELECT SUM(deductions_kes) FROM pay_lines WHERE run_id = NEW.run_id) > (SELECT deductions_kes FROM pay_runs WHERE id = NEW.run_id)
 OR (SELECT SUM(adjust_kes) FROM pay_lines WHERE run_id = NEW.run_id) > (SELECT adjust_kes FROM pay_runs WHERE id = NEW.run_id);
END;

CREATE TRIGGER runs_transition BEFORE UPDATE ON pay_runs
BEGIN
  SELECT RAISE(ABORT, 'a run in this state cannot change') WHERE OLD.state NOT IN ('prepared','approved');
  SELECT RAISE(ABORT, 'illegal pay run state change') WHERE NOT (
    (OLD.state = 'prepared' AND NEW.state IN ('approved','superseded')) OR (OLD.state = 'approved' AND NEW.state = 'reversed'));
  SELECT RAISE(ABORT, 'a frozen run cannot be edited') WHERE NEW.site_id != OLD.site_id OR NEW.period_start != OLD.period_start
    OR NEW.period_end != OLD.period_end OR NEW.kind != OLD.kind OR NEW.version != OLD.version OR NEW.prepared_by != OLD.prepared_by
    OR NEW.prepared_at != OLD.prepared_at OR NEW.gross_kes != OLD.gross_kes OR NEW.adjust_kes != OLD.adjust_kes
    OR NEW.deductions_kes != OLD.deductions_kes OR NEW.net_kes != OLD.net_kes OR NEW.line_count != OLD.line_count
    OR NEW.options != OLD.options OR NEW.rules != OLD.rules OR NEW.idem_key != OLD.idem_key
    OR NEW.supersedes_run_id IS NOT OLD.supersedes_run_id OR NEW.reverses_run_id IS NOT OLD.reverses_run_id;
  SELECT RAISE(ABORT, 'a run cannot be approved by the person who prepared it') WHERE NEW.state = 'approved' AND NEW.approved_by IS OLD.prepared_by;
  SELECT RAISE(ABORT, 'a run cannot be approved with open exceptions') WHERE NEW.state = 'approved'
    AND EXISTS (SELECT 1 FROM run_exceptions WHERE run_id = OLD.id AND severity = 'blocking');
  SELECT RAISE(ABORT, 'a run with a paid line cannot be reversed') WHERE NEW.state = 'reversed'
    AND EXISTS (SELECT 1 FROM payout_attempts a JOIN payouts p ON p.id = a.payout_id WHERE p.run_id = OLD.id AND a.outcome = 'paid');
END;
CREATE TRIGGER runs_no_delete BEFORE DELETE ON pay_runs BEGIN SELECT RAISE(ABORT, 'pay runs cannot be deleted'); END;

CREATE TABLE payslips (
  id INTEGER PRIMARY KEY,
  payslip_no TEXT NOT NULL UNIQUE,
  run_id INTEGER NOT NULL REFERENCES pay_runs(id),
  line_id INTEGER NOT NULL UNIQUE REFERENCES pay_lines(id),
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX payslips_worker ON payslips(worker_id);
CREATE TRIGGER payslips_need_approved_run BEFORE INSERT ON payslips
BEGIN
  SELECT RAISE(ABORT, 'a payslip needs an approved run') WHERE NOT EXISTS (SELECT 1 FROM pay_runs WHERE id = NEW.run_id AND state = 'approved');
END;

CREATE TABLE acknowledgements (
  id INTEGER PRIMARY KEY,
  payslip_id INTEGER NOT NULL UNIQUE REFERENCES payslips(id),
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  at INTEGER NOT NULL
);

CREATE TABLE payouts (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES pay_runs(id),
  line_id INTEGER NOT NULL UNIQUE REFERENCES pay_lines(id),
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  phone_masked TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX payouts_run ON payouts(run_id);
CREATE TRIGGER payouts_equal_net BEFORE INSERT ON payouts
BEGIN
  SELECT RAISE(ABORT, 'a payout must equal a positive net of an approved run') WHERE NOT EXISTS (
    SELECT 1 FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id
     WHERE l.id = NEW.line_id AND l.run_id = NEW.run_id AND r.state = 'approved' AND l.net_kes = NEW.amount_kes AND l.net_kes > 0);
END;

-- Every try at paying a line, simulated. A line can be paid at most once; a rejected line waits for a person.
CREATE TABLE payout_attempts (
  id INTEGER PRIMARY KEY,
  payout_id INTEGER NOT NULL REFERENCES payouts(id),
  attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
  outcome TEXT NOT NULL CHECK (outcome IN ('paid','rejected')),
  reason_code TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  sim_ref TEXT NOT NULL DEFAULT '',
  phone_masked TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  by_user INTEGER REFERENCES users(id),
  UNIQUE (payout_id, attempt_no)
);
CREATE UNIQUE INDEX payout_attempts_one_paid ON payout_attempts(payout_id) WHERE outcome = 'paid';
CREATE TRIGGER payout_attempts_need_approved BEFORE INSERT ON payout_attempts
BEGIN
  SELECT RAISE(ABORT, 'only an approved run can be paid') WHERE NOT EXISTS (
    SELECT 1 FROM payouts p JOIN pay_runs r ON r.id = p.run_id WHERE p.id = NEW.payout_id AND r.state = 'approved');
END;

CREATE TABLE disputes (
  id INTEGER PRIMARY KEY,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  payslip_id INTEGER REFERENCES payslips(id),
  date TEXT,
  message TEXT NOT NULL CHECK (length(message) BETWEEN 3 AND 400),
  state TEXT NOT NULL CHECK (state IN ('open','upheld','declined')),
  resolution_note TEXT NOT NULL DEFAULT '' CHECK (length(resolution_note) <= 300),
  adjustment_id INTEGER REFERENCES adjustments(id),
  resolved_by INTEGER REFERENCES users(id),
  resolved_at INTEGER,
  created_at INTEGER NOT NULL,
  idem_key TEXT NOT NULL UNIQUE,
  CHECK ((state = 'open') = (resolved_by IS NULL)),
  CHECK (payslip_id IS NOT NULL OR date IS NOT NULL)
);
CREATE INDEX disputes_worker ON disputes(worker_id);
CREATE TRIGGER disputes_resolve_once BEFORE UPDATE ON disputes
BEGIN
  SELECT RAISE(ABORT, 'a resolved dispute cannot change') WHERE OLD.state != 'open';
  SELECT RAISE(ABORT, 'only the resolution can change') WHERE NEW.worker_id != OLD.worker_id OR NEW.message != OLD.message
    OR NEW.payslip_id IS NOT OLD.payslip_id OR NEW.date IS NOT OLD.date OR NEW.created_at != OLD.created_at OR NEW.idem_key != OLD.idem_key;
END;
CREATE TRIGGER disputes_no_delete BEFORE DELETE ON disputes BEGIN SELECT RAISE(ABORT, 'disputes cannot be deleted'); END;

-- A person decides whether two workers are the same person. It never merges anything.
CREATE TABLE duplicate_reviews (
  id INTEGER PRIMARY KEY,
  worker_a INTEGER NOT NULL REFERENCES workers(id),
  worker_b INTEGER NOT NULL REFERENCES workers(id),
  decision TEXT NOT NULL CHECK (decision IN ('same_person','different_people')),
  retired_worker_id INTEGER REFERENCES workers(id),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  decided_by INTEGER NOT NULL REFERENCES users(id),
  at INTEGER NOT NULL,
  UNIQUE (worker_a, worker_b),
  CHECK (worker_a < worker_b)
);

CREATE TABLE journal_entries (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  biz_date TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  created_by INTEGER
);
CREATE TABLE journal_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  account TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('D','C')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  worker_id INTEGER,
  site_id INTEGER
);
CREATE INDEX journal_lines_entry ON journal_lines(entry_id);
CREATE TRIGGER journal_lines_within_total AFTER INSERT ON journal_lines
BEGIN
  SELECT RAISE(ABORT, 'journal side exceeds the entry total') WHERE
    (SELECT SUM(amount_kes) FROM journal_lines WHERE entry_id = NEW.entry_id AND side = NEW.side)
      > (SELECT total_kes FROM journal_entries WHERE id = NEW.entry_id);
END;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_id INTEGER,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  request_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_action ON audit_log(action, id);
`;

const appendOnlyTriggers = (): string =>
  APPEND_ONLY_TABLES.map(
    (t) => `
CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`,
  ).join('\n');

/** Bump when the schema changes; the browser demo keeps its saved database only for the same version. */
export const SCHEMA_VERSION = 1;

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  if (current >= SCHEMA_VERSION) return;
  db.exec('BEGIN');
  try {
    if (current < 1) {
      db.exec(MIGRATION_1);
      db.exec(appendOnlyTriggers());
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
