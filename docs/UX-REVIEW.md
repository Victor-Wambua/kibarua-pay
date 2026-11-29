# UX review

A written review of Kibarua Pay against section 6 of the quality bar. It was written by the builder from the code, the
browser specs and the screenshots in `docs/screenshots/`. Nobody outside the project has used the screens: nothing here is
"validated with real users". Where something was not checked, it says so.

## 1. Nielsen's ten heuristics

| #   | Heuristic                                              | Where it is met, or violated                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Visibility of system status                            | Met on the muster roll: "0 of 30 marked", a state line ("Not yet submitted. 30 people marked on this phone."), a "Saved on this phone, not yet submitted" notice when there is no signal (`state-muster-offline-queued-390-light.png`). Met on the run page: a state word with a shape ("Prepared, waiting for approval"). Violated: moving between screens shows no loading indicator (see open finding 6).                            |
| 2   | Match with the real world                              | Met: "Muster", "Everyone present", "Half day", "Late, 7 h 30 min", "Advance", "Payslip", the pay week written as "21 to 27 Nov 2026". Weaker: "Adjustments owed", "Superseded", "Reversed" on the run page are payroll words a foreman would not use; they appear only for accountants and managers.                                                                                                                                    |
| 3   | User control and freedom                               | Met: "Clear mark" on the mark sheet, Escape closes every dialog, the draft survives a reload, a flagged roll returns with its marks so it can be fixed. Violated: a decision (confirm a day, approve a run) cannot be undone by the person who made it, by design. The consequence is written in the confirmation dialog first.                                                                                                         |
| 4   | Consistency and standards                              | Met: one status vocabulary and one chip shape per status across the roll, the days list and the payslip; the same dialog pattern for every decision; amounts always `KES 1,250`. Violated: a manager's phone bar has five items (To decide, Overview, Pay runs, Review, More) and "More" wraps to a second row at 320 px (`manager-queue-320-light.png`).                                                                               |
| 5   | Error prevention                                       | Met: the submit button is disabled while saving; the same idempotency key is reused for the same body; the server refuses a worker on two sites, an advance over the limit and a self-approval with a plain sentence. A roll with people not marked asks for confirmation and says what it means ("will not be paid for this day"). Violated: none found for destructive actions.                                                       |
| 6   | Recognition rather than recall                         | Met: each row shows number, name and role next to its status; the mark sheet shows the daily rate; the run exception names the worker, the amounts and the next step. Violated: the "Try this" steps live inside the banner's Details panel, so a visitor has to remember step 3 while signed in elsewhere.                                                                                                                             |
| 7   | Flexibility and efficiency                             | Met: "Everyone present" then exceptions; search and the "Not marked" and "Not present" filters on the roll (collapsed under "Find a worker"); keyboard use throughout. Violated: no shortcut for a foreman who runs the same roll every day (no "copy yesterday").                                                                                                                                                                      |
| 8   | Aesthetic and minimalist design                        | Met on the roll, the queue and the sign-in page: one thing per screen, hairline rules, no decoration. Violated: the dashboard "At a glance" and the run page put a lot of text above the first action on a phone (see open finding 2).                                                                                                                                                                                                  |
| 9   | Help users recognise, diagnose and recover from errors | Met: errors say what happened and what to do next, next to the field ("Enter whole shillings, for example 1,250. No cents."); a refused approval says "You prepared this run, so someone else has to approve it."; a negative net says "Defer a deduction or leave something out." Violated: a failure to load a page shows "This page did not load" with a retry button but no hint about whether the cause is the signal or the page. |
| 10  | Help and documentation                                 | Met: the demo banner's Details has the seven-step path, what is simulated and a Reset. Violated: there is no in-app explanation of the overtime and rounding rule; it is in `docs/PRODUCT.md` only. A worker cannot see how a payslip figure was worked out beyond the listed days and items.                                                                                                                                           |

## 2. Task success: steps counted

Steps are taps or entries by the person doing the task, counted from `e2e/muster.spec.ts`, `e2e/flows.spec.ts` and the
page code. Sign-in is excluded. Times are **hypotheses**; none was measured with a person.

| Flow                                                            | Steps                                                                                                            | Count                                | Time hypothesis (unmeasured)                                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Muster, 30 workers, one half day, one late arrival, one absence | Everyone present (1); row and Half day (2); row, Late, Done (3); row and Absent (2); Submit roll (1)             | 9 taps. The spec asserts at most 14. | Under two minutes on a phone, if the foreman knows who is where. The brief's target; not measured. |
| Manager confirms a day                                          | Confirm day (1); Confirm day in the dialog (1)                                                                   | 2                                    | Seconds, once the roll has been read.                                                              |
| Advance: request then approve                                   | Choose worker, amount, reason, Ask for advance (4 fields, 1 submit); manager: Approve, Approve in the dialog (2) | 7 over two people                    | Under a minute each.                                                                               |
| Pay run: prepare, resolve a negative net, approve               | Prepare run (1); Defer this deduction, Defer and rebuild (2); a different person: open run, Approve this run (2) | 5 plus a sign-in change              | A few minutes, mostly reading the lines.                                                           |
| Payout and retry of a rejected line                             | Run simulated payout (1); type a new number, Save number and retry (2)                                           | 3                                    | Under a minute.                                                                                    |
| Worker acknowledges a payslip                                   | Open payslip (1); I received this (1)                                                                            | 2                                    | Seconds.                                                                                           |

