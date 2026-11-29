# Decisions

Short records of the choices that shaped the project: the context, the options, what I chose, and what follows from
it. Numbers refer to nothing else; they are only so other documents can point here.

## ADR 1: Real server code running in the browser (Pattern A)

**Context.** The demo has to work for a reviewer with no installation and no hosting cost, and it has to be honest:
a pay system whose "server" is a mock proves nothing.

**Options.** (a) A static mock with canned data. (b) A Cloudflare Worker with D1 shared between visitors. (c) The real
server code (Hono routes, domain services, SQL) running in the page, with SQLite compiled to WebAssembly (`sql.js`),
the database file kept in IndexedDB, and `fetch('/api/*')` answered inside the page.

**Decision.** (c). The files in `server/` and `shared/` are the files a Node or Worker deployment would run; the
browser build swaps only the database driver (`server/db/sqljs.ts`) and the transport (`web/src/runtime/transport.ts`).
The same tests run on Node's SQLite and on `sql.js` (`npm run test:sqljs`).

**Consequences.** State is per visitor and has a **Reset demo** control. There is no real network boundary, so the
session cookie is held by the page (`web/src/runtime/cookies.ts`) and is readable by scripts: a demo-only trade-off,
stated in `docs/THREATS.md`. Multi-device behaviour (a foreman's phone and a manager's laptop seeing the same roll) is
**not** demonstrated; that needs Pattern B.

## ADR 2: Integers everywhere, one rounding rule

**Context.** Pay disputes are about shillings. A float anywhere is a future dispute.

**Decision.** Money is whole shillings (`number`, checked with `Number.isSafeInteger`). Durations are whole minutes. The
overtime multiplier is basis points. A division happens only in `roundDiv` (half up) and only where a component of
pay is produced: base pay for a day, overtime pay for a day, one statutory line. A week is the sum of those integers,
so rounding cannot accumulate and the parts always add up to the whole. Input is whole shillings with no cents
(`parseKes`); the API refuses `500.5` (`tests/http.test.ts`).

**Consequences.** A day of 1 minute on KES 700 pays KES 1, and 239 minutes on KES 1 pays nothing: that is the rule, and
`tests/pay.test.ts` pins it, including that the result is always within half a shilling of the exact figure.

## ADR 3: The pay computation is a pure function, tested before the screens

`shared/pay.ts` has no clock, no database and no I/O: `dayPay`, `computeLine`, `periodFor`, `minutesFor`. The property
tests (net equals gross plus adjustments minus deductions; overtime only above the threshold; a half day never earns
overtime; advance recovery never exceeds its cap and never makes a net negative; the order of days does not matter)
were written first and run in about 50 ms. The server calls the same function when it prepares a run, and the
worker's "this week so far" estimate uses `dayPay` too, so the screen and the run cannot drift apart.

## ADR 4: Two-person rules are enforced three times

**Context.** "The person who writes the list also hands over the money" is the failure the product exists to prevent.
A check only in the UI is decoration; a check only in the service layer disappears the first time someone writes a
script against the database.

**Decision.** Each rule is checked (1) by the route's role check, (2) by the domain function against identities
(`decided_by` must differ from `submitted_by`, `requested_by`, `proposed_by`, `prepared_by`) and (3) by the database:
a `CHECK` on the row and a `BEFORE UPDATE` trigger that also allows exactly one transition. The decision columns live on
the record itself (`muster_submissions.decided_by`, `pay_runs.approved_by`) instead of in a separate approvals table, so a
decision cannot exist without its subject and cannot be repeated.

**Consequences.** The role of the second person is not enough: a manager who recorded a roll cannot confirm it, and
two managers can (`tests/muster.test.ts`, `tests/runs.test.ts`). Every rule has a test that goes around the service
layer and shows the database refusing.

## ADR 5: A frozen run is never edited: supersede, reverse, or adjust

**Context.** A pay run is the thing a worker is told they will receive. Editing it after approval is how money goes
missing.

**Decision.** A run per **site and pay week**. States: `prepared`, `approved`, `superseded`, `reversed`, plus a
`reversal` row. Lines, items and days are append-only. A prepared run with a problem is **rebuilt** (the old one is
superseded, a new one is prepared with the change recorded in its `options`). A mistake in an approved run is
**reversed** by a new reversal run, but only before any payout line has been paid and only while no later correction
refers to its days. After a payment, the correction travels as an **adjustment** in the next run.

