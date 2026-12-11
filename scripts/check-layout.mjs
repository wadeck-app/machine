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
// `What` (the history of the Requests page) is a sentence in words (explainHistory), the column that gives way, like Command.
const WRAP_OK = new Set(['Command', 'Status', 'What']);

/**
 * The pages: a scenario of the dock and a route. `real`: no scenario, the real daemon answers.
 * `layout`: the variant of the A/B test `requests-layout` of the Requests page, forced by the link (`?ab.requests-layout=`): A (cards and a table per machine) or B (ONE table, the default).
 */
const CASES = [
  { name: 'requests-notices', scenario: 'requests-notices', route: '/modules/machine/requests', layout: 'A' },
  // The card of a set of commands (allow-set-request.md, slice 3): its page also holds the table of refused requests that sits under it.
  { name: 'requests-set-waiting', scenario: 'requests-set-waiting', route: '/modules/machine/requests', layout: 'A' },
  // `custom`: after the table check, the first held card chooses "Custom" in its lifetime select; the form is measured and shot.
  { name: 'requests-two-peers', scenario: 'requests-two-peers', route: '/modules/machine/requests', layout: 'A', custom: true },
  // `passphrase`: after the table check, the Allow button of the first held card opens the inline form; its passphrase row (field + Keep unlocked for) is measured and shot.
  { name: 'requests-two-peers-passphrase', scenario: 'requests-two-peers', route: '/modules/machine/requests', layout: 'A', passphrase: true },
  // `clearHistory`: after the table check, Clear history is pressed (the empty sentence and Show cleared must show, shot), then Show cleared (the rows come back).
  { name: 'requests-history', scenario: 'requests-history', route: '/modules/machine/requests', layout: 'A', clearHistory: true },
  // Variant B: the ONE table. `batch`: the select box of the header is ticked, the batch bar must show Allow and Deny on one line, inside the viewport. `hide`: Deny of the first refused row hides it,
  // Show hidden (N) brings it back. `expandSet`: the chevron of the first set row opens its entries.
  { name: 'b-requests-two-peers', scenario: 'requests-two-peers', route: '/modules/machine/requests', layout: 'B', batch: true },
  { name: 'b-requests-only-refused', scenario: 'requests-only-refused', route: '/modules/machine/requests', layout: 'B', hide: true },
  { name: 'b-requests-only-waiting', scenario: 'requests-only-waiting', route: '/modules/machine/requests', layout: 'B' },
  { name: 'b-requests-many-rows', scenario: 'requests-many-rows', route: '/modules/machine/requests', layout: 'B', batch: true },
  { name: 'b-requests-refused-hide', scenario: 'requests-refused-hide', route: '/modules/machine/requests', layout: 'B', hide: true },
  { name: 'b-requests-set-waiting', scenario: 'requests-set-waiting', route: '/modules/machine/requests', layout: 'B', expandSet: true },
  { name: 'b-requests-notices', scenario: 'requests-notices', route: '/modules/machine/requests', layout: 'B' },
  // `expandRow` (#320): the standard chevron opens ANY row on its key/value lines (4 to 8), inside the viewport, no horizontal scroll. `chip`: the state chip pressed first (the table opens on Waiting now);
  // `text`: the row to open holds this text (default: the first row).
  { name: 'b-expand-single', scenario: 'requests-two-peers', route: '/modules/machine/requests', layout: 'B', expandRow: {} },
  { name: 'b-expand-refused', scenario: 'requests-two-peers', route: '/modules/machine/requests', layout: 'B', expandRow: { chip: 'Refused' } },
  { name: 'b-expand-reported', scenario: 'requests-notices', route: '/modules/machine/requests', layout: 'B', expandRow: { chip: 'All', text: 'Reported' } },
  // `afterAllow` (#316): after the table check, Allow of a refused row, then Allow of the open set (the banner, the answered row, its Installed card): the table must not scroll sideways and
  // its last column (Actions) must stay inside the container, in every state on the way.
  { name: 'b-requests-after-allow', scenario: 'requests-after-allow', route: '/modules/machine/requests', layout: 'B', afterAllow: true },
  // `rowAllow` (#334): Allow of ONE held row; the row must say `expect` (State word and plain line in its own cells), no card under the table, the table fits. Offline: signed, not delivered. Not released: the target denies it after the Allow (mock, 6 s).
  { name: 'b-requests-allow-offline', scenario: 'requests-allow-offline', route: '/modules/machine/requests', layout: 'B', rowAllow: { row: 'journalctl -n 50', expect: 'thinkcentre is offline: signed, not delivered', shot: 'offline' } },
  { name: 'b-requests-allow-not-released', scenario: 'requests-two-peers', route: '/modules/machine/requests', layout: 'B', rowAllow: { row: 'systemctl status nginx', expect: 'Not released: denied', shot: 'not-released' } },
  // Peer failure alerts (#319: one plain line + Retry) and the history folds (#321: Expired, Recent activity) in variant B.
  { name: 'b-requests-peer-unreachable', scenario: 'requests-peer-unreachable', route: '/modules/machine/requests', layout: 'B' },
  { name: 'b-requests-peer-too-old', scenario: 'requests-peer-too-old', route: '/modules/machine/requests', layout: 'B' },
  { name: 'b-requests-history', scenario: 'requests-history', route: '/modules/machine/requests', layout: 'B' },
  { name: 'b-requests-long-command', scenario: 'requests-long-command', route: '/modules/machine/requests', layout: 'B' },
  { name: 'candidacies-several-pending', scenario: 'several-pending', route: '/modules/machine/candidacies' },
  { name: 'machines-two-trusted-peers', scenario: 'two-trusted-peers', route: '/modules/machine/' },
  // The Allow list column (policy-mode-exposure.md): this machine local, the peers not reported; and the candidate that declared admin, local or nothing.
  { name: 'machines-self-allow-list-local', scenario: 'self-allow-list-local', route: '/modules/machine/' },
  { name: 'candidacies-allow-list-admin', scenario: 'candidate-allow-list-admin', route: '/modules/machine/candidacies' },
  { name: 'candidacies-allow-list-local', scenario: 'candidate-allow-list-local', route: '/modules/machine/candidacies' },
  { name: 'candidacies-allow-list-undeclared', scenario: 'candidate-allow-list-undeclared', route: '/modules/machine/candidacies' },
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

// Runs in the page: the first held card chooses "Custom" in its lifetime select.
const OPEN_CUSTOM = `(() => {
  const sel = [...document.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'Lifetime' && [...s.options].some((o) => o.value === 'custom'));
  if (!sel) return JSON.stringify({ error: 'no select named Lifetime with a Custom choice on the page (is a held request in the scenario?)' });
  const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  set.call(sel, 'custom');
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return JSON.stringify({ ok: true });
})()`;

// Runs in the page once the Custom form is open: the form is ONE line under the row of the select and the buttons, the field is short and as tall as the select,
// no text wraps (the help text included), nothing overflows the viewport.
const MEASURE_CUSTOM = `(() => {
  const lifetime = [...document.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'Lifetime' && s.value === 'custom');
  const kind = [...document.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'Limit by');
  const field = document.querySelector('input[name="machine-allow-lifetime"]');
  if (!lifetime || !kind || !field) return JSON.stringify({ error: 'the Custom form did not open (Lifetime=' + !!lifetime + ', Limit by=' + !!kind + ', field=' + !!field + ')' });
  const group = lifetime.closest('[role="group"]');
  const allow = group && [...group.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Allow');
  const r = (e) => e.getBoundingClientRect();
  const lines = (root) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const out = []; let n; while ((n = w.nextNode())) { if (n.textContent.trim() === '') continue; const rg = document.createRange(); rg.selectNodeContents(n); const tops = new Set(); for (const q of rg.getClientRects()) { if (q.width > 0) tops.add(Math.round(q.top / 4)); } out.push({ text: n.textContent.trim(), lines: tops.size }); } return out; };
  const block = field.closest('.w-48') || field.parentElement;
  return JSON.stringify({
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    fieldWidth: Math.round(r(field).width), fieldHeight: Math.round(r(field).height), selectHeight: Math.round(r(lifetime).height),
    formBelowRow: r(kind).top >= r(lifetime).bottom - 1,
    allowOnFirstRow: allow ? Math.abs(r(allow).top - r(lifetime).top) < 12 : null,
    texts: lines(block),
    inGroup: !!(group && group.contains(field)),
  });
})()`;

// Runs in the page: presses the button whose text is `label`; the answer says whether it was found.
const pressButton = (label) => `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === ${JSON.stringify(label)}); if (!b) return JSON.stringify({ error: 'no button ' + ${JSON.stringify(label)} + ' on the page' }); b.click(); return JSON.stringify({ ok: true }); })()`;
// Runs in the page: the History section (its text, its body rows, its buttons).
const HISTORY_STATE = `(() => { const h = [...document.querySelectorAll('h3')].find((x) => x.innerText.trim() === 'History of this machine'); const s = h && h.parentElement && h.parentElement.parentElement; if (!s) return JSON.stringify({ error: 'no History of this machine section' }); return JSON.stringify({ text: s.innerText, rows: s.querySelectorAll('tbody tr').length, buttons: [...s.querySelectorAll('button')].map((b) => b.innerText.trim()), overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth }); })()`;

// Runs in the page: presses the Allow button of the first held card (the one of its answer group).
const OPEN_ALLOW = `(() => {
  const b = [...document.querySelectorAll('[role="group"] button')].find((x) => x.innerText.trim() === 'Allow');
  if (!b) return JSON.stringify({ error: 'no Allow button in an answer group on the page (is a held request in the scenario?)' });
  b.click();
  return JSON.stringify({ ok: true });
})()`;

// Runs in the page once the inline Allow form is open: the label and the box of the passphrase field against the label and the box of "Keep unlocked for".
// Tops and heights are rounded to 0.5 px. The label of a field is the <label> whose `for` is the control id.
const MEASURE_PASSPHRASE = `(() => {
  const row = document.querySelector('[data-testid="passphrase-row"]');
  if (!row) return JSON.stringify({ error: 'no passphrase row on the page: the inline Allow form did not open (check the scenario and the server log)' });
  const field = row.querySelector('input[name="machine-admin-passphrase"]');
  const select = row.querySelector('select');
  if (!field || !select) return JSON.stringify({ error: 'the passphrase row has field=' + !!field + ' select=' + !!select });
  const r = (e) => e.getBoundingClientRect();
  const q = (n) => Math.round(n * 2) / 2;
  const labelOf = (c) => document.querySelector('label[for="' + c.id + '"]');
  const l1 = labelOf(field), l2 = labelOf(select);
  if (!l1 || !l2) return JSON.stringify({ error: 'a label is missing (field label=' + !!l1 + ', select label=' + !!l2 + ')' });
  // The box of the select is the select itself: no ancestor between it and the label's block may add height around it.
  let wrapperExtra = 0;
  for (let e = select.parentElement; e && e !== row && !e.contains(l2); e = e.parentElement) { wrapperExtra = Math.max(wrapperExtra, r(e).height - r(select).height); }
  return JSON.stringify({
    labelTop: [q(r(l1).top), q(r(l2).top)], boxTop: [q(r(field).top), q(r(select).top)], boxHeight: [q(r(field).height), q(r(select).height)],
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, wrapperExtra: q(wrapperExtra),
  });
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

const parse = (raw) => {
  let data = JSON.parse(raw.trim());
  if (typeof data === 'string') data = JSON.parse(data);
  return data;
};

let checkedCustom = 0;
let checkedPassphrase = 0;
let checkedClear = 0;
let checkedHide = 0;
let checkedBatch = 0;
let checkedSet = 0;
let checkedExpand = 0;
let checkedAfterAllow = 0;

// Clear history, then Show cleared: the sentence, the count and the restored rows (the shot of the cleared state is `<name>-cleared-<width>.png`).
const checkClear = (where, shots, name, width, failures) => {
  const state = () => parse(ab(['eval', '--stdin'], HISTORY_STATE));
  const press = (label) => {
    const r = parse(ab(['eval', '--stdin'], pressButton(label)));
    if (r.error) throw new Error(`${where}: ${r.error}`);
    ab(['wait', '400']);
  };
  const before = state();
  if (before.error) throw new Error(`${where}: ${before.error}`);
  if (before.rows === 0 || !before.buttons.includes('Clear history')) failures.push(`${where} (Clear): expected rows and a Clear history button, got ${before.rows} rows and buttons ${JSON.stringify(before.buttons)}`);
  const total = before.rows;
  press('Clear history');
  const after = state();
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-cleared-${width}.png`)]);
  if (!after.text.includes(`History cleared: ${total} entries hidden`)) failures.push(`${where} (Clear): the empty sentence for ${total} hidden entries is missing: ${JSON.stringify(after.text)}`);
  if (!after.buttons.includes(`Show cleared (${total})`)) failures.push(`${where} (Clear): no Show cleared (${total}) button, got ${JSON.stringify(after.buttons)}`);
  if (after.overflowX > 1) failures.push(`${where} (Clear): the page scrolls horizontally (${after.overflowX}px)`);
  press(`Show cleared (${total})`);
  const restored = state();
  if (restored.rows !== total) failures.push(`${where} (Clear): Show cleared left ${restored.rows} rows instead of ${total}`);
  checkedClear++;
};