The guided path of seven steps passes in Chromium, Firefox and WebKit (`e2e/flows.spec.ts`). That shows the flow works; it
does not show a person finds it easy.

## 3. States

Screenshots are in `docs/screenshots/`. The device matrix (`muster-`, `manager-queue-`, `dashboard-`, `run-` at 320, 360,
390, 412, 768, 1024, 1280, 1440 and 1920, light and dark) was regenerated by `npm run screenshots`. the payslip matrix (`payslip-<width>-<scheme>.png`) and the A5 print capture (`print-payslip-a5.png`) are also in the folder.

| State                | What the user sees                                                                                                        | Screenshot                                                                                                                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First use            | Sign-in page with demo accounts and the PIN                                                                               | `state-signin-390-light.png`, `state-signin-worker-390-light.png`                                                                                                                                                                                                |
| Error (sign-in)      | "That username and PIN do not match." next to the form                                                                    | `state-signin-error-390-light.png`                                                                                                                                                                                                                               |
| Empty                | A roll with nobody marked: "No roll yet for this day."                                                                    | `state-muster-empty-390-light.png`                                                                                                                                                                                                                               |
| Very many items      | The 30-worker roll                                                                                                        | `muster-390-light.png`, `muster-1440-light.png`                                                                                                                                                                                                                  |
| Partial              | A half day and a late arrival among present                                                                               | `state-mark-sheet-late-390-light.png`; a roll with unmarked people asks for confirmation (no screenshot of that dialog)                                                                                                                                          |
| Success              | Submitted roll: "Submitted by Peter Otieno. Waiting for the manager."                                                     | `state-muster-submitted-390-light.png`                                                                                                                                                                                                                           |
| Offline              | Roll saved on the phone, "Send now"                                                                                       | `state-muster-offline-queued-390-light.png`                                                                                                                                                                                                                      |
| Dialog               | Send a roll back with a note                                                                                              | `state-flag-dialog-390-light.png`                                                                                                                                                                                                                                |
| Zero results         | Filters on the roll show "No one matches." or "Everyone is marked."                                                       | no screenshot                                                                                                                                                                                                                                                    |
| Loading              | A "Loading…" line appears if a screen takes longer than 250 ms (`web/src/lib/router.ts`); with local data it rarely shows | no screenshot                                                                                                                                                                                                                                                    |
| Error (page load)    | "This page did not load" with Try again, tested in `e2e/offline.spec.ts`                                                  | no screenshot                                                                                                                                                                                                                                                    |
| Session expiry       | "You were signed out after a few minutes of no activity. Sign in again." after 20 minutes idle (15 by default)            | no screenshot; the server behaviour is tested in `tests/auth.test.ts`                                                                                                                                                                                            |
| Long text            | Not tested with long names or reasons; a long reason wraps inside its card                                                | no screenshot                                                                                                                                                                                                                                                    |
| Preferences          | 200 % text, forced colours                                                                                                | `pref-zoom-200-muster-390-light.png`, `pref-forced-colors-muster-390.png`                                                                                                                                                                                        |
| Other screens at 390 | Days, advances, queue, review, audit, set up, auditor audit, demo details                                                 | `state-days-390-light.png`, `state-advances-390-light.png`, `state-manager-queue-390-light.png`, `state-review-390-light.png`, `state-audit-390-light.png`, `state-setup-390-light.png`, `state-auditor-audit-390-light.png`, `state-demo-details-390-light.png` |

## 4. Content design

- **Voice.** One voice: short sentences, plain Kenyan English, the person addressed as "you". No exclamation marks and no
  words like "seamless" in `web/src/strings/` (searched by eye, not by a tool; the lead should grep).
- **Errors say what happened and what to do.** Three real strings:
  - "Enter whole shillings, for example 1,250. No cents." (`core.ts`, `errors.wholeShillings`)
  - "You recorded this roll, so someone else has to confirm it." (`manage.ts`, `mine`)
  - "Saved on this phone, not yet submitted. It will be sent when the signal returns." (`muster.ts`, `state.queued`)
