// Lab measurements for docs/ACCEPTANCE.md: bundle sizes, and load and interaction timing on a
// throttled profile (CPU 4x slower, Slow 4G, then offline). Needs `npm run build` and a running
// `npm run preview` on :4405. Usage: CHROME_PATH=... node scripts/measure.mjs
import { chromium } from '@playwright/test';
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:4405';
const exe = process.env.CHROME_PATH;

// ---- bundle sizes (first load versus lazy) ----------------------------------------------------------
const gz = (name) =>
  gzipSync(readFileSync(new globalThis.URL(`../dist/${name}`, import.meta.url).pathname)).length;
const indexHtml = readFileSync(
  new globalThis.URL('../dist/index.html', import.meta.url).pathname,
  'utf8',
);
const firstNames = [
  ...indexHtml.matchAll(/(?:src|href)="\.\/([^"]+\.(?:js|css|svg|webmanifest|png))"/g),
].map((m) => m[1]);
const allAssets = readdirSync(
  new globalThis.URL('../dist/assets', import.meta.url).pathname,
).filter((f) => !f.endsWith('.map'));
const sum = (names) => names.reduce((s, n) => s + gz(n), 0);
const bundle = {
  firstLoadJsGzip: sum(firstNames.filter((n) => n.endsWith('.js'))),
  firstLoadCssGzip: sum(firstNames.filter((n) => n.endsWith('.css'))),
  firstLoadHtmlGzip: gz('index.html'),
  firstLoadTotalGzip: gz('index.html') + sum(firstNames),
  lazyJsGzip: sum(
    allAssets
      .filter((f) => f.endsWith('.js') && !firstNames.includes(`assets/${f}`))
      .map((f) => `assets/${f}`),
  ),
  lazyWasmGzip: sum(allAssets.filter((f) => f.endsWith('.wasm')).map((f) => `assets/${f}`)),
};

// ---- timing ---------------------------------------------------------------------------------------
const PROFILES = {
  unthrottled: { cpu: 1, net: null },
  'cpu4x-slow4g': {
    cpu: 4,
    net: {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    },
  },
};

const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const results = {};

async function observe(page) {
  await page.addInitScript(() => {
    window.__m = { lcp: 0, cls: 0, inp: 0, events: [] };
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) window.__m.lcp = e.startTime;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (e.interactionId) window.__m.events.push(e.duration);
      }
      window.__m.inp = Math.max(0, ...window.__m.events);
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  });
}

for (const [name, prof] of Object.entries(PROFILES)) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu });
  if (prof.net) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', prof.net);
  }
  await observe(page);
  const t0 = Date.now();
  await page.goto(URL_BASE + '/', { waitUntil: 'commit' });
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  const signInPainted = Date.now() - t0;
  // First load: what the page fetched for the sign-in screen alone, before anyone touches it.
  await page.waitForTimeout(2500);
  const transferSignIn = await page.evaluate(() =>
    performance.getEntriesByType('resource').reduce((s, r) => s + (r.encodedBodySize || 0), 0),
  );
  const tTouch = Date.now();
  await page.getByLabel('Username').focus();
  await page
    .locator('#boot-status')
    .filter({ hasText: 'The demo is ready.' })
    .waitFor({ timeout: 120000 });
  const demoReady = Date.now() - tTouch;
  const marks = await page.evaluate(() =>
    Object.fromEntries(
      performance.getEntriesByType('mark').map((m) => [m.name, Math.round(m.startTime)]),
    ),
  );
  const transfer = await page.evaluate(() =>
    performance.getEntriesByType('resource').reduce((s, r) => s + (r.encodedBodySize || 0), 0),
  );
  const tSign = Date.now();
  await page.getByLabel('Username').fill('manager');
  await page.getByLabel('PIN').fill('246810');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('main h1').first().waitFor({ timeout: 120000 });
  const signInToOverview = Date.now() - tSign;
  // navigate between screens: how long a tap takes to show the next screen
  const nav = [];
  for (const name of ['Overview', 'Pay runs', 'Review', 'To decide']) {
    const t = Date.now();
    await page.getByRole('link', { name, exact: true }).first().click();
    await page.locator('main h1').first().waitFor({ timeout: 60000 });
    await page.waitForFunction(
      () => !document.querySelector('main')?.textContent?.includes('Loading'),
    );
    nav.push(Date.now() - t);
  }
  await page.waitForTimeout(500);
  const vitals = await page.evaluate(() => ({
    lcp: Math.round(window.__m.lcp),
    cls: Number(window.__m.cls.toFixed(4)),
    inp: Math.round(window.__m.inp),
  }));
  results[name] = {
    signInPaintedMs: signInPainted,
    engineReadyAfterFirstTouchMs: demoReady,
    signInToOverviewMs: signInToOverview,
    screenChangeMs: nav,
    vitals,
    marks,
    transferBytesSignInScreen: transferSignIn,
    transferBytesWithEngine: transfer,
  };
  if (name === 'cpu4x-slow4g') {
    // offline: the service worker must already hold the app
    await page.waitForFunction(
      async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
    );
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    const t = Date.now();
    await page.reload({ waitUntil: 'commit' });
    await page.getByRole('button', { name: 'Sign out' }).waitFor({ timeout: 120000 });
    results.offlineReloadWithSessionMs = Date.now() - t;
  }
  await ctx.close();
}
await browser.close();

const out = {
  measuredAt: new Date().toISOString(),
  viewport: '390x844 @2x, mobile emulation',
  bundle,
  results,
};
mkdirSync(new globalThis.URL('../docs/measurements', import.meta.url).pathname, {
  recursive: true,
});
writeFileSync(
  new globalThis.URL(
    process.env.BASE_URL
      ? '../docs/measurements/performance-live.json'
      : '../docs/measurements/performance.json',
    import.meta.url,
  ).pathname,
  JSON.stringify(out, null, 2),
);
console.log(JSON.stringify(out, null, 2));