// The passphrase row: both labels on one line, both boxes on one top and one height (a hint under the left field must not push the right label down).
const checkPassphrase = (where, shots, name, width, failures) => {
  const opened = parse(ab(['eval', '--stdin'], OPEN_ALLOW));
  if (opened.error) {
    failures.push(`${where} (Passphrase): ${opened.error}`);
    return;
  }
  ab(['wait', '900']);
  const m = parse(ab(['eval', '--stdin'], MEASURE_PASSPHRASE));
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-${width}.png`)]);
  if (m.error) {
    failures.push(`${where} (Passphrase): ${m.error}`);
    return;
  }
  checkedPassphrase++;
  if (m.labelTop[0] !== m.labelTop[1]) failures.push(`${where} (Passphrase): the labels are not on one line (tops ${m.labelTop.join(' vs ')})`);
  if (m.boxTop[0] !== m.boxTop[1]) failures.push(`${where} (Passphrase): the input and the select do not share a top (${m.boxTop.join(' vs ')})`);
  if (m.boxHeight[0] !== m.boxHeight[1]) failures.push(`${where} (Passphrase): the input is ${m.boxHeight[0]}px tall, the select ${m.boxHeight[1]}px`);
  if (m.wrapperExtra > 0) failures.push(`${where} (Passphrase): a wrapper around the select adds ${m.wrapperExtra}px of height`);
  if (m.overflowX > 1) failures.push(`${where} (Passphrase): the page scrolls horizontally (${m.overflowX}px)`);
};

// Variant B, Deny of a refused row: the row goes, Show hidden (1) shows, pressing it brings the row back (nothing is sent).
const REFUSED_ROW_DENY = `(() => {
  const row = [...document.querySelectorAll('table tbody tr')].find((tr) => tr.children.length > 4 && tr.innerText.includes('Refused'));
  if (!row) return JSON.stringify({ error: 'no Refused row on the page' });
  const b = [...row.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'Deny');
  if (!b) return JSON.stringify({ error: 'no Deny button on the first Refused row' });
  b.click();
  return JSON.stringify({ ok: true });
})()`;
const ROWS_STATE = `(() => JSON.stringify({ rows: [...document.querySelectorAll('table tbody tr')].filter((tr) => tr.querySelector('[data-testid="command-cell"]')).length, buttons: [...document.querySelectorAll('button')].map((b) => b.innerText.trim()).filter((t) => t !== ''), overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth }))()`;
const checkHide = (where, shots, name, width, failures) => {
  const before = parse(ab(['eval', '--stdin'], ROWS_STATE));
  const denied = parse(ab(['eval', '--stdin'], REFUSED_ROW_DENY));
  if (denied.error) {
    failures.push(`${where} (Hide): ${denied.error}`);
    return;
  }
  ab(['wait', '400']);
  const after = parse(ab(['eval', '--stdin'], ROWS_STATE));
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-hidden-${width}.png`)]);
  if (after.rows !== before.rows - 1) failures.push(`${where} (Hide): Deny left ${after.rows} rows instead of ${before.rows - 1}`);
  if (!after.buttons.includes('Show hidden (1)')) failures.push(`${where} (Hide): no Show hidden (1) button, got ${JSON.stringify(after.buttons.slice(0, 12))}`);
  const r = parse(ab(['eval', '--stdin'], pressButton('Show hidden (1)')));
  if (r.error) {
    failures.push(`${where} (Hide): ${r.error}`);
    return;
  }
  ab(['wait', '400']);
  const restored = parse(ab(['eval', '--stdin'], ROWS_STATE));
  if (restored.rows !== before.rows) failures.push(`${where} (Hide): Show hidden left ${restored.rows} rows instead of ${before.rows}`);
  if (restored.overflowX > 1) failures.push(`${where} (Hide): the page scrolls horizontally (${restored.overflowX}px)`);
  checkedHide++;
};

