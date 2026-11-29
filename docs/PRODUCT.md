# Product definition

Kibarua Pay is a pay system for casual workers (vibarua) on construction sites, farms and small factories. A
foreman records who worked each day, a second person confirms it, the system works out each worker's pay, a
different second person approves the pay run, and every worker gets a payslip they can read on a phone.

This is a portfolio project with invented data. **It does not send money.** The payout step is a simulation.
Nothing here is legal, tax or labour-law advice; confirm with a professional.

## Problem

In the users' words, as I understand them (assumption, not yet validated with real users):

- "The notebook says I worked Thursday. The foreman says I did not." Attendance lives in a notebook. A worker loses
  a day's pay and has nothing to show; a foreman loses an afternoon arguing.
- "He took an advance two weeks ago and nobody remembers." Advances and deductions are guessed or forgotten, so
  either the worker is short-paid by surprise or the employer is out of pocket.
- "Same man, two spellings." The same worker appears twice, or on two sites on one day, and is paid twice.
- "The one who writes the list also hands over the money." One person controls attendance and cash, which is the
  usual way a ghost worker gets paid.
- "Friday at 5, still counting." The manager works out pay by hand from a notebook on the day it is due.

Concrete failure today: a worker who worked six days is paid for five, shrugs, and does not come back, or a
site loses a week's wages to a name that never turned up. Both are small amounts, many times.

## Users and context

| Person                        | Device and place                                             | Connectivity                | Needs                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Foreman** (site supervisor) | Cheap Android phone, outdoors, one hand, morning and evening | Patchy. Often none on site. | Mark 30 people in about two minutes; never lose a roll; know what is still "not yet submitted".                       |
| **Site manager**              | Phone and laptop, site office                                | Fair                        | Confirm or flag each day; approve advances; approve a pay run prepared by someone else.                               |
| **Accountant**                | Laptop, head office                                          | Good                        | Prepare the weekly run, see what blocks it, resolve it, run the payout.                                               |
| **Worker**                    | Cheap phone, low data, may share the phone                   | Poor, low data              | See days worked, the daily rate, advances taken and what they will receive; say "I received this" or "this is wrong". |
| **Employer / owner**          | Phone and laptop                                             | Fair                        | See labour cost per site and week, overtime, advances outstanding, disputes, anything needing a person.               |
| **Auditor**                   | Laptop                                                       | Good                        | Read everything, change nothing; run the ghost-worker and duplicate checks; check the books balance.                  |

Kenyan context shaping the design: pay is weekly, in cash or by M-Pesa; workers are known by first name and a
worker number; phones are shared and numbers change; data is expensive (small payloads, no media); power cuts
mean saved work must survive a closed tab.

## Jobs to be done

- Foreman: "Record who is on site today, without a signal, in two minutes."
- Manager: "Confirm that the roll is true before it costs money, and be the second pair of eyes."
- Accountant: "Turn confirmed days into a run I can defend, and hand it to someone else to approve."
- Worker: "Know what I will be paid, and tell someone if it is wrong, without being able to change history."
- Employer: "Know what labour cost this week and where it is leaking."

## Core flows

Each has a happy path and the failure paths it must survive. The tests that pin them are listed in
`docs/ACCEPTANCE.md`.

1. **Muster roll (foreman).** Pick the site and day. Tap **Everyone present**, then change the exceptions to half
   day, late (with hours) or absent. Submit. The roll shows "not yet submitted" until the server has it.
   _Fails_: no signal (kept on the phone and sent later, once, because the submit carries an idempotency key);
   tab closed (draft survives); a worker already on another site that day (refused, with the other site named);
   the same roll submitted twice (second is a no-op); a flagged roll (corrected and resubmitted as a new version).
2. **Two-person attendance check (manager).** Confirm or flag each submitted day. Confirmed days are locked. A
   later correction is a new entry with a reason, confirmed by someone other than the requester.
   _Fails_: the foreman tries to confirm their own roll (refused by role, by the service and by the database); a
   day confirmed twice (second is refused); a correction after the day is already in a frozen run (becomes an
   adjustment in the next run, never an edit).
3. **Advances and deductions.** The foreman requests an advance for a worker; the manager approves within the
   limit. Deductions (tool loss, other) are explicit lines with a reason and are approved by someone other than
   the proposer. Statutory lines come from an editable example table labelled **illustrative, not current law**.
   _Fails_: advance above the limit (refused); advance larger than the pay owed (recovery is capped and the rest
   carries forward); requester approving their own advance (refused).
4. **Pay run (accountant, then a different approver).** For a site and a week the system computes each worker's
   gross (days, overtime), deductions and net, and lists **exceptions**: negative net, an unconfirmed day, a worker
   on the roll twice in a day. A run with an open exception cannot be approved. The accountant resolves by
   deferring a deduction or leaving out an unconfirmed day, which builds a new run and supersedes the old one. The
   preparer cannot approve their own run. An approved run is frozen; the only way back is a reversal, and only
   before any payout line has been paid.
   _Fails_: preparer approves (refused); approved run edited (refused by the database); the same day pulled into
   two runs (refused by the database); a correction after approval (adjustment in the next run).
