import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, signInAs, switchTo, test } from './fixtures.ts';
import { VIEWS, goTo } from './views.ts';

/**
 * Runs axe (WCAG 2.2 A and AA rules plus best practice) on every view at 320 and 1440 CSS px, in light and dark. Zero serious
 * or critical violations are allowed; anything lesser is listed in docs/measurements/axe.json, which ACCEPTANCE.md quotes.
 */
const WIDTHS = [320, 1440] as const;
const SCHEMES = ['light', 'dark'] as const;

interface Run {
  view: string;
  width: number;
  scheme: string;
  violations: { id: string; impact: string; nodes: number; help: string }[];
}
const results: Run[] = [];

async function scan(page: Page, view: string, width: number, scheme: string): Promise<void> {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  results.push({
    view,
    width,
    scheme,
    violations: r.violations.map((v) => ({
      id: v.id,
      impact: v.impact ?? 'minor',
      nodes: v.nodes.length,
      help: v.help,
    })),
  });
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    bad.map(
      (v) =>
        `${v.id} (${v.impact}) at ${view}: ${v.nodes
          .map((n) => n.target.join(' '))
          .slice(0, 3)
          .join(' | ')}`,
    ),
  ).toEqual([]);
}

for (const width of WIDTHS) {
  for (const scheme of SCHEMES) {
    test(`axe: every view at ${width}px, ${scheme}`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width, height: width < 500 ? 740 : 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
      await scan(page, 'sign-in', width, scheme);
      await signInAs(page, 'foreman');
      for (const v of VIEWS.foreman) {
        await goTo(page, v);
        await scan(page, `foreman ${v}`, width, scheme);
      }
      // the mark sheet is a dialog and is part of the view
      await goTo(page, '/');
      await page.getByRole('button', { name: /W1001 Kamau/ }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await scan(page, 'foreman mark sheet', width, scheme);
      await page.keyboard.press('Escape');
      for (const who of ['manager', 'accountant', 'owner', 'auditor'] as const) {
        await switchTo(page, who);
        for (const v of VIEWS[who]) {
          await goTo(page, v);
          await scan(page, `${who} ${v}`, width, scheme);
        }
      }
      // a run and a payslip, reached by following links as the manager
      await switchTo(page, 'manager');
      await goTo(page, '/runs');
      await page
        .getByRole('link', { name: /Open run for/ })
        .first()
        .click();
      await expect(page.locator('main h1').first()).toBeVisible();
      await scan(page, 'manager run detail', width, scheme);
      await signInAsWorkerAgain(page);
      await goTo(page, '/');
      await scan(page, 'worker home', width, scheme);
      await page
        .getByRole('link', { name: /Open payslip/ })
        .first()
        .click();
      await expect(page.locator('main h1').first()).toBeVisible();
      await scan(page, 'worker payslip', width, scheme);
    });
  }
}

async function signInAsWorkerAgain(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Worker', exact: true }).click();
  await page.getByLabel('Worker number').fill('W1004');
  await page.getByLabel('Phone number').fill('0700000104');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test.afterAll(() => {
  mkdirSync('docs/measurements', { recursive: true });
  const rest = results.flatMap((r) =>
    r.violations.map((v) => ({ ...v, where: `${r.view} ${r.width}px ${r.scheme}` })),
  );
  writeFileSync(
    'docs/measurements/axe.json',
    JSON.stringify({ runs: results.length, violations: rest }, null, 2),
  );
});