- **Amounts** are `KES 1,250` from `Intl.NumberFormat('en-KE')` with tabular figures; a negative reads `-KES 800`.
- **Dates** are Nairobi dates, written "21 to 27 Nov 2026" and "30 Nov 2026, 00:57 EAT". Times carry "EAT".
- **Never implying money is sent.** Every payout screen says "simulated" and "paid (simulated)"; the banner says "No money moves."
- **Weakness.** Prose that embeds a computed figure can break at the minus sign. On `run-1440-dark.png` the exception text
  wraps as "the net is -" then "KES 800" on the next line. The figure-break test checks digits only, so it did not catch it.

## 5. Forms

All forms are built by `buildForm` in `web/src/lib/components.ts`, except sign-in, which has its own equivalent code.

- Visible labels on every field; no placeholder used as a label. Hints sit under the label.
- Validation runs on blur and on submit. The summary says how many things to fix and is announced; focus moves to the first
  invalid field; typed input is kept when something is wrong.
- Numeric fields use `inputmode`, `autocomplete` and `enterkeyhint` (sign-in: `numeric` for the PIN, `tel` for the phone).
- Amounts are whole shillings; cents are refused client-side and again by the server.
- A server refusal naming a field (`ApiError.field`) is shown at that field.
- Idempotency: the same body reuses one key (`keyFor`), an edited body gets a new one, and the button is disabled while
  saving, so a double tap cannot create twice (`tests/http.test.ts`, `e2e/muster.spec.ts`).
- Not checked: autofill behaviour on real phone keyboards; the on-screen keyboard hiding the active field (D3 in
  `docs/ACCEPTANCE.md` is not verified on a device).

## 6. Feedback and safety

