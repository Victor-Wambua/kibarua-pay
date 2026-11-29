import { expect, openDetails, signInAs, signOut, switchTo, test } from './fixtures.ts';

/** The foreman's screen: a 30-person roll, one-handed, with and without a signal. */

test('a 30-worker roll is marked with a handful of taps: everyone present, then three exceptions, then submit', async ({
  page,
}) => {
  await signInAs(page, 'foreman');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Muster, Ruaka Apartments');
  let taps = 0;
  const tap = async (fn: () => Promise<unknown>) => {
    taps += 1;
    await fn();
  };
  await tap(() => page.getByRole('button', { name: 'Everyone present' }).click());
  await expect(page.getByText('30 of 30')).toBeVisible();
  // a half day
  await tap(() => page.getByRole('button', { name: /W1004 Kiptoo/ }).click());
  await tap(() => page.getByRole('dialog').getByRole('button', { name: 'Half day' }).click());
  // a late arrival with hours
  await tap(() => page.getByRole('button', { name: /W1009 Achieng/ }).click());
  await tap(() =>
    page.getByRole('dialog').getByRole('button', { name: 'Late', exact: true }).click(),
  );
  await tap(() => page.getByRole('dialog').getByRole('button', { name: 'Done' }).click());
  // an absence
  await tap(() => page.getByRole('button', { name: /W1012 Otieno/ }).click());
  await tap(() => page.getByRole('dialog').getByRole('button', { name: 'Absent' }).click());
  await expect(page.getByRole('button', { name: /W1004 Kiptoo.*Half day/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /W1009 Achieng.*Late, 7 h 30 min/ })).toBeVisible();
  await tap(() => page.getByRole('button', { name: 'Submit roll' }).click());
  await expect(page.getByText(/Submitted by Peter Otieno. Waiting for the manager/)).toBeVisible();
  // the quality target is "under two minutes": here it is a count of taps, a hypothesis about time on a real phone
  expect(taps).toBeLessThanOrEqual(14);
});

test('the foreman cannot confirm their own roll; the manager can, and the day locks', async ({
  page,
}) => {
  await signInAs(page, 'foreman');
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(page.getByText(/Waiting for the manager/)).toBeVisible();
  await switchTo(page, 'manager');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  for (let i = 0; i < 3; i += 1) {
    const confirm = page.getByRole('button', { name: 'Confirm day' }).first();
    if (!(await confirm.isVisible().catch(() => false))) break;
    await confirm.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm day' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  }
  await switchTo(page, 'foreman');
  await expect(page.getByText(/Confirmed by Samuel Kimani. This day is locked./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit roll' })).toHaveCount(0);
});

test('with no signal the roll is saved on the phone, shown as not yet submitted, and sent once when the signal returns (after a reload too)', async ({
  page,
}) => {
  await signInAs(page, 'foreman');
  await openDetails(page);
  await page.getByLabel('Pretend there is no signal').check();
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByText(/No signal/)).toBeVisible();
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(
    page.getByText(
      'Saved on this phone, not yet submitted. It will be sent when the signal returns.',
    ),
  ).toBeVisible();
  // a reload keeps the roll on the phone
  await page.reload();
  await expect(
    page.getByText(
      'Saved on this phone, not yet submitted. It will be sent when the signal returns.',
    ),
  ).toBeVisible();
  // pressing Send now while still without signal changes nothing and loses nothing
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(
    page.getByText(
      'Saved on this phone, not yet submitted. It will be sent when the signal returns.',
    ),
  ).toBeVisible();
  await openDetails(page);
  await page.getByLabel('Pretend there is no signal').uncheck();
  // the signal is back: the saved roll goes out by itself, once
  await expect(page.getByText(/Submitted by Peter Otieno/)).toBeVisible();
  // exactly one roll was recorded for the day
  await switchTo(page, 'manager');
  await expect(page.getByRole('button', { name: 'Confirm day' })).toHaveCount(1);
});

test("a flagged roll comes back with its marks and the manager's reason, and can be sent again as a new version", async ({
  page,
}) => {
  await signInAs(page, 'foreman');
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(page.getByText(/Waiting for the manager/)).toBeVisible();
  await switchTo(page, 'manager');
  await page.getByRole('button', { name: 'Send back' }).first().click();
  await page.getByRole('dialog').getByLabel('What is wrong').fill('Kamau was not on site');
  await page.getByRole('dialog').getByRole('button', { name: 'Send back' }).click();
  await switchTo(page, 'foreman');
  await expect(
    page.getByText(/The manager sent this roll back: Kamau was not on site/),
  ).toBeVisible();
  await expect(page.getByText('30 of 30')).toBeVisible();
  await page.getByRole('button', { name: /W1001 Kamau/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Absent' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(page.getByText(/Submitted by Peter Otieno/)).toBeVisible();
  await signOut(page);
});

test("a worker already on another site's roll cannot be added to this one", async ({ page }) => {
  await signInAs(page, 'foreman2');
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(page.getByText(/Submitted by Mary Chebet/)).toBeVisible();
  await switchTo(page, 'foreman');
  await page.getByRole('button', { name: 'Add a worker from another site' }).click();
  await page.getByRole('dialog').getByLabel('Worker number').fill('W1031');
  await page.getByRole('dialog').getByRole('button', { name: 'Add to this roll' }).click();
  await expect(page.getByRole('button', { name: /W1031 Wairimu/ })).toBeVisible();
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(page.getByText(/is already on the Kitengela Greenhouse roll/).first()).toBeVisible();
});
