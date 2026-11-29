# Threat model

STRIDE-lite for a pay system. It covers the code in this repository as it runs in a browser demo. Where a threat
needs a real server and network to be real, that is said. Not a penetration test; nobody outside the project has attacked it.

## What is being protected

| Asset | Why it matters | Where it lives |
|---|---|---|
| The pay a worker is owed (days, rate, deductions, net) | Money; disputes | `attendance_entries`, `pay_*` tables |
| The two-person trail (who recorded, who confirmed, who prepared, who approved) | The control that stops a ghost worker | `decided_by`, `approved_by`, `audit_log` |
| Worker identity data: worker number, first name, masked phone, phone hash | Privacy (Data Protection Act 2019) | `workers` |
| Staff PINs | Access | `users.pin_hash` (PBKDF2) |
| The journal | Evidence the books balance | `journal_*` |

There are no ID numbers, photos, bank details, health or family details, and no real data at all in the demo.

## Actors

| Actor | Capability | Trust |
|---|---|---|
| Foreman | Records rolls for one site; asks for advances and corrections | Can be careless or collude |
| Site manager | Confirms days, decides requests, approves runs, reverses | Can collude with the foreman |
| Accountant | Prepares runs, proposes deductions, runs the payout | Can collude with the manager |
| Auditor | Reads everything | Read only |
| Employer | Sets up sites, rates, rules | Highest trust; audited |
| Worker | Reads their own record, acknowledges, disputes | Low trust; weak sign-in |
| Another visitor, or a script in the page | Any request the browser can make | Untrusted |

## Abuse cases, mitigations and residual risk

