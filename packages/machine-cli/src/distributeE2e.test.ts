import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin } from './admin.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { installMessageRights, readMessageRights } from './messageRightsStore.js';
import { LOG_TOPICS } from './log/logService.js';
import { cli, ok } from './testing.js';

// The ordered log end to end: THREE real daemons (mutual TLS on loopback sockets, real files, real app-message wire, real rights manifest signed by the admin
// with `machine admin message-rights set --file`), driven by the real CLI path (`machine distribute note add|list` -> daemon-kit client -> logSubmit/logResult).
// A ("desktop") is the admin, B ("laptop") and C ("carol") are peers; every directed pair may send the 7 log topics.

const NAMES = ['desktop', 'laptop', 'carol'] as const;
type Name = (typeof NAMES)[number];

// temp area of the repo (never the system temp): .claude/tmp/distribute-e2e/
const AREA = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.claude/tmp/distribute-e2e');

let root: string;
let passphrase: string;
const dirs = {} as Record<Name, string>;
const ports = {} as Record<Name, number>;
const running = new Map<Name, RunningDaemon>();
const pass = async () => passphrase;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

beforeEach(async () => {
  mkdirSync(AREA, { recursive: true });
  root = mkdtempSync(join(AREA, 'run-'));
  for (const n of NAMES) {
    dirs[n] = join(root, n);
    ports[n] = await freePort();
    await ok(dirs[n], ['init', '--name', n]);
  }
  const init = await ok(dirs.desktop, ['admin', 'init', '--generate']);
  passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
  for (const n of NAMES) await ok(dirs[n], ['peer', 'info', '--out', join(root, `${n}-info.json`)]);
  await ok(dirs.laptop, ['admin', 'pin', join(dirs.desktop, 'admin.json')]);
  await ok(dirs.carol, ['admin', 'pin', join(dirs.desktop, 'admin.json')]);
  // One pair secret per pair: the second registration reuses the first bundle's secret.
  const pair = async (p: Name, q: Name) => {
    await ok(dirs.desktop, ['admin', 'register', join(root, `${q}-info.json`), '--out', join(root, `for-${p}-${q}.json`)], pass);
    await ok(dirs.desktop, ['admin', 'register', join(root, `${p}-info.json`), '--secret-from', join(root, `for-${p}-${q}.json`), '--out', join(root, `for-${q}-${p}.json`)], pass);
    await ok(dirs[p], ['peer', 'import', join(root, `for-${p}-${q}.json`)]);
    await ok(dirs[q], ['peer', 'import', join(root, `for-${q}-${p}.json`)]);
  };
  await pair('laptop', 'carol');
  await pair('desktop', 'laptop');
  await pair('desktop', 'carol');
  // every machine knows where the others listen
  for (const p of NAMES) for (const q of NAMES) if (p !== q) await ok(dirs[p], ['peer', 'connect', q, '--address', `127.0.0.1:${ports[q]}`]);
  // rights: the 7 log topics between every directed pair, one admin signature (the file is the complete target), copied to the others (no relay in this world)
  const rights = NAMES.flatMap((from) => NAMES.filter((to) => to !== from).flatMap((to) => LOG_TOPICS.map((topic) => ({ from, to, topic }))));
  const file = join(root, 'rights.json');
  writeFileSync(file, JSON.stringify({ k: 2, rights }));
  const set = await cli(dirs.desktop, ['admin', 'message-rights', 'set', '--file', file], pass);
  expect(set.code, set.err).toBe(0);
  const adminKey = readAdminPin(dirs.laptop).adminPublicKey;
  for (const n of ['laptop', 'carol'] as const) installMessageRights(dirs[n], readMessageRights(dirs.desktop, adminKey)!, adminKey);
});
afterEach(async () => {
  for (const d of running.values()) await d.stop();
  running.clear();
  rmSync(root, { recursive: true, force: true });
});

async function start(n: Name): Promise<void> {
  const d = await startMachineDaemon(dirs[n], { port: 0, version: 'e2e', peerPort: ports[n], peerHost: '127.0.0.1', log: () => undefined, notices: { allowLocal: true }, inbox: { timer: { set: () => 0, clear: () => undefined } } });
  running.set(n, d);
}
async function stop(n: Name): Promise<void> {
  await running.get(n)?.stop();
  running.delete(n);
}
const add = (n: Name, text: string) => cli(dirs[n], ['distribute', 'note', 'add', text, '--json']);
const list = async (n: Name): Promise<string[]> => {
  const r = await ok(dirs[n], ['distribute', 'note', 'list', '--json']);
  return (JSON.parse(r.out) as { notes: Array<{ text: string }> }).notes.map((x) => x.text);
};
/** The log catches up asynchronously on the machines that did not submit: wait (bounded) for the expected list. */
async function waitList(n: Name, expected: string[], ms = 15_000): Promise<string[]> {
  const end = Date.now() + ms;
  let got = await list(n);
  while (JSON.stringify(got) !== JSON.stringify(expected) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 250));
    got = await list(n);
  }
  return got;
}

describe('ordered log between three real daemons', () => {
  it('scenario 1: `note add` on A is done; the same entry is listed on A, B and C', async () => {
    for (const n of NAMES) await start(n);
    const r = await add('desktop', 'first');
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ state: 'done', index: 1 });
    expect(await list('desktop')).toEqual(['first']);
    expect(await waitList('laptop', ['first'])).toEqual(['first']);
    expect(await waitList('carol', ['first'])).toEqual(['first']);
  }, 60_000);

  it('scenario 2: B and C submit at the same time; both are done and the order is identical on the three machines', async () => {
    for (const n of NAMES) await start(n);
    const [rb, rc] = await Promise.all([add('laptop', 'from-b'), add('carol', 'from-c')]);
    expect(rb.code, rb.err).toBe(0);
    expect(rc.code, rc.err).toBe(0);
    expect(JSON.parse(rb.out).state).toBe('done');
    expect(JSON.parse(rc.out).state).toBe('done');
    // the first machine to hold both notes fixes the reference order (the others must show exactly it)
    let order = await list('desktop');
    for (let i = 0; i < 60 && order.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 250));
      order = await list('desktop');
    }
    expect([...order].sort()).toEqual(['from-b', 'from-c']);
    expect(await waitList('laptop', order)).toEqual(order);
    expect(await waitList('carol', order)).toEqual(order);
  }, 60_000);

  it('scenario 3: C is asleep while A submits (done with A and B); when C starts again it catches up and lists the missed notes in order', async () => {
    for (const n of NAMES) await start(n);
    // C goes to sleep: its daemon is stopped, A and B stay
    await stop('carol');
    const r1 = await add('desktop', 'missed-1');
    const r2 = await add('desktop', 'missed-2');
    expect(r1.code, r1.err).toBe(0);
    expect(r2.code, r2.err).toBe(0);
    expect(JSON.parse(r1.out).state).toBe('done');
    expect(JSON.parse(r2.out).state).toBe('done');
    expect(await list('carol')).toEqual([]);
    await start('carol');
    expect(await waitList('carol', ['missed-1', 'missed-2'])).toEqual(['missed-1', 'missed-2']);
    expect(await list('laptop')).toEqual(['missed-1', 'missed-2']);
  }, 60_000);
});

