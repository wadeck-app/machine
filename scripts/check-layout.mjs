#!/usr/bin/env node
// Real-browser layout check of the tables of the module (jsdom cannot see wrapping).
//
// Usage: node scripts/check-layout.mjs <dev server url> [--with-real] [--shots <dir>]
//   <dev server url>  the running `app-core-cli dev packages/app-module-machine --port <p> --ab-tests --scenarios`, e.g. http://127.0.0.1:5477
//   --with-real       also load the pages that have no scenario (Allowed, Activity): they show the data of the REAL local daemon (read only), so their result depends on this machine
//   --shots <dir>     one PNG per (case, width) is written there (absolute path)
//
// Driven by the `agent-browser` CLI (headless, one named session, always closed). Exit code: 0 all checks pass, 1 a check failed (the cell text and widths are printed),
// 2 usage or tool error. A page where no table is found is a failure, never a skip.
process.noDeprecation = true;
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const WIDTHS = [1280, 1024];
// Columns whose cell must stay on ONE line, everywhere (a short value: names, times, counts, buttons).
// `Command` is the only column that may wrap, and only its command text, and only when that text is longer than the cell (its notes and buttons never wrap).
// `Status` (Candidacies) is a headline made to wrap at its spaces ("the column that gives way", CandidaciesTable.tsx), the buttons next to it never wrap.
const WRAP_OK = new Set(['Command', 'Status']);

/** The pages: a scenario of the dock and a route. `real`: no scenario, the real daemon answers. */
const CASES = [
  { name: 'requests-notices', scenario: 'requests-notices', route: '/modules/machine/requests' },
  { name: 'requests-two-peers', scenario: 'requests-two-peers', route: '/modules/machine/requests' },
  { name: 'candidacies-several-pending', scenario: 'several-pending', route: '/modules/machine/candidacies' },
  { name: 'machines-two-trusted-peers', scenario: 'two-trusted-peers', route: '/modules/machine/' },
  // Every outcome of the Result column, a long refusal detail, a long error cause and a long command: the table must neither scroll sideways nor wrap a cell (Command excepted).
  { name: 'activity-several', scenario: 'activity-several', route: '/modules/machine/activity' },
  { name: 'allowed (real daemon)', scenario: 'requests-notices', route: '/modules/machine/allowed', real: true },
  { name: 'activity (real daemon)', scenario: 'requests-notices', route: '/modules/machine/activity', real: true },
];

// Runs in the page. Returns JSON: per table, per cell, the number of lines (distinct tops of the text boxes), whether buttons are stacked, and the widths.
const MEASURE = `(() => {
  const WRAP_OK = new Set(${JSON.stringify([...WRAP_OK])});
  const out = { overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, tables: [] };
  const textNodes = (el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const r = []; let n; while ((n = w.nextNode())) { if (n.textContent.trim() !== '') r.push(n); } return r; };
  const lines = (node) => { const rg = document.createRange(); rg.selectNodeContents(node); const tops = new Set(); for (const q of rg.getClientRects()) { if (q.width > 0) tops.add(Math.round(q.top / 4)); } return tops.size; };
  const naturalWidth = (node) => { const p = node.parentElement; const s = document.createElement('span'); s.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + getComputedStyle(p).font; s.textContent = node.textContent; document.body.append(s); const w = s.getBoundingClientRect().width; s.remove(); return w; };
  document.querySelectorAll('table').forEach((table, ti) => {
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.innerText.trim());
    const t = { index: ti, heads, rows: 0, cells: [], overflow: 0 };
    for (let p = table.parentElement; p && p !== document.body; p = p.parentElement) { t.overflow = Math.max(t.overflow, p.scrollWidth - p.clientWidth); }
    table.querySelectorAll('tbody tr').forEach((tr, ri) => {
      const cells = [...tr.children];
      if (cells.length !== heads.length) return;
      t.rows++;
      cells.forEach((td, ci) => {
        const head = heads[ci];
        if (head === '' || td.innerText.trim() === '') return;
        const cs = getComputedStyle(td);
        const inner = td.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        const nodes = textNodes(td);
        let worst = { n: 0, text: '' };
        nodes.forEach((n, i) => {
          const l = lines(n);
          // The free text (the first text node of a Command or Status cell) may wrap when it does not fit the cell on one line.
          const exempt = WRAP_OK.has(head) && i === 0 && naturalWidth(n) > inner;
          if (!exempt && l > worst.n) worst = { n: l, text: n.textContent.trim() };
        });
        const buttons = [...td.querySelectorAll('button')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
        const stacked = buttons.length > 1 && buttons.some((b) => b.top - buttons[0].top > buttons[0].height / 2);
        t.cells.push({ row: ri, col: head, lines: worst.n, text: worst.text, stacked, cellWidth: Math.round(td.getBoundingClientRect().width), buttons: buttons.length });
      });
    });
    out.tables.push(t);
  });
  return JSON.stringify(out);
})()`;