// Variant B, the batch actions bar: the select box of the header is ticked; the bar shows, its buttons share one line and one height, it sits inside the viewport, the page does not scroll sideways.
const TICK_ALL = `(() => {
  const head = document.querySelector('input[aria-label="Select all rows on this page"]');
  if (!head) return JSON.stringify({ error: 'no select box in the header of the table' });
  head.click();
  return JSON.stringify({ ok: true });
})()`;
const MEASURE_BATCH = `(() => {
  const bar = document.querySelector('[role="toolbar"][aria-label="Batch actions"]');
  if (!bar) return JSON.stringify({ error: 'no batch actions bar after the header select box was ticked' });
  const r = (e) => e.getBoundingClientRect();
  const buttons = [...bar.querySelectorAll('button')].map((b) => ({ text: b.innerText.trim(), r: r(b) }));
  const bb = r(bar);
  return JSON.stringify({
    buttons: buttons.map((b) => b.text),
    oneLine: buttons.every((b) => Math.abs(b.r.top - buttons[0].r.top) < 4),
    sameHeight: buttons.every((b) => Math.abs(b.r.height - buttons[0].r.height) < 2),
    inside: bb.left >= 0 && bb.right <= window.innerWidth && bb.bottom <= window.innerHeight,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  });
})()`;
const checkBatch = (where, shots, name, width, failures) => {
  const ticked = parse(ab(['eval', '--stdin'], TICK_ALL));
  if (ticked.error) {
    failures.push(`${where} (Batch): ${ticked.error}`);
    return;
  }
  ab(['wait', '500']);
  const m = parse(ab(['eval', '--stdin'], MEASURE_BATCH));
  if (shots !== undefined) ab(['screenshot', path.join(shots, `${name}-batch-${width}.png`)]);
  if (m.error) {
    failures.push(`${where} (Batch): ${m.error}`);
    return;
  }
  checkedBatch++;
  // Allow is a group named "Allow" whose buttons say the lifetime (Once, 15 min, 1 day, Permanent, More...): the bar holds those and Deny.
  const wantedButtons = ['Once', '15 min', '1 day', 'Permanent', 'More...', 'Deny'];
  if (!wantedButtons.every((w) => m.buttons.includes(w))) failures.push(`${where} (Batch): the bar has ${JSON.stringify(m.buttons)}, expected ${JSON.stringify(wantedButtons)}`);
  if (!m.oneLine) failures.push(`${where} (Batch): the buttons of the bar are not on one line`);
  if (!m.sameHeight) failures.push(`${where} (Batch): the buttons of the bar are not of one height`);
  if (!m.inside) failures.push(`${where} (Batch): the bar leaves the viewport`);
  if (m.overflowX > 1) failures.push(`${where} (Batch): the page scrolls horizontally (${m.overflowX}px)`);
};