| # | Abuse | Mitigation | Proof | Residual risk |
|---|---|---|---|---|
| 1 | **Ghost worker**: a foreman records someone who does not exist and collects the pay | A second person confirms every roll; a worker's days count only once confirmed; the ghost check (advance or payout but no confirmed attendance in 14 days) and the duplicate queue (same phone, similar name) surface patterns | `tests/muster.test.ts`, `tests/review.test.ts` | A foreman and a manager who collude defeat this. The audit log shows both names; nothing here stops it. |
| 2 | **Same person on two sites** the same day | Refused at submit with the other site named; a trigger on `attendance_entries` refuses it even if the service is bypassed | `tests/muster.test.ts` ("two sites", "trigger") | None known |
| 3 | **Self-approval**: preparing and approving a run; recording and confirming a roll; requesting and deciding an advance, correction or deduction | Role check, identity check in the domain function, `CHECK` plus `BEFORE UPDATE` trigger in the database | `tests/runs.test.ts`, `tests/muster.test.ts`, `tests/charges.test.ts`, `tests/attendance.test.ts` | Two accounts controlled by one person. Shared logins are not detected. |
| 4 | **Paid twice**: a day in two runs; a payout line paid twice | `run_claims` trigger refuses a second live claim; one `paid` attempt per payout line (partial unique index); a superseded or reversed run releases its claims | `tests/runs.test.ts` ("no day can be in two live runs"), `tests/payouts.test.ts`, property test | None known |
| 5 | **Edit history after the fact**: change a confirmed day, an approved run, the journal or the audit log | Append-only triggers on 20 tables; one-transition triggers on the rest; corrections, adjustments and reversals are new rows | `tests/books.test.ts`, `tests/runs.test.ts` ("frozen means frozen") | Someone with direct access to the browser's IndexedDB file can rewrite it. In the demo that is the visitor's own data. A real deployment needs the database host's controls. |
| 6 | **Double submit**: tapping twice, a retry after a lost answer, two tabs | Idempotency key on every create, persisted before the first attempt; the same key and body replays the first answer; the same key with another body is refused; concurrent repeats wait for the first | `tests/http.test.ts` | None known |
| 7 | **Race on one resource**: two managers confirm one roll; two accountants prepare one week | Unique index on the live roll and on the live run; the second gets a 409 with a plain reason | `tests/http.test.ts` | None known |
| 8 | **Tampered amounts**: a client sends 500.5, a string, a negative, a huge number, extra fields | Integer checks on every amount; unknown fields rejected; request size capped at 1 MB; amounts re-derived on the server, never trusted from the page | `tests/http.test.ts`, `tests/validate.test.ts` | None known |
| 9 | **Rounding drift** used to skim or to short-pay | One rounding rule, once per component; parts always sum to the whole; property tests | `tests/pay.test.ts` | None known |
| 10 | **Negative net paid**, or a worker left with nothing because of an advance | Negative net is a blocking exception and never in the payout list; advance recovery is capped | `tests/runs.test.ts`, `tests/charges.test.ts` | None known |
| 11 | **Enumeration**: probing worker ids, payslip ids, site ids | A foreman asking for another site and a worker asking for another worker's record get the same "not found" as a record that does not exist; the role matrix is a test | `tests/rbac.test.ts` | Sequential integer ids. An id is not a secret and no id grants anything. |
| 12 | **Guessing a worker's sign-in** (number plus phone) | Five wrong tries lock the worker number with doubling back-off up to 15 minutes; wrong number and unknown worker are indistinguishable; the session opens only that worker's own record | `tests/auth.test.ts` | **Real.** A phone number is not secret and worker numbers are short. A guesser who knows a worker's number and phone reads their days, rate, advances and payslips. Lockout is per worker number, not per source, because there is no network source in this demo. |
| 13 | **Guessing a staff PIN** | PBKDF2-SHA-256 at 600,000 iterations (about 47 ms per check in Node on the build machine; recorded in `docs/measurements/PIN-HASH.md`); five wrong tries lock the account; wrong PIN and unknown user take the same time and give the same message; 6 to 12 digits | `tests/auth.test.ts` | A 6-digit PIN is guessable offline if the hash leaks. Lockout does not help offline. The demo PIN is public by design. |
| 14 | **Cross-site request forgery** | Every state-changing request needs a same-origin `Origin` and a per-session CSRF token; the cookie is `SameSite=Strict` | `tests/auth.test.ts` | In the demo the "cookie" is a variable in the page, so CSRF is moot; the checks are real code for a real deployment. |
| 15 | **Script injection** (a worker's name containing markup) | The page builds DOM from text nodes only; `innerHTML` is a lint error; CSP `script-src 'self'`, no inline script or style; the payout CSV neutralises cells that start with `=`, `+`, `-` or `@` | `eslint.config.js`, `tests/payouts.test.ts` | A browser extension can do anything to a page. |
| 16 | **Shared phone**: a foreman leaves the device unlocked | Sessions end after 20 minutes of inactivity (15 in the default config) and after 12 hours at most; sign out in the header | `tests/auth.test.ts` | A person with the unlocked phone acts as the foreman until the timeout. |
| 17 | **Insider reads everything**: an auditor or manager browses pay | Roles limit what a login can see (`docs/PRODUCT.md`); every state change is in the audit log with actor and role | `tests/rbac.test.ts` | Reads are not logged. A manager can read all pay. |
| 18 | **Phone number exposure**: a payslip, file or log leaks numbers | Only a keyed hash and a mask are stored; the file holds masks; audit detail holds ids and amounts, never numbers | `tests/worker.test.ts`, `tests/payouts.test.ts` | A masked number plus a worker number narrows a guess. |
| 19 | **Replayed gateway callback, tampered payment amount** | **Not applicable.** This project calls no payment gateway and receives no callback. | `connect-src 'self'` in the content security policy | If a payout adapter is added, section 9 of the quality bar applies in full. |
| 20 | **Clock tampering** | Day boundaries are computed from the clock the server is given; a roll cannot be for a future day or more than 14 days back; the seed and tests use an injected clock | `tests/muster.test.ts` | In the demo the clock is the visitor's. |

## OWASP ASVS Level 1, the items that apply

| ASVS area | Item | Where it is met and proved |
|---|---|---|
| V2 Authentication | Passwords or PINs stored with a salted, slow hash | `server/lib/crypto.ts` (PBKDF2, parameters in the hash string); `tests/auth.test.ts` "stores only a salted slow hash" |
| V2 | Brute-force limits and lockout | `server/auth.ts`; `tests/auth.test.ts` |
| V2 | Generic failure message for a wrong user or secret | `tests/auth.test.ts` |
| V3 Session | Random, unguessable tokens; only a hash stored; expiry and inactivity timeout; logout ends it on the server | `server/auth.ts`; `tests/auth.test.ts` "sessions" |
| V3 | Cookie flags `HttpOnly`, `Secure`, `SameSite` | `tests/auth.test.ts` "starts a session whose cookie is HttpOnly..." |
| V4 Access control | Enforced on every route, deny by default, not only in the UI | `tests/rbac.test.ts` checks every route against the permission table and that the matrix covers every route the app registers |
| V4 | Object-level checks (own site, own record) | `server/domain/scope.ts`; `tests/rbac.test.ts` |
| V5 Validation | Server-side validation of every input, allow-lists for enumerations, size limits, no unknown fields | `server/lib/validate.ts`; `tests/http.test.ts`, `tests/validate.test.ts` |
| V5 | Output encoding; no HTML from data | `eslint.config.js` forbids `innerHTML`; text nodes only |
| V5 | Parameterised queries only | Every query in `server/` uses `?` parameters; there is no string-built SQL from input |
| V7 Errors and logging | No internals in errors; audit of state changes | `tests/http.test.ts` "never leaks internals"; `audit_log` |
| V8 Data protection | Sensitive data minimised; no secrets in the repository | `scripts/secret-scan.mjs` runs in CI; `docs/PRODUCT.md` privacy section |
| V9 Communications | Security headers | `tests/auth.test.ts` "every response carries the security headers"; the static host's real headers are recorded in `docs/measurements/live-headers.txt` |
| V13 API | Content type and method discipline, CSRF on state changes | `tests/auth.test.ts`, `tests/http.test.ts` |
| V14 Configuration | Dependencies audited, licences listed | `docs/measurements/AUDIT.txt`, `docs/measurements/LICENCES.md` |

Not claimed: ASVS levels 2 and 3, multi-factor authentication, a key-management story, TLS configuration (the demo is
served by GitHub Pages).

## Privacy and the Data Protection Act 2019

- **Minimum data.** Worker number, first name, a keyed hash and mask of the phone number, role, site. Nothing else.
- **Purpose and consent.** The demo uses invented people. Real use needs a notice and the employer's lawful basis; the
  product does not supply either. Not legal advice; confirm with a professional.
- **Where it lives.** In the visitor's own browser (IndexedDB and `localStorage`). Nothing leaves the page: the content
  security policy allows `connect-src 'self'` only. **Reset demo** erases it all.
- **Retention.** The demo keeps everything until reset. A real deployment would keep pay records for the period the
  employer's obligations require and delete or anonymise the rest; the schema deliberately has no deletes, so a real
  retention job would be a documented, audited, separate procedure (not built).
- **Export and deletion.** A worker can read and print their own payslips. A full export and deletion path for a worker
  is **not built** (the append-only design makes deletion a deliberate procedure). Described here so it is not
  mistaken for a feature.
- **Logs and screenshots** contain no real personal data.

## Dependencies and supply chain

Two runtime dependencies (`hono`, `sql.js`), pinned by `package-lock.json`. Development tools (TypeScript, Vite, ESLint,
Prettier, Playwright, axe, Lighthouse, fast-check) are not shipped. `npm audit` and a licence check run in CI. Dependabot
opens at most three grouped pull requests a week. The service worker caches this app's own files only and never touches
another origin.

## Residual risk in one paragraph

Collusion between the people who record and confirm defeats the two-person rule; the product makes it visible, not
impossible. The worker sign-in is weak. The demo's session and database are in the visitor's browser, so it shows the
controls but cannot show a hostile network. No real payout exists to attack. No external review has been done.