Nothing may be in two live runs: `run_claims` has a trigger that refuses a second live claim on the same day,
adjustment or deduction. The "live" test looks at the run's state, so superseding or reversing releases the claim without
deleting a row.

**Consequences.** A run can be prepared the same day the week ends, but not before. Reversal is deliberately
restricted; the cost is that a manager with a paid run and a real mistake has to carry a correction forward, which
is what a payroll clerk would do on paper. The property test in `tests/runs.test.ts` prepares, approves and pays out random
weeks and then re-derives the books.

## ADR 6: Corrections and disputes are new rows, never edits

A confirmed day is locked. A correction is a row with a reason, decided by someone other than the requester. The
effective day is the entry with the latest confirmed correction laid over it (`effectiveDays`). If the day is already in
an approved run, confirming the correction creates an adjustment equal to the new pay minus what was owed so far; if
the run is only prepared, the run becomes stale and approval is refused until it is rebuilt. A dispute raised by a
worker never touches a record: upholding it creates an adjustment, declining it stores a note the worker can read.

## ADR 7: Exceptions block approval; absent-only workers get no line

A negative net, an unconfirmed day or a worker twice on one day is a **blocking exception** stored with the run. The
trigger on `pay_runs` refuses to approve a run that has one. The accountant resolves by deferring a deduction or leaving
a day out, which rebuilds the run. Advance recovery is capped (default 50 % of what is left) so an advance never leaves a
worker with nothing; the remainder is carried and shown as an information line, not a blocker.

A worker who was only ever marked absent has nothing to pay or take off, so they get no line and no payslip, but their
days are still claimed by the run. The property test found the first version of this: an all-absent week made a run
with total zero and approval failed inside the journal. The run now refuses to be made when nothing is payable and
says why (`regression:` tests in `tests/runs.test.ts`).

## ADR 8: Worker sign-in is a weak factor, on purpose, with a small blast radius

The brief asks for a worker to sign in with their worker number and phone. A phone number is not secret, so this is
**authentication in name only**. I kept it and limited what it can open: only the worker's own days, advances and payslips
(no ID number, no bank detail, no phone number beyond a mask), five wrong tries lock the worker number with back-off, a
wrong number and an unknown worker look identical, and nothing can be changed except "I received this" and a dispute
(a request). A real deployment should add a PIN the worker chooses, delivered out of band. Not built; stated as a
risk in `docs/PRODUCT.md` (R1) and `docs/THREATS.md`.

## ADR 9: The database engine is loaded after the visitor starts to sign in

**Context.** The sibling project that shares this pattern shipped a first load of 435 KB because SQLite's WebAssembly
file (about 340 KB gzip) came with the first screen. Rule 12 of the quality bar asks for that engine to be loaded lazily.

**Decision.** The first screen is the sign-in page: `index.html`, one small script, one stylesheet. The screens
(`web/src/pages/`), the server code, the seed and `sql.js` are separate chunks imported with `import()` when the visitor
first touches the sign-in form, or at once when a session is being resumed. `scripts/budget.mjs` measures the first
load and the lazy part separately and fails the build if the first load exceeds 150 KB of JavaScript or 300 KB in total.

**Consequences.** Signing in costs one 400 KB fetch the first time (cached after that). On a very slow connection the
visitor waits after tapping Sign in; the page says it is preparing the demo. The measured figures are in
`docs/ACCEPTANCE.md` (rows F1 and D7).

## ADR 10: The payout is simulated, there is no gateway call, and that is a deviation

The owner's gateway collects by prompt; it cannot pay out. There is no live payout and the project does not pretend
there is. `server/payout/simulator.ts` decides deterministically what a bulk payment might answer (a number ending 000
is "not registered", an amount over KES 150,000 is "over the limit") so the exceptions queue can be shown. Every payout
screen says "simulated". The optional advance repayment by M-Pesa prompt is **not built**; repayment happens through
the pay run. No code in this repository calls a payment gateway, and the content security policy allows no other
origin (`connect-src 'self'`). Recorded as a deviation from section 9 of the quality bar in `docs/ACCEPTANCE.md`.