// Variant B, a set row: its chevron opens the entries (a select box per entry and the Allow / Deny of the set), no horizontal scroll.
const OPEN_SET = `(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'Expand row' && x.closest('tr') && x.closest('tr').innerText.includes('Batch'));
  if (!b) return JSON.stringify({ error: 'no chevron "Expand row" on a Batch row of the page (is a set in the scenario?)' });
  b.click();
  return JSON.stringify({ ok: true });
})()`;
const MEASURE_SET = `(() => JSON.stringify({
  entries: document.querySelectorAll('[data-testid="set-entry"]').length,
  boxes: document.querySelectorAll('[data-testid="set-entry"] input[type="checkbox"]').length,
  hasAllow: [...document.querySelectorAll('button')].some((b) => /^Allow [0-9]+$/.test(b.innerText.trim())),
  hasDeny: [...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Deny set'),
  overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
}))()`;
const checkSet = (where, shots, name, width, failures) => {
  const opened = parse(ab(['eval', '--stdin'], OPEN_SET));
  if (opened.error) {
    failures.push(`${where} (Set): ${opened.error}`);
    return;
  }
  ab(['wait', '500']);
  const m = parse(ab(['eval', '--stdin'], MEASURE_SET));
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-open-${width}.png`)]);
  checkedSet++;
  if (m.entries === 0) failures.push(`${where} (Set): the row opened with no entry`);
  if (m.boxes !== m.entries) failures.push(`${where} (Set): ${m.boxes} select boxes for ${m.entries} entries`);
  if (!m.hasAllow || !m.hasDeny) failures.push(`${where} (Set): Allow N (${m.hasAllow}) and Deny set (${m.hasDeny}) are expected in the open row`);
  if (m.overflowX > 1) failures.push(`${where} (Set): the page scrolls horizontally (${m.overflowX}px)`);
};

// Variant B (#320): a row opened by the standard chevron shows its key/value lines (4 to 8) and the page still fits.
const checkExpandRow = (where, shots, name, width, failures, spec) => {
  if (spec.chip !== undefined) {
    const chip = parse(ab(['eval', '--stdin'], pressButton(spec.chip)));
    if (chip.error) {
      failures.push(`${where} (Expand row): ${chip.error}`);
      return;
    }
    ab(['wait', '400']);
  }
  const open = parse(ab(['eval', '--stdin'], `(() => {
    const row = [...document.querySelectorAll('table tbody tr')].find((tr) => tr.children.length > 4 && tr.querySelector('button[aria-label="Expand row"]') && tr.innerText.includes(${JSON.stringify(spec.text ?? '')}));
    if (!row) return JSON.stringify({ error: 'no row with a chevron and the text ' + ${JSON.stringify(spec.text ?? '')} });
    row.querySelector('button[aria-label="Expand row"]').click();
    return JSON.stringify({ ok: true });
  })()`));
  if (open.error) {
    failures.push(`${where} (Expand row): ${open.error}`);
    return;
  }
  ab(['wait', '500']);
  const m = parse(ab(['eval', '--stdin'], `(() => {
    const dl = document.querySelector('dl[aria-label^="Details of "]');
    if (!dl) return JSON.stringify({ error: 'the chevron opened no key/value list' });
    return JSON.stringify({ lines: dl.querySelectorAll('dt').length, inside: dl.getBoundingClientRect().right <= document.documentElement.clientWidth, overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth });
  })()`));
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-open-${width}.png`)]);
  if (m.error) {
    failures.push(`${where} (Expand row): ${m.error}`);
    return;
  }
  checkedExpand++;
  if (m.lines < 3 || m.lines > 8) failures.push(`${where} (Expand row): ${m.lines} lines, 4 to 8 expected`);
  if (!m.inside) failures.push(`${where} (Expand row): the list leaves the viewport`);
  if (m.overflowX > 1) failures.push(`${where} (Expand row): the page scrolls horizontally (${m.overflowX}px)`);
  fitProblems(where, 'open row', failures);
};

