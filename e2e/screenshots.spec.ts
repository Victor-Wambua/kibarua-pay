import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  expect,
  openApp,
  openDetails,
  signInAs,
  signInAsWorker,
  switchTo,
  test,
} from './fixtures.ts';
import { WIDTHS, goTo } from './views.ts';

/**
 * Rebuilt with `npm run screenshots`. The device matrix in light and dark for the main screens of the three flows (foreman,
 * manager, worker), plus every state the UX review names. Evidence for docs/ACCEPTANCE.md (D1, D2, U2) and docs/UX-REVIEW.md.
 */
const DIR = 'docs/screenshots';
const SCHEMES = ['light', 'dark'] as const;
mkdirSync(DIR, { recursive: true });

const shot = (page: Page, name: string) => page.screenshot({ path: `${DIR}/${name}.png` });
const height = (w: number) => (w < 500 ? 780 : w < 1100 ? 900 : 960);

test("the device matrix: the muster roll, the manager's queue, a run and a payslip at nine widths in light and dark", async ({
  page,
}) => {
  test.setTimeout(1_200_000);
  await page.setViewportSize({ width: 390, height: 780 });
  await signInAs(page, 'foreman');
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: /W1004 Kiptoo/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Half day' }).click();
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: height(w) });
      await goTo(page, '/');
      await shot(page, `muster-${w}-${scheme}`);
    }
  }
  await switchTo(page, 'manager');
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: height(w) });
      await goTo(page, '/');
      await shot(page, `manager-queue-${w}-${scheme}`);
      await goTo(page, '/dashboard');
      await shot(page, `dashboard-${w}-${scheme}`);
    }
  }
  await switchTo(page, 'accountant');
  await goTo(page, '/runs');
  await page
    .getByRole('button', { name: /Prepare run for Ruaka Apartments/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Exceptions' })).toBeVisible();
  const runUrl = page.url();
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: height(w) });
      await page.goto(runUrl);
      await expect(page.getByRole('heading', { name: 'Exceptions' })).toBeVisible();
      await shot(page, `run-${w}-${scheme}`);
    }
  }
  await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
  await signInAsWorker(page, 'W1004', '0700000104');
  await page
    .getByRole('link', { name: /Open payslip/ })
    .first()
    .click();
  await expect(page.locator('main h1').first()).toBeVisible();
  const slipUrl = page.url();
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: height(w) });
      await page.goto(slipUrl);
      await expect(page.locator('main h1').first()).toBeVisible();
      await shot(page, `payslip-${w}-${scheme}`);
    }
  }
});

test('states: sign-in, error, empty, sheet, offline, flagged, confirmed, dialog, details', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 780 });
  await openApp(page);
  await shot(page, 'state-signin-390-light');
  await page.getByLabel('Username').fill('manager');
  await page.getByLabel('PIN').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('That username and PIN do not match.')).toBeVisible();
  await shot(page, 'state-signin-error-390-light');
  await page.getByRole('button', { name: 'Worker', exact: true }).click();
  await shot(page, 'state-signin-worker-390-light');
  await page.getByRole('button', { name: 'Staff', exact: true }).click();
  await page.getByLabel('Username').fill('foreman');
  await page.getByLabel('PIN').fill('246810');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sign out' })).toBeVisible();
  await shot(page, 'state-muster-empty-390-light');
  await page.getByText('Find a worker').click();
  await page.getByLabel('By name or number.').fill('zzz');
  await shot(page, 'state-zero-results-390-light');
  await page.getByLabel('By name or number.').fill('');
  await openDetails(page);
  await shot(page, 'state-demo-details-390-light');
  await page.getByLabel('Pretend there is no signal').check();
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: /W1004 Kiptoo/ }).click();
  await shot(page, 'state-mark-sheet-390-light');
  await page.getByRole('dialog').getByRole('button', { name: 'Late', exact: true }).click();
  await shot(page, 'state-mark-sheet-late-390-light');
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(page.getByText(/Saved on this phone/)).toBeVisible();
  await shot(page, 'state-muster-offline-queued-390-light');
  await openDetails(page);
  await page.getByLabel('Pretend there is no signal').uncheck();
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByText(/Submitted by Peter Otieno/)).toBeVisible();
  await shot(page, 'state-muster-submitted-390-light');
  await goTo(page, '/days');
  await shot(page, 'state-days-390-light');
  await goTo(page, '/advances');
  await shot(page, 'state-advances-390-light');
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Days', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'This page did not load' })).toBeVisible();
  await shot(page, 'state-page-load-error-390-light');
  await context.setOffline(false);
  await switchTo(page, 'manager');
  await shot(page, 'state-manager-queue-390-light');
  await page.getByRole('button', { name: 'Send back' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, 'state-flag-dialog-390-light');
  await page.keyboard.press('Escape');
  await goTo(page, '/review');
  await shot(page, 'state-review-390-light');
  await goTo(page, '/audit');
  await shot(page, 'state-audit-390-light');
  await goTo(page, '/setup');
  await shot(page, 'state-setup-390-light');
  await switchTo(page, 'auditor');
  await goTo(page, '/audit');
  await shot(page, 'state-auditor-audit-390-light');
  await context.clearCookies();
});

test('preferences: forced colours, 200 % text, print', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 780 });
  await signInAs(page, 'foreman');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await goTo(page, '/');
  await shot(page, 'pref-zoom-200-muster-390-light');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await page.emulateMedia({ forcedColors: 'active' });
  await goTo(page, '/');
  await shot(page, 'pref-forced-colors-muster-390');
  await page.emulateMedia({ forcedColors: 'none' });
  await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
  await signInAsWorker(page, 'W1004', '0700000104');
  await page
    .getByRole('link', { name: /Open payslip/ })
    .first()
    .click();
  await page.setViewportSize({ width: 794, height: 1123 });
  await page.emulateMedia({ media: 'print' });
  await shot(page, 'print-payslip-a5');
});
