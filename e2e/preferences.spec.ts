import { expect, openApp, signInAs, signInAsWorker, test } from './fixtures.ts';
import { brokenFigures, goTo, overflow } from './views.ts';

test('forced colours (Windows high contrast): the app is usable and the focus ring stays visible', async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await signInAs(page, 'foreman');
  await expect(page.getByRole('button', { name: /W1001 Kamau/ })).toBeVisible();
  await page.locator('main').getByRole('button', { name: 'Everyone present' }).waitFor();
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(
    () => getComputedStyle(document.activeElement as Element).outlineStyle,
  );
  expect(ring).not.toBe('none');
  // a status is still a word in forced colours
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await expect(page.locator('.chip--present').first()).toHaveText('Present');
});

test('reduced motion: nothing animates', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signInAs(page, 'foreman');
  const dur = await page.evaluate(
    () => getComputedStyle(document.querySelector('.btn') as Element).transitionDuration,
  );
  expect(parseFloat(dur)).toBeLessThan(0.01);
});

test('more contrast: muted text becomes full-strength ink', async ({ page }) => {
  await page.emulateMedia({ contrast: 'more' } as never);
  await signInAs(page, 'manager');
  const [ink, muted] = await page.evaluate(() => [
    getComputedStyle(document.body).color,
    getComputedStyle(document.querySelector('.muted') ?? document.body).color,
  ]);
  expect(muted).toBe(ink);
});

test('text at 200 %: the muster roll and the pay run keep every control and lose nothing (reflow)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await signInAs(page, 'foreman');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await goTo(page, '/');
  expect(await overflow(page)).toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: 'Everyone present' })).toBeVisible();
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await expect(page.getByRole('button', { name: 'Submit roll' })).toBeVisible();
  expect(await brokenFigures(page)).toEqual([]);
});

test('print: a payslip prints as a document: no navigation, no demo bar, no buttons, and fits A5', async ({
  page,
}) => {
  await signInAsWorker(page, 'W1004', '0700000104');
  await page
    .getByRole('link', { name: /Open payslip/ })
    .first()
    .click();
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.nav')).toBeHidden();
  await expect(page.locator('.demo-bar')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print' })).toBeHidden();
  const pdf = await page.pdf({ preferCSSPageSize: true });
  expect(pdf.length).toBeGreaterThan(1000);
  // preferCSSPageSize: the sheet is the A5 the stylesheet asks for (148 x 210 mm)
  const size = await page.evaluate(() => {
    const walk = (rules: CSSRuleList): string[] =>
      [...rules].flatMap((r) =>
        r instanceof CSSPageRule
          ? [r.cssText]
          : 'cssRules' in r
            ? walk((r as CSSGroupingRule).cssRules)
            : [],
      );
    return [...document.styleSheets].flatMap((sh) => walk(sh.cssRules)).join(' ');
  });
  expect(size.toLowerCase()).toContain('a5');
});

test('dark and light both keep a status as a word with a shape, not colour alone', async ({
  page,
}) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await signInAs(page, 'foreman');
    await page.getByRole('button', { name: 'Everyone present' }).click();
    const chip = page.locator('.chip--present').first();
    await expect(chip).toHaveText('Present');
    const before = await chip.evaluate((e) => getComputedStyle(e, '::before').backgroundColor);
    expect(before).not.toBe('rgba(0, 0, 0, 0)');
    await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  }
});

test('orientation change keeps what was marked: portrait to landscape and back', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, 'foreman');
  await page.getByRole('button', { name: 'Everyone present' }).click();
  await page.getByRole('button', { name: /W1004 Kiptoo/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Absent' }).click();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole('button', { name: /W1004 Kiptoo.*Absent/ })).toBeVisible();
  expect(await overflow(page)).toBe(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: /W1004 Kiptoo.*Absent/ })).toBeVisible();
  await expect(page.getByText('30 of 30')).toBeVisible();
});

test('fields ask the phone for the right keyboard and autofill: inputmode, autocomplete and enterkeyhint', async ({
  page,
}) => {
  await openApp(page);
  await expect(page.getByLabel('Username')).toHaveAttribute('autocomplete', 'username');
  await expect(page.getByLabel('PIN')).toHaveAttribute('inputmode', 'numeric');
  await expect(page.getByLabel('PIN')).toHaveAttribute('autocomplete', 'current-password');
  await page.getByRole('button', { name: 'Worker', exact: true }).click();
  await expect(page.getByLabel('Phone number')).toHaveAttribute('inputmode', 'tel');
  await expect(page.getByLabel('Phone number')).toHaveAttribute('autocomplete', 'tel');
  await signInAs(page, 'foreman');
  await page.goto('/#/advances');
  await expect(page.getByLabel('Amount', { exact: true })).toHaveAttribute('inputmode', 'numeric');
});
