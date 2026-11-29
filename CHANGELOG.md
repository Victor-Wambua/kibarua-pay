# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-11-30

First release: a working demo and the server code behind it.

### Added

- A pure pay computation: daily rate for the hours worked, half days, late arrivals, overtime above a standard day with a
  configurable multiplier, one rounding rule, statutory example lines labelled illustrative, advance recovery capped so a
  worker is never left with nothing.
- A muster roll for the foreman that works with no signal (a draft kept on the phone, an outbox with an idempotency key),
  a second person to confirm each day, flagging with a reason, corrections that are new entries, and a worker who is
  refused if already on another site's roll.
- Advances with a limit and a second approver; deductions with a reason and a second approver.
- Pay runs per site and week: exceptions (negative net, unconfirmed day, a worker twice on one day) block approval; the
  accountant prepares and a different person approves; frozen runs are superseded, reversed (before any payout) or
  corrected by an adjustment in the next run.
- A simulated payout with a rejected-line queue, a retry after fixing a number, and a payout file in a generic layout
  (masked numbers only). No money moves and no gateway is called.
- Payslips (A5, printable), "I received this", disputes that become adjustments and never edit history.
- Roles: employer, foreman, manager, accountant, auditor, worker; enforced on every route, in the domain code and by the
  database. A duplicate-worker queue and a ghost-worker check that only suggest.
- An append-only journal and audit log, a books check, a dashboard, and a Reset demo control.
- The demo runs the real server code in the browser (Hono and SQLite as WebAssembly), as an installable offline app.

### Known missing

- A real payout, and the optional advance repayment by M-Pesa prompt (out of scope).
- A real second device: state is per visitor, in the browser.
- A worker-chosen PIN, a deletion and export path for a worker, Kiswahili copy, and checks with a screen reader on a device.