5. **Payout (simulated).** Approval produces a payout list and a file in a generic bulk-payment layout. The demo
   marks lines "paid (simulated)". A rejected line (a number the simulator treats as unregistered) goes to an
   exceptions queue; fix the number, retry. **No money moves, no gateway is called.**
   _Fails_: a line paid twice (refused by the database); a rejected line retried forever (needs an explicit,
   audited retry).
6. **Worker view and payslip.** A worker enters their worker number and phone and sees their own days, rate,
   advances and payslip. "I received this" is recorded. "This is wrong" opens a dispute that the manager resolves,
   possibly as an adjustment in the next run; it never edits history. The payslip prints on A5 and has no ID
   number or bank detail.
7. **Employer dashboard.** Labour cost per site and week, days worked, overtime share, advances outstanding, open
   disputes, runs by state, and everything that needs a person.

## Scope and explicit non-goals

In: the flows above; five roles enforced on the server; an append-only journal and audit log; a duplicate-worker
review queue (suggests, never merges); a ghost-worker check; a weekly site cost summary; English copy in one
strings module, ready for Kiswahili.

Will not do, and why:

- **Send real money.** The owner's gateway collects by prompt; it cannot pay out. A real payout would use M-Pesa
  B2C or bank bulk payments, which need a Go Live arrangement outside this project.
- **Take an advance repayment by M-Pesa prompt.** The brief allows it as optional. It is out of scope: recovery
  happens through the pay run, which is the thing the product is about.
- **Statutory filings, returns or tax advice.** Rates change; the example table is editable and labelled
  illustrative. Real use needs a professional and current law.
- **Hold ID numbers, photos, bank details, health or family details.** Not needed, so not collected.
- **Biometric attendance, GPS tracking, real SMS, real personal data.** All out.
- **Give legal advice on casual employment.** Employment terms for casual workers depend on how long and how
  often they work and on current law. The product records what was agreed and worked; it does not say what is lawful.

## Pay rules (the part that has to be exactly right)

All amounts are whole Kenyan shillings (integers). All durations are whole minutes. Dates are Nairobi dates.

- A worker-day has a status (present, half day, late, absent), minutes worked and the daily rate for the worker's
  role on that day, snapshotted on the entry.
- Standard day = 480 minutes (configurable). Regular minutes = min(worked, standard). Overtime minutes =
  max(0, worked − standard). A half day is exactly half a standard day and never earns overtime. Maximum 16 hours.
- Base pay = rate × regular minutes ÷ standard minutes, rounded half up to a shilling. Overtime pay = rate ×
  overtime minutes × multiplier ÷ standard minutes, rounded half up once. Day pay = base + overtime. The week is
  the sum of day pays, so rounding never accumulates.
- Net = gross + adjustments − deductions. A negative net is an exception and is never paid.
- Advance recovery is capped (default 50 % of gross after other deductions) so a worker is never left with
  nothing; the rest carries forward.

## Assumptions and risks (all unvalidated)

| #   | Assumption or risk                                                                                   | How I would validate it                                                  |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A1  | A foreman will mark a 30-person roll with one "Everyone present" tap and a few changes.              | Time 5 foremen on a real roll on their own phones.                       |
| A2  | Foremen keep a phone charged and can open a web app; offline-first is enough without an app install. | Site visits; ask what they carry.                                        |
| A3  | A second person confirming each day is acceptable overhead, not a bottleneck.                        | Count how many days sit unconfirmed after a week of use.                 |
| A4  | Workers will use a number-and-phone sign-in and understand a payslip.                                | Show 10 workers a payslip; ask them to find their net and one deduction. |
| A5  | Weekly pay and a Friday cut-off fit the sites; other cycles exist.                                   | Ask five employers.                                                      |
| R1  | Phone number plus worker number is a weak sign-in; a guesser could read another worker's days.       | Penetration-style test with a real roster; consider a PIN.               |
| R2  | Employers may use it to hide unlawful pay. A tool cannot stop that.                                  | Out of scope; stated plainly in the app.                                 |
| R3  | The simulated payout may be mistaken for a real one.                                                 | Labelled on every payout screen; test with first-time viewers.           |

## Success measures (hypotheses, not results)

- Time to mark a 30-worker roll, median under 2 minutes (target; unmeasured).
- Share of days confirmed within 24 hours (target 90 %; unmeasured).
- Pay disputes per 100 payslips (target: fewer than the notebook baseline; baseline unknown).
- Pay runs approved with zero exceptions at the first attempt (diagnostic).

No user study was run. These are things one could measure, nothing more.

## Regulatory and ethical notes

Not legal advice; confirm with a professional. Relevant ground, stated without detail:

- **Data Protection Act 2019** (Kenya): collect the minimum (worker number, first name, phone, role); a stated
  purpose; consent and a notice before real use; retention limits; a deletion and export path. See `docs/THREATS.md`
  (privacy section). The demo holds only invented data in the visitor's own browser.
- **Employment law**: written terms, deductions and statutory contributions are regulated. The example table is
  illustrative and **not current law**; the app does not compute or file anything real.
- **Fair treatment of people in difficulty**: workers are often paid little and have little recourse. The design
  leans toward them: a worker sees their own record, can dispute without a form, advances cannot take all of a
  week's pay, and nothing is edited behind their back.