const session = `check-layout-${process.pid}`;
const ab = (args, input) => {
  const r = spawnSync('agent-browser', ['--session', session, ...args], { input, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`cannot run agent-browser (is it installed and on the PATH?): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`agent-browser ${args.join(' ')} failed (exit ${r.status}): ${r.stdout}${r.stderr}`);
  return r.stdout;
};

// The args go through a shell on Windows (npm shim of agent-browser): no code in the args, scripts go through stdin.
const waitForRows = (where) => {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (ab(['eval', '--stdin'], "document.querySelectorAll('table tbody tr').length").trim() !== '0') return;
    ab(['wait', '500']);
  }
  throw new Error(`${where}: no table row after 25 s (the page did not load its data: is the server started with --scenarios?)`);
};

const main = () => {
  const argv = process.argv.slice(2);
  const base = argv.find((a) => /^https?:\/\//.test(a));
  const withReal = argv.includes('--with-real');
  const shotsAt = argv.indexOf('--shots');
  const shots = shotsAt >= 0 ? argv[shotsAt + 1] : undefined;
  if (base === undefined || (shotsAt >= 0 && (shots === undefined || !path.isAbsolute(shots)))) {
    console.error('usage: node scripts/check-layout.mjs <dev server url, e.g. http://127.0.0.1:5477> [--with-real] [--shots <absolute dir>]\nstart the server first: node_modules/.bin/app-core-cli dev packages/app-module-machine --port <free port> --ab-tests --scenarios');
    return 2;
  }
  if (shots !== undefined) mkdirSync(shots, { recursive: true });
  const failures = [];
  const notChecked = CASES.filter((c) => c.real && !withReal).map((c) => c.name);
  let checkedCells = 0;
  const emptyTables = [];
  try {
    for (const width of WIDTHS) {
      ab(['set', 'viewport', String(width), '900']);
      for (const c of CASES.filter((x) => !x.real || withReal)) {
        const where = `${c.name} @${width}`;
        ab(['open', `${base.replace(/\/$/, '')}${c.route}?scenario=${c.scenario}`]);
        // The sources answer after their delay: wait for a table with a body row.
        waitForRows(where);
        ab(['wait', '800']);
        const raw = ab(['eval', '--stdin'], MEASURE).trim();
        let data = JSON.parse(raw);
        if (typeof data === 'string') data = JSON.parse(data);
        if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${c.name.replace(/[^a-z0-9-]+/gi, '_')}-${width}.png`)]);
        if (data.tables.length === 0) failures.push(`${where}: no table on the page`);
        if (data.overflowX > 1) failures.push(`${where}: the page scrolls horizontally (${data.overflowX}px wider than the viewport)`);
        for (const t of data.tables) {
          if (t.rows === 0) {
            emptyTables.push(`${where}: table #${t.index} (${t.heads.join(' | ')})`);
            continue;
          }
          if (t.overflow > 1) failures.push(`${where}: table #${t.index} (${t.heads.join(' | ')}) sits in a container that scrolls horizontally (${t.overflow}px)`);
          for (const cell of t.cells) {
            checkedCells++;
            if (cell.lines > 1) failures.push(`${where}: table #${t.index} row ${cell.row} column "${cell.col}" needs ${cell.lines} lines (cell ${cell.cellWidth}px): ${JSON.stringify(cell.text)}`);
            if (cell.stacked) failures.push(`${where}: table #${t.index} row ${cell.row} column "${cell.col}" stacks its ${cell.buttons} buttons vertically (cell ${cell.cellWidth}px)`);
          }
        }
      }
    }
  } finally {
    try {
      ab(['close']);
    } catch (e) {
      console.error(`warning: could not close the browser session ${session}: ${e.message}`);
    }
  }
  if (emptyTables.length > 0) console.log(`not measured (empty table, the scenario has no row there): ${[...new Set(emptyTables.map((e) => e.replace(/@d+/, '')))].join('; ')}`);
  if (notChecked.length > 0) console.log(`NOT CHECKED (no scenario, real daemon data; pass --with-real): ${notChecked.join(', ')}`);
  if (failures.length > 0) {
    console.error(`check-layout FAILED: ${failures.length} problem(s), ${checkedCells} cells measured`);
    for (const f of failures) console.error(`  - ${f}`);
    return 1;
  }
  console.log(`check-layout OK: ${checkedCells} cells measured at ${WIDTHS.join(' and ')} px`);
  return 0;
};

try {
  process.exitCode = main();
} catch (e) {
  console.error(`check-layout ERROR: ${e.message}`);
  try {
    ab(['close']);
  } catch {
    // The session may not exist: nothing to close.
  }
  process.exitCode = 2;
}
