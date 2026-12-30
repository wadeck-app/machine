// Regenerates icons/icon-{16,32,48,128}.png (committed). Run only when the icon changes: node scripts/make-icons.mjs [--chrome <chrome.exe>]
// Why PNG: Chrome manifest icons do not accept SVG. Why Chrome: nothing in node_modules rasterizes; the installed Chrome (headless, no window, throwaway
// profile) draws the SVG on a canvas and Node writes the PNG. Needs Chrome >= 112 with --remote-debugging-port. Nothing is installed.
// Artwork: the `fingerprint` icon of lucide (ISC license, Copyright Lucide Contributors and Cole Bemis, see node_modules/lucide-react/LICENSE), read from the
// installed lucide-react at run time; white stroke on the app primary blue (#2563eb) rounded square.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../icons');
const SIZES = [16, 32, 48, 128];
const PORT = 9341;

const argIdx = process.argv.indexOf('--chrome');
// violations-suppress: shared/no-out-of-repo-path default Chrome location of the dev machine, --chrome overrides and the failure says so
const chromePath = argIdx > 0 ? process.argv[argIdx + 1] : 'C:/Program Files/Google/Chrome/Application/chrome.exe';
if (chromePath === undefined) throw new Error('--chrome needs a path');

const require = createRequire(import.meta.url);
const file = require.resolve('lucide-react/dist/esm/icons/fingerprint.js');
const paths = [...readFileSync(file, 'utf8').matchAll(/\["path",\s*\{\s*d:\s*"([^"]+)"/g)].map(m => m[1]);
if (paths.length === 0) throw new Error(`no path found in ${file}: the lucide-react file format changed, update this script`);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="-6 -6 36 36"><rect x="-6" y="-6" width="36" height="36" rx="8" fill="#2563eb"/><g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths.map(d => `<path d="${d}"/>`).join('')}</g></svg>`;

const profile = mkdtempSync(join(tmpdir(), 'machine-icons-'));
const chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
try {
  let ver;
  for (let i = 0; i < 40 && !ver; i++) {
    await new Promise(r => setTimeout(r, 250));
    ver = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json(), () => undefined);
  }
  if (ver === undefined) throw new Error(`Chrome did not open its debugging port at ${chromePath}: pass --chrome <path to chrome.exe>`);
  const page = ver.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => (ws.onopen = r));
  const pending = new Map();
  let id = 0;
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) pending.get(m.id)(m);
  };
  const send = (method, params) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  mkdirSync(out, { recursive: true });
  for (const size of SIZES) {
    const expression = `new Promise((ok, ko) => { const img = new Image(); img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${size}; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, ${size}, ${size}); ok(c.toDataURL('image/png')); }; img.onerror = () => ko(new Error('svg did not load')); img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(${JSON.stringify(svg)}); })`;
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const url = r.result?.result?.value;
    if (typeof url !== 'string') throw new Error(`rendering ${size}px failed: ${JSON.stringify(r.result?.exceptionDetails ?? r)}`);
    writeFileSync(join(out, `icon-${size}.png`), Buffer.from(url.split(',')[1], 'base64'));
    console.log(`wrote icons/icon-${size}.png`);
  }
  ws.close();
} finally {
  chrome.kill();
  await new Promise(r => setTimeout(r, 500));
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(0);