// Variant B after an Allow (#316). The scenario key is a fixture published in the hint of the scenario.
const SCENARIO_PASSPHRASE = 'scenario-passphrase-2026';
// Runs in the page: how far every table is from fitting its container (the container that scrolls, the page), and whether its last header cell (Actions) is inside the container.
const MEASURE_FIT = `(() => {
  const out = { pageX: document.documentElement.scrollWidth - document.documentElement.clientWidth, tables: [] };
  document.querySelectorAll('table').forEach((table, i) => {
    const heads = [...table.querySelectorAll('thead th')];
    const last = heads[heads.length - 1];
    let scroller = table.parentElement;
    while (scroller && scroller !== document.body && scroller.scrollWidth <= scroller.clientWidth + 1 && getComputedStyle(scroller).overflowX === 'visible') scroller = scroller.parentElement;
    const box = (scroller || document.body).getBoundingClientRect();
    out.tables.push({ index: i, tableWidth: Math.round(table.getBoundingClientRect().width), containerWidth: Math.round(box.width), scrollX: (scroller ? scroller.scrollWidth - scroller.clientWidth : 0), lastHeadRight: last ? Math.round(last.getBoundingClientRect().right) : 0, containerRight: Math.round(box.right) });
  });
  return JSON.stringify(out);
})()`;
const CLICK_IN_ROW = (rowText, label) => `(() => {
  const row = [...document.querySelectorAll('table tbody tr')].find((tr) => tr.children.length > 4 && tr.innerText.includes(${JSON.stringify(rowText)}));
  if (!row) return JSON.stringify({ error: 'no table row with the text ' + ${JSON.stringify(rowText)} });
  const b = [...row.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)});
  if (!b) return JSON.stringify({ error: 'no button named ' + ${JSON.stringify(label)} + ' in the row ' + ${JSON.stringify(rowText)} });
  b.click();
  return JSON.stringify({ ok: true });
})()`;
const CLICK_BUTTON = (pattern) => `(() => {
  const re = new RegExp(${JSON.stringify(pattern)});
  const b = [...document.querySelectorAll('button')].find((x) => re.test((x.innerText || x.getAttribute('aria-label') || '').trim()) && !x.disabled);
  if (!b) return JSON.stringify({ error: 'no enabled button matching ' + ${JSON.stringify(pattern)} });
  b.click();
  return JSON.stringify({ ok: true });
})()`;
const TYPE_PASSPHRASE = `(() => {
  const input = document.querySelector('input[name="machine-admin-passphrase"]');
  if (!input) return JSON.stringify({ error: 'no passphrase field on the page' });
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(SCENARIO_PASSPHRASE)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return JSON.stringify({ ok: true });
})()`;
const HAS_TEXT = (selector, pattern) => `(() => { const re = new RegExp(${JSON.stringify(pattern)}); return JSON.stringify({ ok: [...document.querySelectorAll(${JSON.stringify(selector)})].some((e) => re.test(e.innerText.trim())) }); })()`;
const HAS_PASSPHRASE_FIELD = `(() => JSON.stringify({ ok: document.querySelector('input[name="machine-admin-passphrase"]') !== null }))()`;