- Every action is acknowledged: a toast and a live-region announcement ("Day confirmed and locked.", "Advance approved.").
- Decisions that cannot be undone open a dialog that states the consequence (for example "Confirming locks the day. A later
  change needs a correction with a reason, confirmed by someone else.").
- Two-person refusals are shown in words, not as a disabled button: the foreman sees no Confirm button and the manager who
  recorded a roll sees "You recorded this roll, so someone else has to confirm it." The approve button on a run stays
  enabled for the preparer on purpose, so the server's sentence is seen ("You prepared this run, so someone else has to
  approve it.").
- Double submit: see section 5. A roll resent after a dropped signal records once (`e2e/muster.spec.ts`).
- Destructive or irreversible actions: reverse a run, defer a deduction, reset the demo each have a confirmation that says
  what changes.

## 7. Information hierarchy

- Foreman: the roll is the page. The date and the state line come first, "Everyone present" next, then the workers. The
  counts and the Submit button sit in a bar fixed above the phone's navigation.
- Manager: "To decide" lists what is waiting, oldest first, each with its two buttons.
- Accountant: the weeks that have ended come before the runs list.
- Run page: status, then exceptions, then approval, then the lines. The exception is above the Approve button on purpose.
- Money screens put the number first: net pay is bold at the end of the key figures, and each line shows gross, deductions
  and net in one row or card.
- Weaker: the dashboard opens with a list of counts, which is useful, but the cost figures start below the fold on a phone.

## 8. Not template-made

What was done:

- A muster-paper palette (warm off-white, near-black ink, one dark-rust accent) with a designed dark palette, defined only in
  `web/src/styles/tokens.css`; not an inversion.
- A serif display face for headings and figures, the system sans for text, monospace for worker numbers.
- Status as a word, a shape and a colour: a filled circle for present, a half circle for half day, a diamond for late, a
  cross for absent, a dashed outline for not marked.
- Hairline rules and bordered panels instead of soft shadows; real tables for data that become cards on a phone.
- No emoji, no gradient hero, no row of identical rounded cards, no stock icons.

What is still plain: forms, dialogs and the table-to-card layout come from a shared component library and look like standard
form controls. The dashboard bars are simple. The wordmark is text only. There is one accent colour and no illustration.
That is a choice, not an oversight, but a designer would find the visual range narrow.

## 9. Accessibility and internationalisation

- **Automated.** axe (WCAG 2.2 A and AA plus best practice) ran on every view at 320 and 1440 px in light and dark:
  `docs/measurements/axe.json` records 108 scans (sign-in, every screen of the five staff roles and the worker, the mark sheet,
  a run and a payslip) with **0 violations of any impact**. An earlier run found 22 moderate `landmark-unique` findings
  (repeated named sections); they were fixed by removing the redundant `aria-labelledby` on plain groupings.
- **Contrast.** Computed for 37 text and UI pairs in both themes by `scripts/contrast.mjs`; every pair passes. The table is
  `docs/measurements/CONTRAST.md`.
- **Keyboard-only.** `e2e/keyboard.spec.ts` walks: the skip link as the first stop; sign-in with Tab and Enter, a wrong PIN
  moving focus to the message; marking a roll and submitting it with Enter on rows, Escape closing the sheet and focus
  returning to the row; a dialog keeping focus inside it and returning to its opener; one `h1` and a visible focus ring on
  each foreman screen. It does not walk the manager and accountant screens by keyboard.
- **Not verified.** Screen readers (VoiceOver, TalkBack, NVDA); a physical keyboard on a tablet; switch access. The owner's
  device checklist is in `docs/ACCEPTANCE.md`.
- **Reflow and zoom.** The 200 % text spec passes at 320 px for the roll (no sideways scroll, no broken figures) and
  `pref-zoom-200-muster-390-light.png` was captured. The screenshot shows the header, the demo bar and the fixed bars using
  most of the screen (open finding 3).
- **Internationalisation readiness.** All copy is in `web/src/strings/` (core, muster, manage, pay), so Kiswahili can be
  added without touching a screen. Amounts, dates and times go through `Intl` with `en-KE` and Nairobi time. **Not tested:**
  a Kiswahili translation, text 40 % longer than English, right-to-left. Some strings contain English word order built from
  parts (for example `Prepare run for ${site}, ${week}`), which a translator may need to reorder.

## 10. Findings that are still open

From reading the page code and looking at ten screenshots (390 and 1440, light and dark). "Blocking" means it should be
fixed before the review is accepted.

| #   | Finding                                                                                                                                                                                                                                                    | Evidence                                                                     | Blocking?                                          | Suggested fix                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Toasts stacked over the page. **Fixed:** one toast at a time, above the fixed bars (`web/src/lib/announce.ts`, `.live` in `app.css`). Not re-viewed in every screenshot.                                                                                   | `muster-1440-light.png` (earlier)                                            | Closed                                             |                                                                                                                                 |
| 2   | The dashboard and run page are long on a phone: the "needs a person" list, then key figures, before any cost figures or the first line.                                                                                                                    | `dashboard-390-light.png`, `run-390-light.png`                               | Not blocking                                       | Collapse key figures into two columns on phones and put the lines above the details, or start the dashboard with cost per site. |
| 3   | At 200 % text on a 390 px phone the header, the demo bar and the fixed roll bar and navigation fill much of the screen. The roll bar was slimmed (the counts moved out of it) and the spec passes at 320 px, but the heading can still sit behind the bar. | `pref-zoom-200-muster-390-light.png`                                         | Not blocking by the spec; the lead should check it | Do not fix the roll bar when the root font is large.                                                                            |
| 4   | A manager's phone bar has five items. **Fixed at 320 px:** items share the row equally and the labels are smaller; measured 57 px, one row. The demo banner is also one line at 320 px (53 px).                                                            | measured with a script; `manager-queue-320-light.png` is from before the fix | Closed                                             |                                                                                                                                 |
| 5   | A minus sign could be separated from its figure in prose. **Fixed:** a negative amount is written with a true minus sign (U+2212), which a line break cannot split (`shared/money.ts`).                                                                    | `tests/moneyTime.test.ts`                                                    | Closed                                             |                                                                                                                                 |
| 6   | No loading indicator. **Fixed:** a "Loading…" line after 250 ms.                                                                                                                                                                                           | `web/src/lib/router.ts`                                                      | Closed                                             |                                                                                                                                 |
| 7   | The payout table shows the number as it was at approval, not the number after a fix, so a paid line can still show `2547****000`. The column is labelled "Number at approval".                                                                             | the strings                                                                  | Not blocking                                       | Return the number used by the last attempt from the server (`PayoutView`).                                                      |
| 8   | On a wide screen the roll stretched to the full width. **Fixed:** the roll and its tools are capped at 48rem. Not re-viewed.                                                                                                                               | `muster-1440-light.png` (earlier)                                            | Closed                                             |                                                                                                                                 |
| 9   | `landmark-unique` findings. **Fixed**, see section 9.                                                                                                                                                                                                      | `docs/measurements/axe.json`                                                 | Closed                                             |                                                                                                                                 |
| 10  | The audit log shows "Older entries" whenever a page returns 50 rows, because the server sends no total.                                                                                                                                                    | not re-checked                                                               | Not blocking                                       | Return a `hasMore` flag.                                                                                                        |
| 11  | Missing screenshots: zero results, page-load error, session expiry, long text. Not tested with long names.                                                                                                                                                 | folder listing                                                               | Not blocking for the review                        | Add the states to `e2e/screenshots.spec.ts`.                                                                                    |
| 12  | The on-screen keyboard, orientation change on a real device and one-handed reach were not tested; they cannot be from this environment.                                                                                                                    | none                                                                         | Not verified                                       | Owner's device checklist.                                                                                                       |

There are no findings the builder considers blocking for the design itself. Item 10 of the review in section 6 of the quality
bar, the lead's independent pass in a real browser at 390, 768 and 1440 px, is **not done by the builder** and is not
claimed here.
