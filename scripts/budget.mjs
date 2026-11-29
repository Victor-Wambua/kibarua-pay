// Measures what the first screen costs and fails the build if it is over budget.
//   first load = index.html + the scripts and styles it names (the sign-in screen, before anyone touches the form)
//   lazy       = everything else: the screens after sign-in, the server code and the SQLite WebAssembly engine,
//                fetched only when a visitor starts to sign in (docs/DECISIONS.md, ADR 9).
// Budgets (docs/QUALITY-BAR.md section 5): shell JavaScript at most 150 KB gzip, total first-load transfer under 300 KB.
// Usage: node scripts/budget.mjs [--json] (after `npm run build`)
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const dist = new URL('../dist/', import.meta.url).pathname;
const gz = (file) => gzipSync(readFileSync(dist + file)).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

const html = readFileSync(dist + 'index.html', 'utf8');
const named = [...html.matchAll(/(?:src|href)="\.\/([^"]+\.(?:js|css|svg|webmanifest|png))"/g)].map(
  (m) => m[1],
);
const first = { html: gz('index.html'), js: 0, css: 0, other: 0 };
for (const f of named) {
  if (f.endsWith('.js')) first.js += gz(f);
  else if (f.endsWith('.css')) first.css += gz(f);
  else first.other += gz(f);
}
const total = first.html + first.js + first.css + first.other;

const lazy = { js: 0, wasm: 0 };
for (const f of readdirSync(dist + 'assets')) {
  if (f.endsWith('.map') || named.includes(`assets/${f}`)) continue;
  if (f.endsWith('.js')) lazy.js += gz(`assets/${f}`);
  else if (f.endsWith('.wasm')) lazy.wasm += gz(`assets/${f}`);
}
const swBytes = statSync(dist + 'sw.js').size;

const SHELL_JS = 150 * 1024;
const FIRST_LOAD = 300 * 1024;
const out = {
  firstLoad: { html: first.html, js: first.js, css: first.css, other: first.other, total },
  lazy: { js: lazy.js, wasm: lazy.wasm },
  budget: { shellJs: SHELL_JS, firstLoad: FIRST_LOAD },
  serviceWorker: swBytes,
};
if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 2));
else {
  console.log(
    `first load: HTML ${kb(first.html)}, JavaScript ${kb(first.js)} (budget ${kb(SHELL_JS)}), CSS ${kb(first.css)}, icons and manifest ${kb(first.other)}; total ${kb(total)} (budget ${kb(FIRST_LOAD)})`,
  );
  console.log(
    `lazy, after the visitor starts to sign in: JavaScript ${kb(lazy.js)}, SQLite WebAssembly ${kb(lazy.wasm)}`,
  );
}
if (first.js > SHELL_JS || total > FIRST_LOAD) {
  console.error('the first load is over budget');
  process.exit(1);
}
