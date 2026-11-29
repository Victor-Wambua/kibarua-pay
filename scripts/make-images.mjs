// Renders the app icons (192 and 512) and the 1280x640 social preview from small SVG sources with the Chromium that
// Playwright drives. Run: CHROME_PATH=... node scripts/make-images.mjs
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

const exe = process.env.CHROME_PATH;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const icon = readFileSync(new URL('../web/public/favicon.svg', import.meta.url), 'utf8');

async function render(html, width, height, out) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.screenshot({ path: out });
  await page.close();
}

for (const size of [192, 512]) {
  await render(
    `<body style="margin:0">${icon.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`,
    size,
    size,
    new URL(`../web/public/icon-${size}.png`, import.meta.url).pathname,
  );
}

const rows = [
  ['W1001', 'Kamau', 'Mason', 'present', 'Present'],
  ['W1002', 'Odhiambo', 'Mason', 'half', 'Half day'],
  ['W1003', 'Mutua', 'Mason', 'late', 'Late, 7 h'],
  ['W1004', 'Kiptoo', 'Mason', 'present', 'Present, 10 h'],
  ['W1005', 'Wafula', 'Mason', 'absent', 'Absent'],
];
const colour = {
  present: ['#1b6338', '#dfeee3'],
  half: ['#1e4e8c', '#e1eaf6'],
  late: ['#7a4f00', '#f6e9c8'],
  absent: ['#a1252b', '#f8e1e0'],
};
const shape = {
  present: (c) =>
    `<span style="display:inline-block;width:14px;height:14px;border-radius:50%;background:${c}"></span>`,
  half: (c) =>
    `<span style="display:inline-block;width:14px;height:14px;border-radius:50%;border:2px solid ${c};background:linear-gradient(90deg,${c} 50%,transparent 50%);box-sizing:border-box"></span>`,
  late: (c) =>
    `<span style="display:inline-block;width:11px;height:11px;background:${c};transform:rotate(45deg);margin:0 2px"></span>`,
  absent: (c) =>
    `<span style="display:inline-block;width:14px;height:14px;position:relative"><i style="position:absolute;left:6px;top:-1px;width:3px;height:16px;background:${c};transform:rotate(45deg)"></i><i style="position:absolute;left:6px;top:-1px;width:3px;height:16px;background:${c};transform:rotate(-45deg)"></i></span>`,
};
const social = `<!doctype html><html><body style="margin:0;width:1280px;height:640px;background:#f2efe6;font-family:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif;color:#1c211f;position:relative;overflow:hidden">
<div style="position:absolute;left:72px;top:60px;display:flex;align-items:center;gap:20px">
  ${icon.replace('<svg ', '<svg width="84" height="84" ')}
  <div style="font-size:60px;font-weight:700;letter-spacing:-0.02em">Kibarua <span style="color:#a2410f">Pay</span></div>
</div>
<div style="position:absolute;left:72px;top:190px;width:560px;font-size:50px;line-height:1.14;font-weight:600">Who worked, who confirmed it, and what each worker is owed.</div>
<div style="position:absolute;left:72px;top:410px;width:540px;font-family:system-ui,sans-serif;font-size:25px;line-height:1.4;color:#474f4b">A muster roll, two-person checks, pay runs and payslips. A demo with invented data. The payout is simulated.</div>
<div style="position:absolute;left:72px;bottom:44px;font-family:ui-monospace,Menlo,monospace;font-size:22px;color:#474f4b">TypeScript · Hono · SQLite in the browser</div>
<div style="position:absolute;right:56px;top:84px;width:540px;font-family:system-ui,sans-serif;font-variant-numeric:tabular-nums;background:#fbfaf5;border:2px solid #6a6759;border-radius:4px">
  <div style="font-size:17px;letter-spacing:.06em;text-transform:uppercase;color:#474f4b;border-bottom:2px solid #1c211f;padding:14px 18px">Muster, Ruaka Apartments · Fri 27 Nov</div>
  ${rows
    .map(
      ([no, name, role, k, word]) =>
        `<div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid #d2cbb8"><div><span style="font-family:ui-monospace,Menlo,monospace;color:#474f4b;font-size:18px">${no}</span> <b style="font-size:23px">${name}</b><div style="font-size:15px;color:#474f4b">${role}</div></div><div style="display:flex;align-items:center;gap:9px;background:${colour[k][1]};color:${colour[k][0]};border:1px solid ${colour[k][0]};padding:5px 12px;font-size:19px;font-weight:700">${shape[k](colour[k][0])}${word}</div></div>`,
    )
    .join('')}
  <div style="padding:16px 18px;font-size:19px;color:#1b6338;font-weight:700">Confirmed by Samuel Kimani. The day is locked.</div>
</div>
</body></html>`;
await render(social, 1280, 640, new URL('../docs/social-preview.png', import.meta.url).pathname);
await browser.close();
