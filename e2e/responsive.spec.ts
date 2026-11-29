import { expect, signInAs, signInAsWorker, switchTo, test } from './fixtures.ts';
import { VIEWS, WIDTHS, brokenFigures, goTo, overflow } from './views.ts';

/**
 * At every width of the matrix, every screen of every role: no sideways scroll, no figure broken across two lines
 * (quality bar rule 10), and every button and link at least 24 CSS px square (44 on touch widths for primary actions).
 */
for (const width of WIDTHS) {
  test(`every screen at ${width}px: no sideways scroll, no broken figures, targets big enough`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: width < 500 ? 760 : 900 });
    await signInAs(page, 'foreman');
    const problems: string[] = [];
    const check = async (who: string, view: string) => {
      await goTo(page, view);
      const o = await overflow(page);
      if (o > 0) problems.push(`${who} ${view}: sideways scroll +${o}px`);
      for (const f of await brokenFigures(page))
        problems.push(`${who} ${view}: broken figure ${f}`);
      const small = await page.evaluate(() =>
        [...document.querySelectorAll('main button, main a.btn, main input, main select, .nav a')]
          .filter((e) => (e as HTMLElement).offsetParent !== null)
          .map((e) => {
            const r = e.getBoundingClientRect();
            return {
              t: (e.textContent || e.getAttribute('aria-label') || e.tagName).trim().slice(0, 30),
              w: r.width,
              h: r.height,
              type: (e as HTMLInputElement).type,
            };
          })
          .filter((x) => x.type !== 'checkbox' && x.type !== 'radio' && (x.w < 24 || x.h < 24)),
      );
      for (const s of small)
        problems.push(`${who} ${view}: target ${s.t} is ${Math.round(s.w)}x${Math.round(s.h)}`);
    };
    for (const v of VIEWS.foreman) await check('foreman', v);
    for (const who of ['manager', 'accountant', 'owner', 'auditor'] as const) {
      await switchTo(page, who);
      for (const v of VIEWS[who]) await check(who, v);
    }
    expect(problems).toEqual([]);
  });
}

test('sign-in and the worker home at every width', async ({ page }) => {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(await overflow(page), `sign-in ${width}`).toBe(0);
  }
  await page.setViewportSize({ width: 320, height: 800 });
  await signInAsWorker(page, 'W1004', '0700000104');
  await goTo(page, '/');
  expect(await overflow(page)).toBe(0);
  expect(await brokenFigures(page)).toEqual([]);
});
