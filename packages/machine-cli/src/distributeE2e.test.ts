import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAllowViews } from './allowCache.js';
import { readMachine } from './identity.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { cli, ok } from './testing.js';

// The ordered log end to end: THREE real daemons (mutual TLS on loopback sockets, real files, real app-message wire, NO message-rights manifest: D-LOG-13, enrolment implies
// the 7 log topics, so every scenario below also proves a manifest is not required), driven by the real CLI path (`machine distribute -- <command>`).
// A ("desktop") is the admin, B ("laptop") and C ("carol") are peers.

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
  for (const p of NAMES) for (const q of NAMES) if (p !== q) {
    await ok(dirs[p], ['peer', 'connect', q, '--address', `127.0.0.1:${ports[q]}`]);
  }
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
// The tool of scenarios 1 to 3 is the probe of D-LOG-12 (below): `<@probe> apply <word>` appends its word to one file per node; `words(n)` is what node n applied, in order.
const words = (n: Name): string[] => seenOn(n).map((s) => s.args[1] as string);
/** Every node has the `probe` alias and allows exactly these commands for everybody. */
async function installProbePolicies(allowedWords: string[]): Promise<void> {
  const probe = `node ${slash(writeProbe())}`;
  for (const n of NAMES) await installPolicy(n, { aliases: [{ name: 'probe', text: probe }], defaults: allowedWords.map((w) => `<@probe> apply ${w}`) });
}
/** The log catches up asynchronously on the machines that did not submit: wait (bounded) for the expected list. */
async function waitWords(n: Name, expected: string[], ms = 15_000): Promise<string[]> {
  const end = Date.now() + ms;
  let got = words(n);
  while (JSON.stringify(got) !== JSON.stringify(expected) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 250));
    got = words(n);
  }
  return got;
}

describe('ordered log between three real daemons', () => {
  it('scenario 1: a command from A is done; the same entry is applied on A, B and C', async () => {
    await installProbePolicies(['first']);
    for (const n of NAMES) await start(n);
    const r = await runCmd('desktop', '<@probe> apply first');
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ state: 'done', index: 1 });
    expect(words('desktop')).toEqual(['first']);
    expect(await waitWords('laptop', ['first'])).toEqual(['first']);
    expect(await waitWords('carol', ['first'])).toEqual(['first']);
  }, 60_000);

  it('scenario 2: B and C submit at the same time; both are done and the order is identical on the three machines', async () => {
    await installProbePolicies(['from-b', 'from-c']);
    for (const n of NAMES) await start(n);
    const [rb, rc] = await Promise.all([runCmd('laptop', '<@probe> apply from-b'), runCmd('carol', '<@probe> apply from-c')]);
    expect(rb.code, rb.err).toBe(0);
    expect(rc.code, rc.err).toBe(0);
    expect(JSON.parse(rb.out).state).toBe('done');
    expect(JSON.parse(rc.out).state).toBe('done');
    // the first machine to hold both commands fixes the reference order (the others must show exactly it)
    let order = words('desktop');
    for (let i = 0; i < 60 && order.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 250));
      order = words('desktop');
    }
    expect([...order].sort()).toEqual(['from-b', 'from-c']);
    expect(await waitWords('laptop', order)).toEqual(order);
    expect(await waitWords('carol', order)).toEqual(order);
  }, 60_000);

  it('scenario 3: C is asleep while A submits (done with A and B); when C starts again it catches up and applies the missed commands in order', async () => {
    await installProbePolicies(['missed-1', 'missed-2']);
    for (const n of NAMES) await start(n);
    // C goes to sleep: its daemon is stopped, A and B stay
    await stop('carol');
    const r1 = await runCmd('desktop', '<@probe> apply missed-1');
    const r2 = await runCmd('desktop', '<@probe> apply missed-2');
    expect(r1.code, r1.err).toBe(0);
    expect(r2.code, r2.err).toBe(0);
    expect(JSON.parse(r1.out).state).toBe('done');
    expect(JSON.parse(r2.out).state).toBe('done');
    expect(words('carol')).toEqual([]);
    await start('carol');
    expect(await waitWords('carol', ['missed-1', 'missed-2'])).toEqual(['missed-1', 'missed-2']);
    expect(words('laptop')).toEqual(['missed-1', 'missed-2']);
  }, 60_000);
});


// ---- D-LOG-12: the replicated alias command (`machine distribute -- <command>`), three real daemons, a REAL child process per node ----
// Every node has its OWN signed policy (written with `admin sign-policy` + `policy install`, as in production): its alias table and its allow lists. The tool is a
// node script (`node <script> apply <word>`, no native binary) that appends what it sees (arguments and MACHINE_LOG_*) to one file per node.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const uuidOf = (n: Name): string => readMachine(dirs[n]).uuid;
const slash = (p: string): string => p.replaceAll('\\', '/');
type Seen = { args: string[]; index: string; proposer: string; origin: string; self: string; catchup: string; proposalId: string };

