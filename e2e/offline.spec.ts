import { expect, openApp, signInAs, test } from './fixtures.ts';

test('after one visit the app opens offline with the session intact, and a roll marked offline survives', async ({
  page,
  context,
}) => {
  await signInAs(page, 'foreman');
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
  );
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByText(/No signal/)).toBeVisible();
  await expect(page.getByText('30 of 30')).toBeVisible();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(
    page.getByText(
      'Saved on this phone, not yet submitted. It will be sent when the signal returns.',
    ),
  ).toBeVisible();
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByText(/Submitted by Peter Otieno/)).toBeVisible();
});

test('a page that needs the server says so when there is no signal, and nothing is lost', async ({
  page,
  context,
}) => {
  await signInAs(page, 'foreman');
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
  );
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Advances', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'This page did not load' })).toBeVisible();
  await expect(page.getByText(/could not reach its data/)).toBeVisible();
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Advances' })).toBeVisible();
});

test('the page keeps working when browser storage is blocked, and says its changes will not be kept', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      get: () => {
        throw new Error('blocked');
      },
    });
  });
  await openApp(page);
  await page.getByLabel('Username').fill('manager');
  await page.getByLabel('PIN').fill('246810');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.locator('#persist-note')).toContainText('not saving this demo', {
    timeout: 10_000,
  });
});

test('Reset demo restores the starting data and clears what is stored on the phone', async ({
  page,
}) => {
  await signInAs(page, 'foreman');
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: 'Submit roll' }).click();
  await expect(page.getByText(/Submitted by Peter Otieno/)).toBeVisible();
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Reset demo' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reset demo' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await signInAs(page, 'foreman');
  await expect(page.getByText('No roll yet for this day.')).toBeVisible();
});