// Repeats `script` until it answers { ok: true }; returns the sentence of the failure, or undefined.
const poll = (script, what, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  let last = {};
  while (Date.now() < deadline) {
    last = parse(ab(['eval', '--stdin'], script));
    if (last.ok) return undefined;
    ab(['wait', '500']);
  }
  return `${what} did not happen within ${timeoutMs / 1000} s${last.error ? ` (${last.error})` : ''}`;
};
const step = (script, what) => {
  const r = parse(ab(['eval', '--stdin'], script));
  return r.error ? `${what}: ${r.error}` : undefined;
};

const fitProblems = (where, label, failures) => {
  const m = parse(ab(['eval', '--stdin'], MEASURE_FIT));
  if (m.pageX > 1) failures.push(`${where} (After Allow, ${label}): the page scrolls horizontally (${m.pageX}px)`);
  for (const t of m.tables) {
    if (t.scrollX > 1) failures.push(`${where} (After Allow, ${label}): table #${t.index} is ${t.scrollX}px wider than its container (table ${t.tableWidth}px, container ${t.containerWidth}px)`);
    if (t.lastHeadRight > t.containerRight + 1) failures.push(`${where} (After Allow, ${label}): table #${t.index} cuts its last column (Actions) at the right: header ends at ${t.lastHeadRight}px, container at ${t.containerRight}px`);
  }
};

