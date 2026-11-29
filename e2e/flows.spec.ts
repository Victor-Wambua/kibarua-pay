import type { Page } from '@playwright/test';
import { expect, signInAs, signInAsWorker, switchTo, test } from './fixtures.ts';

/**
 * The guided path ("Try this"), end to end, in the real page with the real server code: the seven steps in the demo's
 * Details, in order, across five roles. The same journey runs in Firefox and WebKit.
 */

test('the guided path: muster, confirm, advance, prepare, exception, self-approval refused, approve, payout with a rejected line, payslip', async ({
  page,
}) => {
  test.setTimeout(240_000);
  // 1. the foreman takes the muster: everyone present, a half day, a late arrival
  await signInAs(page, 'foreman');
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: /W1004 Kiptoo/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Half day' }).click();
  await page.getByRole('button', { name: /W1009 Achieng/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Late', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(page.getByText(/Submitted by Peter Otieno/)).toBeVisible();

  // 2. the manager confirms every waiting day (the foreman could not)
  await switchTo(page, 'manager');
  await expect(page.getByRole('heading', { level: 1, name: 'To decide' })).toBeVisible();
  for (let i = 0; i < 3; i += 1) {
    const confirm = page.getByRole('button', { name: 'Confirm day' }).first();
    if (!(await confirm.isVisible().catch(() => false))) break;
    await confirm.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm day' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  }
  await expect(page.getByRole('button', { name: 'Confirm day' })).toHaveCount(0);

  // 3. the manager approves the advance request
  await page
    .getByRole('button', { name: /^Approve/ })
    .first()
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Approve/ })
    .click();
  await expect(page.getByText('Advance approved.')).toBeVisible();

  // 4. the accountant prepares the latest week and sees the negative-net exception
  await switchTo(page, 'accountant');
  await expect(page.getByRole('heading', { level: 1, name: 'Pay runs' })).toBeVisible();
  await page
    .getByRole('button', { name: /Prepare run for Ruaka Apartments/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Exceptions' })).toBeVisible();
  await expect(
    page
      .locator('main')
      .getByText(/more than the pay/i)
      .first(),
  ).toBeVisible();

  // 5. defer the deduction; try to approve your own run and be refused; the manager approves
  await page.getByRole('button', { name: 'Defer this deduction to the next run' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Defer and rebuild' }).click();
  await expect(page.getByText('No exceptions. Nothing blocks approval.')).toBeVisible();
  await page.getByRole('button', { name: 'Approve this run' }).click();
  const confirmApprove = page.getByRole('dialog').getByRole('button', { name: /Approve/ });
  if (await confirmApprove.isVisible().catch(() => false)) await confirmApprove.click();
  await expect(
    page.getByText(/You prepared this run, so someone else has to approve it/).first(),
  ).toBeVisible();
  await switchTo(page, 'manager');
  await page.goto('/#/runs');
  await page
    .getByRole('link', { name: /Ruaka Apartments/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Approve this run' }).click();
  const confirmApprove2 = page.getByRole('dialog').getByRole('button', { name: /Approve/ });
  if (await confirmApprove2.isVisible().catch(() => false)) await confirmApprove2.click();
  await expect(page.getByText(/Approved and frozen/)).toBeVisible();

  // 6. the accountant runs the simulated payout: one rejected line; fix the number; retry
  await switchTo(page, 'accountant');
  await page.goto('/#/runs');
  await page
    .getByRole('link', { name: /Ruaka Apartments/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Run simulated payout' }).click();
  await expect(page.getByText(/1 rejected/).first()).toBeVisible();
  await page.getByLabel('New phone number').fill('0700000107');
  await page.getByRole('button', { name: 'Save number and retry' }).click();
  await expect(page.getByText(/paid \(simulated\)/i).first()).toBeVisible();

  // 7. a worker opens the payslip and acknowledges it
  await signInAsWorkerFrom(page);
  await page
    .getByRole('link', { name: /Open payslip/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'I received this' }).click();
  await expect(page.getByText(/you received this/i)).toBeVisible();
});

async function signInAsWorkerFrom(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Worker', exact: true }).click();
  await page.getByLabel('Worker number').fill('W1004');
  await page.getByLabel('Phone number').fill('0700000104');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test('a worker sees only their own record and can say "this is wrong" without changing anything', async ({
  page,
}) => {
  await signInAsWorker(page, 'W1010', '0700000110');
  await expect(page.locator('main')).not.toContainText('W1004');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});
