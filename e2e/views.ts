import type { Page } from '@playwright/test';
import { expect } from './fixtures.ts';

/** Every screen of the app, by role. Dynamic ones (a run, a payslip) are reached by following a link. */
export const VIEWS = {
  foreman: ['/', '/days', '/advances', '/more'],
  manager: ['/', '/dashboard', '/runs', '/review', '/audit', '/setup', '/more'],
  accountant: ['/', '/deductions', '/dashboard'],
  owner: ['/', '/runs', '/setup', '/audit'],
  auditor: ['/', '/review', '/runs', '/audit'],
  worker: ['/'],
} as const;

export const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920] as const;

export async function goTo(page: Page, view: string): Promise<void> {
  await page.goto(`/#${view}`);
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.waitForFunction(
    () => !document.querySelector('main')?.textContent?.includes('Loading…'),
  );
  await page.waitForTimeout(250);
}

/** Sideways overflow in CSS pixels; zero means the page fits. */
export const overflow = (page: Page): Promise<number> =>
  page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));

/**
 * Figures that a line break splits ("2,80" over "0"). Every run of digits and commas in the visible text is measured with a
 * Range; more than one distinct line top means the figure was broken. Returns the offending texts.
 */
export function brokenFigures(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    const walker = document.createTreeWalker(
      document.querySelector('main') as Node,
      NodeFilter.SHOW_TEXT,
    );
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? '';
      const parent = (n as Text).parentElement;
      if (
        !parent ||
        parent.closest('[hidden], dialog:not([open])') ||
        getComputedStyle(parent).visibility === 'hidden'
      )
        continue;
      for (const m of text.matchAll(/\d[\d,.]*\d|\d/g)) {
        const r = document.createRange();
        r.setStart(n, m.index ?? 0);
        r.setEnd(n, (m.index ?? 0) + m[0].length);
        const tops = new Set(
          [...r.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.top)),
        );
        if (tops.size > 1) bad.push(`${m[0]} in "${text.trim().slice(0, 40)}"`);
      }
    }
    return bad;
  });
}