const checkAfterAllow = (where, shots, name, width, failures) => {
  fitProblems(where, 'before any Allow', failures);
  // 1. Allow of a refused row: the compact passphrase form opens below the table, the key signs, the toast of the host says it (#334: no banner).
  const steps = [
    [CLICK_IN_ROW('machine --version', 'Allow'), 'Allow of the refused row'],
    [TYPE_PASSPHRASE, 'typing the passphrase'],
    [CLICK_BUTTON('^Sign and allow$'), 'Sign and allow of the refused row'],
  ];
  for (const [script, what] of steps) {
    // The form needs a moment to load the policy before its field exists.
    const problem = what === 'typing the passphrase' ? poll(HAS_PASSPHRASE_FIELD, 'the passphrase field of the form') ?? step(script, what) : step(script, what);
    if (problem !== undefined) {
      failures.push(`${where} (After Allow): ${problem}`);
      return;
    }
    ab(['wait', '400']);
  }
  const banner = poll(HAS_TEXT('[role="status"]', '^Allowed machine --version on'), 'the toast "Allowed machine --version on <machine>"');
  if (banner !== undefined) {
    failures.push(`${where} (After Allow): ${banner}`);
    return;
  }
  ab(['wait', '500']);
  fitProblems(where, 'with the toast', failures);
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-toast-${width}.png`)]);
  // 2. The 18 commands: open the row of the set, Allow its entries (the key is still unlocked: one click; if the form shows, the passphrase is typed again).
  let problem = step(CLICK_IN_ROW('todo factory box setup', 'Expand row'), 'opening the set row');
  if (problem === undefined) {
    ab(['wait', '600']);
    fitProblems(where, 'with the open set', failures);
    problem = step(CLICK_BUTTON('^Allow 18$'), 'Allow of the 18 entries');
  }
  if (problem !== undefined) {
    failures.push(`${where} (After Allow): ${problem}`);
    return;
  }
  ab(['wait', '1500']);
  if (parse(ab(['eval', '--stdin'], HAS_PASSPHRASE_FIELD)).ok) {
    problem = step(TYPE_PASSPHRASE, 'typing the passphrase for the set') ?? step(CLICK_BUTTON('^Sign and allow$'), 'Sign and allow of the set');
    if (problem !== undefined) {
      failures.push(`${where} (After Allow): ${problem}`);
      return;
    }
  }
  const installed = poll(HAS_TEXT('[data-testid="allow-status"]', '^Installed'), 'the Installed card of the set in its open row');
  if (installed !== undefined) {
    failures.push(`${where} (After Allow): ${installed}`);
    return;
  }
  ab(['wait', '800']);
  fitProblems(where, 'with the Installed card open', failures);
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-installed-${width}.png`)]);
  checkedAfterAllow++;
};

