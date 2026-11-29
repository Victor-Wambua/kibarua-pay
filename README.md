# Kibarua Pay

Casual-worker pay: a foreman marks who worked, a second person confirms it, the system works out each worker's pay, a
different person approves the pay run, and every worker gets a payslip they can read on a phone. **The payout is
simulated: no money moves.**

**[Live demo](https://victor-wambua.github.io/kibarua-pay/) | [Source](https://github.com/Victor-Wambua/kibarua-pay) | [Case study](docs/CASE-STUDY.md)**
· [Product](docs/PRODUCT.md) · [Decisions](docs/DECISIONS.md) · [Threat model](docs/THREATS.md) · [Acceptance](docs/ACCEPTANCE.md) · [UX review](docs/UX-REVIEW.md)

| Muster roll, 390 px                                                                                  | Pay run, 390 px                                                      | Payslip, 390 px                                      | Manager overview, 1440 px (dark)                                                      |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------- |
| ![The muster roll at 390 px: workers with a status chip each](docs/screenshots/muster-390-light.png) | ![A pay run with its exceptions](docs/screenshots/run-390-light.png) | ![A payslip](docs/screenshots/payslip-390-light.png) | ![The manager's overview in the dark theme](docs/screenshots/dashboard-1440-dark.png) |

Every screen at nine widths in light and dark is in [`docs/screenshots/`](docs/screenshots/).

## What it is, and who it is for

"Kibarua" is Swahili for casual work. Construction sites, farms and small factories pay casual workers by the day, usually
in cash on Friday or by a manager's M-Pesa transfers. Attendance is in a notebook, workers dispute days, advances are
forgotten, deductions are guessed, the same worker appears twice under two spellings, and the person who writes the list
also hands over the money. This is a small pay system that closes those gaps:

- **Foreman** marks the day's muster on a phone, with or without a signal. Nothing is lost and nothing is recorded twice.
- **Site manager** confirms or flags each day. The person who recorded a roll cannot confirm it.
- **Accountant** prepares a weekly pay run per site and sees what blocks it. **A different person approves it.**
- **Worker** signs in with a worker number and phone, sees their own days, advances and payslip, says "I received this",
  or says "this is wrong" without being able to change anything.
- **Employer** reads labour cost per site and week. **Auditor** reads everything and runs the ghost-worker and duplicate checks.

Everything in the demo is invented, runs in your browser and is saved only there. **Reset demo** restores the start. The
statutory deduction lines are an editable example set and are labelled **illustrative, not current law**. It is not legal,
tax or payroll advice; confirm with a professional. Read [the product definition](docs/PRODUCT.md) for the problem, users,
flows, non-goals and the assumptions nobody has validated.

## How it works

The demo is **Pattern A**: the real server code (Hono routes, domain services, SQL) running in the page. SQLite is
compiled to WebAssembly, the database file is kept in IndexedDB, and `fetch('/api/*')` is answered inside the page. The
same files in `server/` and `shared/` are what a Node or Worker deployment would run.

```
 phone / laptop browser (one visitor, nothing leaves the page)
 ┌──────────────────────────────────────────────────────────────────────────────┐
 │  screens (web/src/pages)  ── fetch('/api/…') ──►  transport.ts                │
 │   h() DOM, strings module                          │                          │
 │   muster draft + outbox (localStorage)             ▼                          │
 │                                              Hono app (server/app.ts)         │
 │                                               routes: role check, CSRF,        │
 │                                               idempotency key, validation      │
 │                                                      │                        │
 │                                                      ▼                        │
 │   shared/pay.ts  ◄──── pure ────  domain services (server/domain/*)           │
 │   (pay computation)               muster · charges · runs · payouts ·         │
 │                                    payslips · review · reports                │
 │                                                      │                        │
 │                                                      ▼                        │
 │            SQLite (sql.js, WebAssembly) — append-only tables, triggers,       │
 │            CHECKs — database file saved in IndexedDB                          │
 │                                                                              │
 │   payout simulator (server/payout/simulator.ts): decides, sends nothing       │
 └──────────────────────────────────────────────────────────────────────────────┘
   the only network host is this site; no gateway, no CDN, no analytics
```

The main flow:

1. **Muster.** The foreman taps _Everyone present_ and changes the exceptions (half day, late with hours, absent). Submitting
   stores the roll in an outbox with its idempotency key, then sends it. With no signal it stays "not yet submitted" on the
   phone and is sent once when the signal returns.
2. **Two-person check.** The manager confirms (the day locks) or flags (back to the foreman with a reason). A correction after
   that is a new entry with a reason, decided by someone other than the requester.
3. **Pay run** per site and week. `shared/pay.ts` works out every worker: days at the daily rate for the hours worked,
   overtime above a standard day, statutory example lines, approved deductions, advance recovery (capped so no one is left
   with nothing). Exceptions (a negative net, an unconfirmed day, a worker twice on one day) **block approval**.
4. **Approval** by a different person freezes the run, creates payslips and the payout list, and posts to the journal. A frozen
   run is never edited: it is reversed (before any payout) or corrected by an adjustment in the next run.
5. **Payout (simulated).** Lines are marked "paid (simulated)"; a number the simulator treats as unregistered is rejected and
   waits in a queue until someone fixes it and retries. No gateway is called.
6. **Payslip.** Printable on A5, shareable as a summary, with every deduction and its reason.

## Run it

```bash
npm ci
npm run dev          # http://localhost:5405
npm run build && npm run preview   # the built site at http://localhost:4405
```

Node 22.13 or newer. The demo sign-in page lists the accounts; every staff account uses the PIN `246810`, and a worker
signs in with a worker number (for example `W1004`) and the phone number listed there.

## Tests

```bash
npm run check             # prettier, eslint, tsc, unit and integration tests
npm run test:sqljs        # the same tests on the browser's SQLite build
npm run test:coverage:enforce   # fails under 90 % lines or branches
npm run test:e2e          # Playwright: Chromium, plus Firefox and WebKit for the core flows
npm run screenshots       # regenerate docs/screenshots (light and dark, every width)
npm run lighthouse        # mobile Lighthouse against the preview, or LH_URL=… for the live site
npm run measure           # throttled timing and bundle sizes
npm run contrast          # computed contrast for every colour pair, both themes
npm run budget            # first-load and lazy sizes; fails over budget
```

## What is verified, and what is not

The full table with evidence is [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md). In short:

| Claim                                                                                                        | Evidence                                                                         | Label                                                     |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 190 unit, integration and property tests pass on Node's SQLite and on the browser's SQLite build (`sql.js`)  | `npm test`, `npm run test:sqljs`                                                 | verified by script                                        |
| Domain coverage 99.2 % lines, 91.6 % branches (gate: 90 %)                                                   | [`docs/measurements/COVERAGE.txt`](docs/measurements/COVERAGE.txt)               | verified by script                                        |
| 39 browser tests in Chromium; the guided path also in Firefox and WebKit                                     | `npm run test:e2e`, CI                                                           | verified by script                                        |
| axe: 108 scans (every screen, 320 and 1440 px, light and dark), 0 violations                                 | [`docs/measurements/axe.json`](docs/measurements/axe.json)                       | verified by script                                        |
| First load 34 KB gzip (JavaScript 23 KB); the engine and server code (about 420 KB) load when sign-in starts | [`docs/measurements/budget.json`](docs/measurements/budget.json)                 | verified by script                                        |
| Lighthouse mobile 100 / 100 / 100 / 100 on the local build                                                   | [`docs/measurements/lighthouse-local.md`](docs/measurements/lighthouse-local.md) | lab, scripted                                             |
| The layout, the flows and the screenshots at 320, 360, 390, 412, 768, 1024, 1280, 1440, 1920                 | [`docs/screenshots/`](docs/screenshots/)                                         | viewed in a real browser by the builder (emulated widths) |
| A physical phone, tablet or screen reader                                                                    | not run                                                                          | **not verified**                                          |
| The lead's independent browser pass                                                                          | pending                                                                          | **not verified**                                          |
| A real payout                                                                                                | does not exist                                                                   | **deviation**, not met                                    |

## Failure modes

What each does, and the test that shows it.

| Failure                                                                             | What happens                                                                                                                        | Test                                         |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| The network drops while the foreman submits                                         | The roll is already in the outbox with its key; it stays "not yet submitted" on the phone and is sent when the signal returns, once | `e2e/muster.spec.ts`, `tests/http.test.ts`   |
| The same roll is sent twice (a retry, a reload, two tabs)                           | The second is recognised by its key and records nothing                                                                             | `tests/muster.test.ts`, `tests/http.test.ts` |
| The browser reloads mid-roll                                                        | The draft and any queued roll are in `localStorage` and come back                                                                   | `e2e/muster.spec.ts`                         |
| Two people act on one thing at once (two managers confirm; two accountants prepare) | One wins; the other gets a 409 with a plain reason                                                                                  | `tests/http.test.ts`                         |
| A worker is marked on two sites on one day                                          | The second roll is refused naming the other site; a trigger refuses it even without the service                                     | `tests/muster.test.ts`                       |
| A duplicate worker (same phone, similar name)                                       | Suggested in a review queue; a person decides; nothing is merged                                                                    | `tests/review.test.ts`                       |
| A day is confirmed twice                                                            | The second is refused                                                                                                               | `tests/muster.test.ts`                       |
| An advance is larger than the pay owed                                              | Recovery is capped at half of what is left; the rest is carried and shown                                                           | `tests/charges.test.ts`                      |
| An advance is over the limit                                                        | Refused at request and again at approval                                                                                            | `tests/charges.test.ts`                      |
| A run is approved by its preparer                                                   | Refused by the route, the service and the database                                                                                  | `tests/runs.test.ts`                         |
| A pay line would be negative                                                        | A blocking exception; never in the payout list                                                                                      | `tests/runs.test.ts`                         |
| A correction arrives after a run is frozen                                          | It becomes an adjustment in the next run; the frozen run is untouched                                                               | `tests/runs.test.ts`                         |
| A payout line is rejected                                                           | It waits in the exceptions queue; fix the number, retry; never paid twice                                                           | `tests/payouts.test.ts`                      |
| A gateway is slow, a callback never comes, arrives twice or late                    | Not applicable: there is no gateway and no callback                                                                                 | `connect-src 'self'`                         |
| Storage is full or blocked                                                          | The demo falls back to memory and says so; a roll that cannot be stored on the phone is not submitted                               | `web/src/runtime/runtime.ts`                 |
| The clock is wrong                                                                  | A roll cannot be for a future day or more than 14 days back; times are Nairobi time                                                 | `tests/muster.test.ts`                       |
| A service worker serves an old build                                                | A "new version is ready, reload" bar appears                                                                                        | `tests/swUpdate.test.ts`                     |

## Limits and non-goals

No real payout (and no gateway call). No statutory returns, filings or tax advice, and the statutory table is an invented
example. No ID numbers, photos, bank details, biometrics, GPS or SMS. No legal advice on casual employment. State is per
visitor and in the browser, so a second device does not see the first. The payout file holds masked numbers only, so it
shows the layout and cannot pay anyone. See [docs/PRODUCT.md](docs/PRODUCT.md) and [docs/DECISIONS.md](docs/DECISIONS.md).

## Roadmap

Pattern B (a Worker with D1) so two devices share state; a worker-chosen PIN; a worker data export and deletion path;
Kiswahili copy; a real bulk-payout adapter behind the simulator's interface; a two-person rule on rate changes. The
longer list is in [docs/DECISIONS.md](docs/DECISIONS.md).

## Licence

[MIT](LICENSE). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md).
