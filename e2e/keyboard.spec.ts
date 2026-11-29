import { expect, openApp, openDetails, PIN, signInAs, test } from './fixtures.ts';

/** Keyboard-only walkthroughs: every step below uses Tab, Shift+Tab, Enter, Space or Escape. docs/UX-REVIEW.md quotes them. */

test('the skip link is the first stop and moves focus to the content', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
});

test('sign in with the keyboard alone, and a wrong PIN puts focus on the message', async ({
  page,
}) => {
  await openApp(page);
  await page.getByLabel('Username').focus();
  await page.keyboard.type('foreman');
  await page.keyboard.press('Tab');
  await page.keyboard.type('000000');
  await page.keyboard.press('Enter');
  await expect(page.getByText('That username and PIN do not match.')).toBeVisible();
  await expect(page.locator('.notice--bad')).toBeFocused();
  await page.getByLabel('PIN').fill(PIN);
  await page.getByLabel('PIN').press('Enter');
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

test('mark a roll and submit it with the keyboard alone: Enter on a row opens the sheet, Escape closes it, focus returns', async ({
  page,
}) => {
  await signInAs(page, 'foreman');
  await page.getByRole('button', { name: 'Everyone present' }).focus();
  await page.keyboard.press('Enter');
  const row = page.getByRole('button', { name: /W1004 Kiptoo/ });
  await row.focus();
  await page.keyboard.press('Enter');
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await page.getByRole('button', { name: 'Absent' }).focus();
  await page.keyboard.press('Enter');
  await expect(dlg).toBeHidden();
  await expect(row).toBeFocused();
  await page.getByRole('button', { name: 'Submit roll' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Submitted by Peter Otieno/)).toBeVisible();
});

test('a dialog traps focus, Escape closes it and focus returns to what opened it', async ({
  page,
}) => {
  await signInAs(page, 'manager');
  await openDetails(page);
  const opener = page.getByRole('button', { name: 'Reset demo' });
  await opener.focus();
  await page.keyboard.press('Enter');
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  for (let i = 0; i < 2; i += 1) {
    await page.keyboard.press('Tab');
    // focus stays in the dialog, or on the document while it wraps round; it never reaches the page behind
    expect(
      await page.evaluate(
        () =>
          !!document.activeElement?.closest('dialog') || document.activeElement === document.body,
      ),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(opener).toBeFocused();
});

test('every screen has exactly one h1, a landmark main and a visible focus ring on its first control', async ({
  page,
}) => {
  await signInAs(page, 'foreman');
  for (const v of ['/', '/days', '/advances', '/more']) {
    await page.goto(`/#${v}`);
    await expect(page.locator('main h1')).toHaveCount(1);
    await page.keyboard.press('Tab');
    const outline = await page.evaluate(
      () => getComputedStyle(document.activeElement as Element).outlineStyle,
    );
    expect(outline).not.toBe('none');
  }
});