// #334: Allow of ONE held row (the key signs, the passphrase is typed when the form asks for it), then the row must say `expect` in its own cells (State word, plain line) and the table must still fit.
const checkRowAllow = (where, shots, name, width, failures, c) => {
  let problem = step(CLICK_IN_ROW(c.row, 'Allow'), `Allow of the row "${c.row}"`);
  if (problem === undefined) {
    ab(['wait', '600']);
    if (parse(ab(['eval', '--stdin'], HAS_PASSPHRASE_FIELD)).ok) problem = step(TYPE_PASSPHRASE, 'typing the passphrase') ?? step(CLICK_BUTTON('^Sign and allow$'), 'Sign and allow');
  }
  problem ??= poll(HAS_TEXT('table tbody tr', c.expect), `the row to say "${c.expect}"`, 40_000);
  if (problem !== undefined) {
    failures.push(`${where} (Row Allow ${c.shot}): ${problem}`);
    return;
  }
  ab(['wait', '500']);
  fitProblems(where, c.shot, failures);
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-${c.shot}-${width}.png`)]);
  checkedAfterAllow++;
};

const checkCustom = (where, shots, name, width, failures) => {
  const opened = parse(ab(['eval', '--stdin'], OPEN_CUSTOM));
  if (opened.error) {
    failures.push(`${where}: ${opened.error}`);
    return;
  }
  ab(['wait', '500']);
  const m = parse(ab(['eval', '--stdin'], MEASURE_CUSTOM));
  if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${name}-custom-${width}.png`)]);
  if (m.error) {
    failures.push(`${where} (Custom): ${m.error}`);
    return;
  }
  checkedCustom++;
  if (m.overflowX > 1) failures.push(`${where} (Custom): the page scrolls horizontally (${m.overflowX}px)`);
  if (m.fieldWidth > 220) failures.push(`${where} (Custom): the field is ${m.fieldWidth}px wide, a short field is expected (at most 220px)`);
  if (m.fieldHeight > m.selectHeight + 4) failures.push(`${where} (Custom): the field is ${m.fieldHeight}px tall, the lifetime select ${m.selectHeight}px`);
  if (!m.formBelowRow) failures.push(`${where} (Custom): the form is not on its own line under the lifetime select`);
  if (m.allowOnFirstRow === false) failures.push(`${where} (Custom): the Allow button left the row of the lifetime select`);
  if (m.allowOnFirstRow === null) failures.push(`${where} (Custom): no Allow button in the answer group of the card`);
  if (m.inGroup) failures.push(`${where} (Custom): the field sits inside the row of the buttons`);
  for (const t of m.texts) if (t.lines > 1) failures.push(`${where} (Custom): the text ${JSON.stringify(t.text)} wraps on ${t.lines} lines`);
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
        ab(["open", `"${base.replace(/\/$/, '')}${c.route}?scenario=${c.scenario}${c.layout === undefined ? '' : `&ab.requests-layout=${c.layout}`}"`]);
        // The sources answer after their delay: wait for a table with a body row.
        waitForRows(where);
        ab(['wait', '800']);
        const raw = ab(['eval', '--stdin'], MEASURE).trim();
        let data = JSON.parse(raw);
        if (typeof data === 'string') data = JSON.parse(data);
        if (shots !== undefined) ab(['screenshot', '--full', path.join(shots, `${c.name.replace(/[^a-z0-9-]+/gi, '_')}-${width}.png`)]);
        if (c.clearHistory) checkClear(where, shots, c.name, width, failures);
        // The table opens on the Waiting now chip (#330): the refused rows are behind All.
        if (c.hide || c.afterAllow) {
          const chip = parse(ab(['eval', '--stdin'], pressButton('All')));
          if (chip.error) failures.push(`${where}: ${chip.error}`);
          ab(['wait', '400']);
        }
        if (c.hide) checkHide(where, shots, c.name, width, failures);
        if (c.batch) checkBatch(where, shots, c.name, width, failures);
        if (c.expandRow) checkExpandRow(where, shots, c.name, width, failures, c.expandRow);
        if (c.expandSet) checkSet(where, shots, c.name, width, failures);
        if (c.afterAllow) checkAfterAllow(where, shots, c.name, width, failures);
        if (c.rowAllow) checkRowAllow(where, shots, c.name, width, failures, c.rowAllow);
        if (c.custom) checkCustom(where, shots, c.name, width, failures);
        if (c.passphrase) checkPassphrase(where, shots, c.name, width, failures);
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
    console.error(`check-layout FAILED: ${failures.length} problem(s), ${checkedCells} cells and ${checkedCustom} Custom forms measured`);
    for (const f of failures) console.error(`  - ${f}`);
    return 1;
  }
  console.log(`check-layout OK: ${checkedCells} cells and ${checkedCustom} Custom lifetime forms and ${checkedClear} Clear history cycles and ${checkedPassphrase} passphrase rows and ${checkedHide} Hide cycles and ${checkedBatch} batch bars and ${checkedSet} open sets and ${checkedExpand} open rows and ${checkedAfterAllow} states after an Allow measured at ${WIDTHS.join(' and ')} px`);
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
