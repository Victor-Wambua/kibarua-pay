import { test as base, expect, type Page } from '@playwright/test';

export const PIN = '246810';

/**
 * Every request the page makes is recorded by host. The only host allowed is this site: nothing third-party at runtime,
 * and no payment gateway of any kind (CI never calls one). `hosts` is asserted in e2e/hosts.spec.ts and written to
 * docs/measurements/hosts.txt.
 */
export const test = base.extend<{ hosts: Set<string>; errors: string[] }>({
  hosts: [
    async ({ page }, use) => {
      const hosts = new Set<string>();
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
        hosts.add(url.host);
        if (!/^localhost(:\d+)?$/.test(url.host)) return route.abort('blockedbyclient');
        return route.continue();
      });
      await use(hosts);
      expect([...hosts].filter((h) => !/^localhost(:\d+)?$/.test(h))).toEqual([]);
    },
    { auto: true },
  ],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(`console: ${m.text()}`);
      });
      await use(errors);
      expect(errors, 'no console errors').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** Open the page and touch the sign-in form, which is what starts fetching the database engine; wait until it is ready. */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  // A session from earlier in the same tab is resumed on load; sign it out so every helper starts from the sign-in page.
  const resumed = page.getByRole('banner').getByRole('button', { name: 'Sign out' });
  await page.getByLabel('Username').or(resumed).first().waitFor();
  if (await resumed.isVisible()) {
    await resumed.click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  }
  await page.getByLabel('Username').focus();
  await expect(page.locator('#boot-status')).toHaveText('The demo is ready.', { timeout: 60_000 });
}

/** Open the Details disclosure in the demo banner (Try this, Reset demo, Source, the no-signal switch). */
export async function openDetails(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Details' });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

export async function signInAs(page: Page, username: string): Promise<void> {
  await openApp(page);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('PIN').fill(PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sign out' })).toBeVisible();
}

export async function signInAsWorker(page: Page, workerNo: string, phone: string): Promise<void> {
  await openApp(page);
  await page.getByRole('button', { name: 'Worker', exact: true }).click();
  await page.getByLabel('Worker number').fill(workerNo);
  await page.getByLabel('Phone number').fill(phone);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sign out' })).toBeVisible();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
}

/** Sign out and in as someone else in the same browser (the demo keeps one database per browser). */
export async function switchTo(page: Page, username: string): Promise<void> {
  await signOut(page);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('PIN').fill(PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sign out' })).toBeVisible();
}
