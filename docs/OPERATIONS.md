# Operations

What was created, deployed or written outside the repository, and how to undo it. **Nothing was deployed to Cloudflare, no secret
was created or set, no payment was sent to any gateway, and no other project's repository, database or deployment was touched.**
There is no server in this project: the demo is a static site on GitHub Pages.

## Done by the builder

| What                                                                         | Where                                            | When       | How to undo                                                                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------- |
| GitHub Pages enabled with the Actions build type                             | Repository settings, `Victor-Wambua/kibarua-pay` | 2026-11-30 | `gh api -X DELETE repos/Victor-Wambua/kibarua-pay/pages`                                              |
| Repository description, homepage (the live demo) and ten topics              | Repository settings                              | 2026-11-30 | `gh repo edit Victor-Wambua/kibarua-pay --homepage "" --description ""` and `--remove-topic` for each |
| Release `v0.1.0` and its tag                                                 | Releases                                         | 2026-11-30 | `gh release delete v0.1.0 --cleanup-tag`                                                              |
| Dependabot configuration (weekly, grouped, at most three open pull requests) | `.github/dependabot.yml`                         | 2026-11-30 | delete the file                                                                                       |

## Not done, and needed from the lead or the owner

| Need                                             | Why                                                    | Steps                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| **Upload the social preview image**              | GitHub has no API for it                               | Repository, Settings, General, Social preview, upload `docs/social-preview.png` (1280x640 PNG, 114 KB) |
| Add the demo link to the portfolio Projects page | Owned by the lead                                      | After the independent browser pass in `docs/ACCEPTANCE.md` is recorded                                 |
| Dependabot pull requests                         | See the final report: each is listed with its CI state | `gh pr merge <n> --squash` after CI is green, or close with a reason                                   |

## If this were deployed with a real server

The demo is static and needs none of this. These are the notes for the day it is not.

- **Two devices need a server.** Pattern B in the standards: one Worker (Hono) serving `/api/*` and the built app, D1 for the database.
  The code is shaped for it: `server/db/core.ts` is the only storage interface, sessions are cookie plus CSRF, and the offline outbox
  already sends a roll with an idempotency key. A numbered migration and a seed script would be added (`server/db/schema.ts` and
  `server/seed/seed.ts` hold the schema and the data today). Not built and not tested on D1.
- **PIN hashing cost.** 600,000 PBKDF2 iterations took about 47 ms per check on the builder's laptop
  ([measurements/PIN-HASH.md](measurements/PIN-HASH.md)). The free Workers plan allows 10 ms of CPU per request, so a Worker would need a
  paid plan or a lower cost, measured again.
- **Secrets.** `phoneHashKey` (the key for the phone-number hash) would be a Worker secret (`PHONE_HASH_KEY`, name only). In the demo it is
  random per visitor and stored in that visitor's database.
- **A shared demo would need** a nightly reset to seed data, an owner-only reset, a banner saying "shared demo, resets nightly" and no
  real data (standards, section 14, item 4). This demo is per visitor and ships a **Reset demo** control instead.
- **Headers.** GitHub Pages cannot send response headers, so the page carries its content policy in a `<meta>` tag
  ([measurements/demo-csp.txt](measurements/demo-csp.txt)). A server sends the headers in [measurements/headers.txt](measurements/headers.txt),
  including `frame-ancestors`, which a `<meta>` policy cannot set.
- **Backups and retention.** The journal and audit log are append-only and never deleted. Removing a worker would mean clearing their
  name and phone hash while keeping the numeric id and number, so the books still balance. That procedure is described, not built.
- **A real payout** needs M-Pesa business-to-customer or a bank bulk-payment product, full phone numbers held encrypted, and the
  employer's obligations under the Data Protection Act 2019 and employment law. This project claims none of that.

## Local ports

This project uses 5405 (dev) and 4405 (preview and browser tests) so it does not collide with the sibling projects built on the same machine.
`npm run preview:static` serves the built site without Vite, which is what the browser tests use.