function writeProbe(): string {
  const script = join(root, 'probe.cjs');
  writeFileSync(
    script,
    `const fs = require('node:fs'); const path = require('node:path'); const e = process.env;
fs.mkdirSync(path.join(__dirname, 'seen'), { recursive: true });
fs.appendFileSync(path.join(__dirname, 'seen', e.MACHINE_LOG_SELF + '.log'), JSON.stringify({ args: process.argv.slice(2), index: e.MACHINE_LOG_INDEX, proposer: e.MACHINE_LOG_PROPOSER, origin: e.MACHINE_LOG_ORIGIN, self: e.MACHINE_LOG_SELF, catchup: e.MACHINE_LOG_CATCHUP, proposalId: e.MACHINE_LOG_PROPOSAL_ID }) + '\\n');
`,
  );
  return script;
}
const seenOn = (n: Name): Seen[] => {
  try {
    return readFileSync(join(root, 'seen', `${uuidOf(n)}.log`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Seen);
  } catch {
    return [];
  }
};

/** Signs (on the admin machine) and installs the policy of one machine: this node's own alias table and allow lists. */
async function installPolicy(n: Name, body: { aliases?: Array<{ name: string; text: string }>; defaults: string[]; peers?: Partial<Record<Name, string[]>> }): Promise<void> {
  const entries = (list: string[]) => list.map((command) => ({ shell: SHELL, command }));
  const draft = {
    v: body.aliases === undefined ? 1 : 5,
    target: uuidOf(n),
    version: 1,
    baseVersion: 0,
    defaults: entries(body.defaults),
    peers: Object.fromEntries(Object.entries(body.peers ?? {}).map(([p, list]) => [uuidOf(p as Name), entries(list as string[])])),
    ...(body.aliases === undefined ? {} : { aliases: body.aliases }),
  };
  const draftFile = join(root, `draft-${n}.json`);
  const signed = join(root, `policy-${n}.json`);
  writeFileSync(draftFile, JSON.stringify(draft));
  await ok(dirs.desktop, ['admin', 'sign-policy', draftFile, '--no-distribute', '--out', signed], pass);
  await ok(dirs[n], ['policy', 'install', signed]);
}

/** Entries decided on one machine (files of its log/decided folder). */
const decidedCount = (n: Name): number => {
  try {
    return readdirSync(join(dirs[n], 'log', 'decided')).filter((f) => /^\d+\.json$/.test(f)).length;
  } catch {
    return 0;
  }
};
/** Waits (bounded) until `n` holds the allow view that `from` sent it (D-LOG-14). */
async function waitView(n: Name, from: Name, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (readAllowViews(dirs[n])[uuidOf(from)] === undefined) {
    if (Date.now() > end) {
      throw new Error(`${n} did not receive the allow view of ${from} within ${ms} ms: the allow-sync of the daemon of ${from} did not arrive`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

const runCmd = (n: Name, text: string, stdin?: string) =>
  cli(dirs[n], ['distribute', ...(stdin === undefined ? [] : ['--stdin']), '--json', '--', ...text.split(' ')], undefined, stdin === undefined ? undefined : { readStdin: async () => Buffer.from(stdin), stdinIsTty: false });
type Doc = { id: string; state: string; kind?: string; reason?: string; fix?: string; index?: number };
/** The outcome of one command on one node, once that node applied it (an applied outcome has its index). */
async function outcome(n: Name, id: string, ms = 20_000): Promise<Doc> {
  const end = Date.now() + ms;
  for (;;) {
    const r = await cli(dirs[n], ['distribute', 'result', id, '--json']);
    const doc = JSON.parse(r.out) as Doc;
    if (doc.index !== undefined || Date.now() > end) {
      return doc;
    }
    await new Promise((res) => setTimeout(res, 250));
  }
}

describe('replicated alias command between three real daemons (D-LOG-12)', () => {
  it('scenario 4: the command runs on all three machines, in the same order, with the proposer and the log context in the environment of the tool', async () => {
    const probe = `node ${slash(writeProbe())}`;
    const allowed = ['<@probe> apply one', '<@probe> apply two'];
    for (const n of NAMES) await installPolicy(n, { aliases: [{ name: 'probe', text: probe }], defaults: allowed });
    for (const n of NAMES) await start(n);
    const a = await runCmd('desktop', '<@probe> apply one');
    expect(a.code, a.err).toBe(0);
    const b = await runCmd('laptop', '<@probe> apply two');
    expect(b.code, b.err).toBe(0);
    for (const n of NAMES) {
      await outcome(n, (JSON.parse(a.out) as Doc).id);
      await outcome(n, (JSON.parse(b.out) as Doc).id);
    }
    for (const n of NAMES) {
      const seen = seenOn(n);
      expect(seen.map((s) => s.args), n).toEqual([['apply', 'one'], ['apply', 'two']]);
      expect(seen.map((s) => s.index), n).toEqual(['1', '2']);
      expect(seen.map((s) => s.self), n).toEqual([uuidOf(n), uuidOf(n)]);
      expect(seen.map((s) => s.catchup), n).toEqual(['0', '0']);
    }
    // the authenticated proposer is the machine that submitted (here the same as the origin)
    expect(seenOn('carol').map((s) => s.proposer)).toEqual([uuidOf('desktop'), uuidOf('laptop')]);
    expect(seenOn('carol').map((s) => s.origin)).toEqual([uuidOf('desktop'), uuidOf('laptop')]);
  }, 120_000);

  it('scenario 5: the pre-check refuses before submit when a machine that sent its allow list would not allow the command: exit 1, every machine and its fix, nothing decided', async () => {
    const probe = `node ${slash(writeProbe())}`;
    const alias = [{ name: 'probe', text: probe }];
    const cmds = ['<@probe> apply d1', '<@probe> apply c1'];
    // desktop: everybody (default list); laptop: ONLY carol has its own list there; carol: no alias at all
    await installPolicy('desktop', { aliases: alias, defaults: cmds });
    await installPolicy('laptop', { aliases: alias, defaults: [], peers: { carol: cmds } });
    await installPolicy('carol', { defaults: ['echo unused'] });
    for (const n of NAMES) await start(n);
    // each daemon sends its view at start: the submitter holds both before it submits
    await waitView('desktop', 'laptop');
    await waitView('desktop', 'carol');
    const before = NAMES.map(decidedCount);
    const r = await runCmd('desktop', '<@probe> apply d1');
    expect(r.code, r.out).toBe(1);
    expect(r.err).toContain('2 machines would not allow');
    expect(r.err).toMatch(/laptop: .*not allowed/s);
    expect(r.err).toContain('machine admin allow laptop');
    expect(r.err).toMatch(/carol: unknown command alias <@probe> on carol.*machine admin cmd-alias set carol probe/s);
    // nothing was submitted: no slot decided on any machine, nothing applied
    expect(NAMES.map(decidedCount)).toEqual(before);
    expect(before).toEqual([0, 0, 0]);
    for (const n of NAMES) expect(seenOn(n)).toEqual([]);
  }, 120_000);

  it('scenario 6: a machine whose view the submitter does not hold (asleep) is only a warning; when it starts, its apply records failed with the fix; the others applied', async () => {
    const probe = `node ${slash(writeProbe())}`;
    const alias = [{ name: 'probe', text: probe }];
    const cmds = ['<@probe> apply d1', '<@probe> apply c1'];
    // desktop: everybody; laptop: ONLY carol has its own list there (so it does not allow desktop); carol: alias and everybody
    await installPolicy('desktop', { aliases: alias, defaults: cmds });
    await installPolicy('laptop', { aliases: alias, defaults: [], peers: { carol: cmds } });
    await installPolicy('carol', { aliases: alias, defaults: cmds });
    // laptop is asleep: desktop never receives its view
    await start('desktop');
    await start('carol');
    await waitView('desktop', 'carol');
    const d1 = await runCmd('desktop', '<@probe> apply d1');
    expect(d1.code, d1.err).toBe(0);
    expect(d1.err).toMatch(/\[warn\] not checked on laptop/);
    const d1Doc = JSON.parse(d1.out) as Doc;
    expect(await outcome('desktop', d1Doc.id)).toMatchObject({ state: 'done' });
    expect(await outcome('carol', d1Doc.id)).toMatchObject({ state: 'done' });
    // laptop wakes, catches up and applies d1: desktop is not allowed there
    await start('laptop');
    const onLaptop = await outcome('laptop', d1Doc.id);
    expect(onLaptop.state).toBe('failed');
    expect(onLaptop.reason).toMatch(/not allowed here.*proposer desktop.*laptop/s);
    expect(onLaptop.reason).toMatch(/Fix: .*machine admin allow laptop/s);
    // carol proposes c1: the own list of carol on laptop allows it
    const c1 = await runCmd('carol', '<@probe> apply c1');
    expect(c1.code, c1.err).toBe(0);
    const c1Doc = JSON.parse(c1.out) as Doc;
    for (const n of NAMES) expect(await outcome(n, c1Doc.id), n).toMatchObject({ state: 'done' });
    expect(seenOn('desktop').map((s) => s.args[1])).toEqual(['d1', 'c1']);
    expect(seenOn('laptop').map((s) => s.args[1])).toEqual(['c1']);
    expect(seenOn('laptop')[0]).toMatchObject({ proposer: uuidOf('carol'), index: '2' });
  }, 120_000);
});
