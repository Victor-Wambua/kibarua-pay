# Case study: Kibarua Pay

A pay system for casual workers, built to answer one question: **what would it take for the person who writes the list
never to be the person who hands over the money?** The payout is simulated; everything before it is real code.

## The problem

A foreman on a building site keeps attendance in a notebook. On Friday the manager works out pay from it, by hand, and
pays in cash or from their own phone. Everyone in that chain can be honest and the system still loses: a day is disputed
and nobody can show anything, an advance is forgotten, a deduction is guessed, a worker appears under two spellings and
is paid twice, and the only control is that the manager trusts the foreman. See [PRODUCT.md](PRODUCT.md) for the people, the
flows and the assumptions that nobody has yet validated.

## Constraints

- No real money, no real personal data, and no way to test a real payout: the owner's gateway collects by prompt and
  cannot pay out. So the payout had to be a simulation that is **labelled everywhere** and models failure honestly.
- A demo that needs no hosting and no installation, per visitor, that survives a reload and has a reset button.
- A foreman outdoors with a cheap phone and patchy signal: a 30-person roll has to be markable with one hand and must not be
  lost or recorded twice.
- Statutory rates change and the product must not give tax or labour-law advice, so the deduction table is an editable
  example labelled "illustrative, not current law".
- A first load under 300 KB even though SQLite as WebAssembly is about 340 KB on its own.

## Decisions that shaped it

The full list is in [DECISIONS.md](DECISIONS.md). The ones that mattered most:

1. **Run the real server code in the browser.** The routes, the domain services, the SQL and the triggers are the same
   files a deployment would run; the tests run them on two SQLite engines. That made the demo honest and made the
   tests cheap.
2. **Write the pay computation and its property tests before any screen.** `shared/pay.ts` is a few hundred lines of pure
   functions with thirty tests that run in about 50 ms. Everything else calls it, including the worker's "this week so far".
3. **Enforce the two-person rule three times.** Route, domain function, database trigger. A rule that only the UI knows is
   a suggestion.
4. **Never edit a frozen run.** Supersede, reverse (before any payout), or adjust in the next run. Every fix is a row
   with a reason.
5. **A lazy engine.** The first screen is the sign-in page; the server code and SQLite load when the visitor starts to sign in.

## What went wrong, and how it was found

- **An all-absent week broke approval.** The property test that prepares, approves and pays out random weeks found a run
  with a total of zero: the journal refuses an entry with fewer than two lines, so approval failed with a 500. The first
  fix was to refuse such a run with a plain message; the second was to see that a worker who was only ever marked absent
  still has days that must be settled, so they get no line and no payslip but their days are claimed. That in turn
  exposed that a later correction of an absent day to present would find no pay to compare against and silently pay
  nothing, so the claim lookup was changed to read from `run_claims` instead of the pay lines. Both have regression
  tests in `tests/runs.test.ts`. A hand-written example would not have found this.
- **Sign-in and CSRF.** A worker signing in while a session cookie was still valid was refused for a missing CSRF token,
  because the login route was treated like any other state change. Credentials in the request are their own proof, so the
  two login routes are exempt from the token check (the `Origin` check still applies).
- **Permissions that did not match the story.** The first permission table let only the owner and manager fix a worker's phone
  number, so the guided path ("the accountant sees a rejected line, fixes the number and retries") could not be
  completed by the accountant. The table was changed and the role matrix test updated, rather than the story.
- **A seed that only worked on some days.** The demo history is built relative to today, so a path that works on a Monday
  can fail on a Friday. `tests/seed.test.ts` now starts the whole guided path on every day of the week.

## Results

Measured, not invented; the evidence for each is in [ACCEPTANCE.md](ACCEPTANCE.md) and `docs/measurements/`.

| Measure                         | Result                                                                                                                              | Evidence                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Tests                           | 190 unit, integration and property tests on two SQLite engines; 39 browser tests in Chromium; the guided path in Firefox and WebKit | `npm test`, `npm run test:sqljs`, CI        |
| Coverage of the domain code     | 99.2 % lines, 91.6 % branches                                                                                                       | `docs/measurements/COVERAGE.txt`            |
| First load                      | 33 KB gzip (JavaScript 23 KB); the engine and server code, about 420 KB, load when sign-in starts                                   | `docs/measurements/budget.json`             |
| Lighthouse mobile (local build) | 100 / 100 / 100 / 100, LCP 1.5 s, CLS 0                                                                                             | `docs/measurements/lighthouse-local.md`     |
| Throttled (4x CPU, Slow 4G)     | Sign-in screen painted in 0.98 s; LCP 0.84 s; offline reload of a signed-in app 79 ms                                               | `docs/measurements/performance.json`        |
| Accessibility                   | axe: 108 scans of every screen at 320 and 1440 px in both themes, 0 violations; 37 contrast pairs all pass                          | `docs/measurements/axe.json`, `CONTRAST.md` |
| The 30-worker roll              | 9 taps for everyone present plus three exceptions plus submit (scripted). A hypothesis, not a time on a real phone.                 | `e2e/muster.spec.ts`                        |
| What was not measured           | Time on a real phone, a screen reader, real foremen, real signal                                                                    | `docs/ACCEPTANCE.md`                        |

## What I would do next

Pattern B so that two devices share state; a worker-chosen PIN; a worker data export and deletion path; a real payout
adapter behind the simulator's interface; a two-person rule on changes to rates and rules; Kiswahili copy; and a screen
reader pass with real users. The longer list is at the end of [DECISIONS.md](DECISIONS.md).
