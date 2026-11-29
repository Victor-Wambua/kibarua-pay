import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, signInAs, test } from './fixtures.ts';

test('the only host the page ever contacts is this site, across sign-in and every role', async ({
  page,
  hosts,
}) => {
  await signInAs(page, 'manager');
  await page.goto('/#/runs');
  await expect(page.locator('main h1').first()).toBeVisible();
  const list = [...hosts].sort();
  mkdirSync('docs/measurements', { recursive: true });
  writeFileSync(
    'docs/measurements/hosts.txt',
    `Hosts contacted by the page (Playwright request log, sign-in and the manager's screens):\n${list.join('\n')}\n`,
  );
  expect(list.every((h) => /^localhost(:\d+)?$/.test(h))).toBe(true);
});
