# Contributing

Kibarua Pay is a portfolio project, but it is built like a product, so changes are held to the same rules.

## Run it

```bash
npm ci
npm run dev          # the demo, with hot reload, at http://localhost:5405
npm run check        # lint, format check, types, tests
npm run test:e2e     # browser tests (needs: npx playwright install chromium firefox webkit)
```

Node 22.13 or newer. If Playwright's bundled Chromium does not match your Playwright version, set
`CHROME_PATH` to a Chrome for Testing binary.

## Rules that are not negotiable

1. **Money is an integer number of whole shillings; time is whole minutes.** No floats near an amount, no division
   outside `roundDiv`, no `Number()` on a user's text outside `parseKes`.
2. **Records are append-only.** A mistake is put right with a new row and a reason (a correction, an adjustment, a
   reversal), never an edit. A new table that records what happened goes in `APPEND_ONLY_TABLES` in
   `server/db/schema.ts`, and a new invariant goes in `verifyBooks`.
3. **The two-person rules stay in three places**: the route's permission, the domain function (identities, not roles) and
   the database (a `CHECK` and a trigger). Adding a decision means adding all three and a test that goes around the service.
4. **A new pay rule needs a test that fails without it**: a property test where it is an invariant, a table where it is a
   finite rule, a regression test for every bug.
5. **Creating anything is idempotent**: an `Idempotency-Key` on the request and a unique key on the row.
6. **No real personal data, no secrets.** Test data is invented. Phone numbers are stored as a keyed hash and a mask
   only. `node scripts/secret-scan.mjs` must pass.
7. **No third-party requests at runtime**: no CDN, font, analytics or embed, and no payment gateway. The browser tests
   assert the only host contacted is this site.
8. **Build the DOM with `h()`**, never HTML strings (`innerHTML` is a lint error).
9. **All copy goes in `web/src/strings/`.** Plain, concrete sentences; say what happened and what to do next; no
   exclamation marks and no filler. Never write that money was sent: the payout is simulated.
10. **Say what is verified and what is not.** Do not tick a row in `docs/ACCEPTANCE.md` without evidence.

## Pull requests

Small, atomic commits with short imperative messages ("Add a half-day rule", not "Added some stuff"). Run
`npm run check` first, and `npm run test:e2e` if a screen changed. Fill in the pull request template. A change that
moves a pay rule says which rule and which test proves it.

## Style

TypeScript with `strict`. Prettier formats (`npm run format`), ESLint lints. No `any` without a comment saying why.
Domain logic is pure and lives in `shared/` (`pay.ts`); I/O lives in `server/`. Small modules with one job.

## Reporting a security problem

See [SECURITY.md](SECURITY.md). Please do not open a public issue for one.