## ADR 11: Offline muster is a draft plus an outbox, and the demo pretends the server is far away

**Context.** A foreman marks a roll outdoors with no signal. Losing a roll or recording it twice are both failures.

**Decision.** Marks are saved as a draft in `localStorage` on every tap. Submitting writes the roll to an **outbox with its
idempotency key before the first attempt** (`web/src/lib/draft.ts`), then tries to send it. A dropped connection leaves
it in the outbox, shown as "Saved on this phone, not yet submitted", and it is sent when the browser reports it is online
or the page becomes visible again. The server treats the same key as the same roll (`tests/http.test.ts`). A rejection
(for example a worker already on another site's roll) takes the roll out of the outbox and says why; it is not retried
blindly. The last roster seen for a site and day is cached, so a roll can be marked with no signal if it was opened once.

**Why the switch.** In this demo the "server" is inside the page, so a real network drop would not stop anything. The page
behaves as if the server were remote whenever the browser is offline or **Pretend there is no signal** (in the demo
details) is on, so the offline path can be shown and tested. This is a model of the behaviour, not a measurement of a real
network.

## ADR 12: Phone numbers are a keyed hash plus a mask

A worker's number is stored as an HMAC (`phone_hash`, keyed with a secret that is random per demo database) for
matching and sign-in, and as a mask (`2547****678`) for display. No full number is stored or shown. The consequence is
honest and visible: **the payout file holds only masked numbers**, so it demonstrates the layout and cannot be used to pay
anyone. A real payout file needs full numbers, encrypted at rest and handled under the employer's data-protection
duties; that is out of scope and said so on the screen that offers the download.

## ADR 13: The statutory table is an editable, versioned example

Rates and thresholds change. The table (`statutory_sets`, `statutory_lines`) is an invented example set, labelled
"illustrative, not current law" wherever it appears. The owner edits it by saving a **new version** with an effective
date; a run uses the version in force on its last day and copies it into the run, so an old payslip can always be
explained. Sanity limits apply (no line over 25 %, all percentage lines together at most 40 %).

## ADR 14: A small double-entry journal

Accounts: cash and bank (simulated), advances to workers, wages payable, statutory deductions payable, other recoveries,
labour cost. Posted: an advance approval; a run approval (labour cost against wages payable, statutory, advance recovery
and other recoveries); each simulated payout; and the exact opposite of a run approval when it is reversed. `verifyBooks`
recomputes eleven invariants from the rows (`tests/books.test.ts` also tampers with a copy and shows they fail).

## ADR 15: Hand-built DOM, no framework, copy in one module

The screens are small functions that build DOM with `h()`; nothing is turned into markup (`innerHTML` is a lint error).
That removes a class of injection bugs and keeps the first load tiny. All copy is in `web/src/strings/`, so Kiswahili can be
added without touching a screen. The trade-off is more code per screen than a framework would need and no component
library: tables, forms and dialogs are in `web/src/lib/components.ts`.

## ADR 16: Time

Instants are UTC milliseconds; business days are Nairobi calendar dates (`YYYY-MM-DD`); there is no daylight saving. The
domain functions take `now` as a parameter, tests set a fixed clock, and the only reader of `Date.now` is the boundary
(`server/app.ts` default, the runtime). The demo seed is built relative to "today", and `tests/seed.test.ts` runs the
whole guided path starting on every day of the week.

## What I would change with more time

1. **A real second device.** Pattern B (a Worker with D1) so a foreman's roll appears on the manager's phone, with
   the same `server/` code. The offline outbox is already shaped for it.
2. **A chosen PIN for workers** instead of number plus phone, and a real way to reach a worker who changed number.
3. **Encrypted full phone numbers** and a payout adapter for a real bulk payment product, with the rejected-line queue
   fed by real answers.
4. **Two-person rule on rate and rule changes.** Today the employer alone changes a daily rate or the advance limit,
   audited but not countersigned.
5. **Statutory rates from a maintained source** instead of an editable example, and the filing outputs, which are out of
   scope here.
6. **Per-site run preparation permissions.** An accountant sees every site; a company with sites in different hands
   would want scope on the accountant role as it exists for foremen.
7. **Kiswahili** copy and a screen-reader pass with real users.
8. **Reversal after payment** as a first-class flow (a recovery plan) instead of "carry it in the next run".
