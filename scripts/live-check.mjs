// Opens the LIVE demo in a fresh browser context (no service worker, no stored data) at 320, 390, 768 and 1440 px, signs in as each
// role, visits every screen of that role, and records: HTTP status of the page, console errors, failed requests, hosts
// contacted, sideways scroll, and that the service worker installed. Writes docs/measurements/LIVE.md and live screenshots.
// Usage: CHROME_PATH=... node scripts/live-check.mjs [url]
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const url = process.argv[2] ?? 'https://victor-wambua.github.io/kibarua-pay/';
const exe = process.env.CHROME_PATH;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
mkdirSync('docs/screenshots', { recursive: true });
const status = (await fetch(url)).status;
const rows = [];
const VIEWS = {
  foreman: ['/', '/days', '/advances', '/more'],
  manager: ['/', '/dashboard', '/runs', '/review', '/audit', '/setup', '/more'],
  accountant: ['/', '/deductions', '/dashboard'],
  owner: ['/', '/runs', '/setup', '/audit'],
  auditor: ['/', '/review', '/runs', '/audit'],
};

for (const width of [320, 390, 768, 1440]) {
  const ctx = await browser.newContext({
    viewport: { width, height: width < 500 ? 780 : 900 },
    serviceWorkers: 'allow',
  });
  const page = await ctx.newPage();
  const errors = [];
  const failed = [];
  const hosts = new Set();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('requestfailed', (r) => failed.push(`${r.url()} ${r.failure()?.errorText}`));
  page.on('request', (r) => hosts.add(new URL(r.url()).host));
  const sideways = [];
  const visit = async (who, paths) => {
    for (const p of paths) {
      await page.goto(`${url}#${p}`);
      await page.locator('main h1').first().waitFor();
      await page.waitForTimeout(250);
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      if (over > 0) sideways.push(`${who} ${p} +${over}px`);
    }
  };
  await page.goto(url);
  await page.getByLabel('Username').focus();
  await page
    .locator('#boot-status')
    .filter({ hasText: 'The demo is ready.' })
    .waitFor({ timeout: 60000 });
  const swReady = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return !!reg.active;
  });
  for (const [who, paths] of Object.entries(VIEWS)) {
    await page.getByLabel('Username').fill(who);
    await page.getByLabel('PIN').fill('246810');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Sign out' }).waitFor();
    await visit(who, paths);
    await page.goto(`${url}#/`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `docs/screenshots/live-${who}-home-${width}.png` });
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  }
  // a worker
  await page.getByRole('button', { name: 'Worker', exact: true }).click();
  await page.getByLabel('Worker number').fill('W1004');
  await page.getByLabel('Phone number').fill('0700000104');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Sign out' }).waitFor();
  await visit('worker W1004', ['/']);
  await page.screenshot({ path: `docs/screenshots/live-worker-home-${width}.png` });
  rows.push({
    width,
    swReady,
    errors: [...new Set(errors)],
    failed,
    hosts: [...hosts].sort(),
    sideways,
  });
  await ctx.close();
}
await browser.close();

const md = `# Live check

${url} answered HTTP ${status}. Fresh browser context per width (no service worker, no stored data), signed in as each of the five staff roles and as a worker,
every screen of every role visited. Run ${new Date().toISOString()} with \`node scripts/live-check.mjs\`.

| Width | Service worker installed | Console errors | Failed requests | Sideways scroll | Hosts contacted |
|---|---|---|---|---|---|
${rows.map((r) => `| ${r.width} | ${r.swReady ? 'yes' : 'no'} | ${r.errors.length ? r.errors.join('; ') : 'none'} | ${r.failed.length ? r.failed.join('; ') : 'none'} | ${r.sideways.length ? r.sideways.join('; ') : 'none'} | ${r.hosts.join(', ')} |`).join('\n')}
`;
writeFileSync('docs/measurements/LIVE.md', md);
console.log(md);
if (
  status !== 200 ||
  rows.some((r) => r.errors.length || r.failed.length || r.sideways.length || !r.swReady)
)
  process.exit(1);
