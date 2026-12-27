import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SignedMessageRights, SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin } from './admin.js';
import { allowSetAll, allowSetAllExit, type AllowSetAllOptions } from './adminAllowSetAll.js';
import { runMessageRights } from './adminMessageRights.js';
import { messageRightsFile, readMessageRights } from './messageRightsStore.js';
import { updateConnection } from './connectionsStore.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { recordInstalled } from './policyRecord.js';
import { cli, fakeTarget, ok, policyAnswer, provision, targetHoldingCache, type FakeTarget } from './testing.js';

// `machine admin allow-set-all` (MACH-282, option B): ONE unlock, ONE review of every machine, N independently signed policies. Fakes only: the machines are files in a
// temp folder, the targets answer the policy read through fakeTarget and the delivery is injected (no relay, no daemon, no terminal).

const MANIFEST = {
  v: 1,
  name: 'task remote',
  tool: 'task 2026.12.1',
  aliases: [{ name: 'flow', text: '/opt/bin/flow' }],
  entries: [
    { id: 'flow-status', text: 'flow status', times: 5 },
    { id: 'flow-show', text: 'flow show <flowId:name> --json', for: '30d' },
    { id: 'flow-alias', text: '<@flow> sbx', for: '30d' },
  ],
};

let root: string;
let a: string;
let b: string;
let c: string;
let d: string;
let e: string;
let passphrase: string;
const uuid = (dir: string): string => readMachine(dir).uuid;
const now = (): number => Math.floor(Date.now() / 1000);

/** A machine that the admin machine trusts (a registration it signed and imported), initialized with `name`. */
async function addMachine(dir: string, name: string, info: string): Promise<void> {
  const prompt = async () => passphrase;
  await ok(dir, ['init', '--name', name]);
  await ok(dir, ['peer', 'info', '--out', join(root, `${info}-info.json`)]);
  await ok(a, ['admin', 'register', join(root, `${info}-info.json`), '--out', join(root, `for-a-${info}.json`)], prompt);
  await ok(a, ['peer', 'import', join(root, `for-a-${info}.json`)]);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-allow-set-all-'));
  a = join(root, 'a');
  b = join(root, 'b');
  c = join(root, 'c');
  d = join(root, 'd');
  e = join(root, 'e');
  passphrase = await provision(root, a, b, [{ shell: 'sh', command: 'plain command' }]);
  await addMachine(c, 'server', 'c');
  await addMachine(d, 'tablet', 'd');
  await addMachine(e, 'kiosk', 'e');
  // The shell of a machine is known on the admin machine (peer connect --shell): never guessed.
  for (const dir of [b, c, d, e]) updateConnection(a, uuid(dir), (cur) => ({ type: 'direct', ...(cur ?? {}), shell: 'sh' }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const direct = (toUuid: string, toName: string): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid, toName, kind: 'policy', outcome: 'installed', ms: 5 }] });
const queued = (toUuid: string, toName: string): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, offline: [{ toUuid, toName, kind: 'policy', cause: 'asleep' }] });

interface Run {
  prompts: string[];
  asked: string[];
  said: string[];
  warned: string[];
  signed: SignedPolicy[];
  sessions: Record<string, FakeTarget>;
}

/** laptop reads its recorded policy, server and tablet hold none, kiosk manages its own list (mode local). `queue`: the machines whose delivery goes offline. */
function setup(over: Partial<AllowSetAllOptions> = {}, queue: string[] = [], sessions: Record<string, FakeTarget> = {}): { run: Run; call: () => ReturnType<typeof allowSetAll> } {
  const run: Run = {
    prompts: [],
    asked: [],
    said: [],
    warned: [],
    signed: [],
    sessions: {
      laptop: targetHoldingCache(a, uuid(b)),
      server: targetHoldingCache(a, uuid(c)),
      tablet: targetHoldingCache(a, uuid(d)),
      kiosk: fakeTarget((frame) => policyAnswer(frame, undefined, { mode: 'local' })),
      ...sessions,
    },
  };
  const call = () =>
    allowSetAll(a, {
      manifest: JSON.stringify(MANIFEST),
      machines: ['laptop', 'server', 'tablet', 'kiosk'],
      lifetime: {},
      check: false,
      prompt: async (l) => (run.prompts.push(l), passphrase),
      ask: async (l) => (run.asked.push(l), 'y'),
      say: (t) => void run.said.push(t),
      warn: (t) => void run.warned.push(t),
      now,
      sessionFor: (reference) => (run.sessions[reference] as FakeTarget).runner,
      distribute: async (signed) => {
        run.signed.push(signed);
        const name = signed.body.target === uuid(b) ? 'laptop' : signed.body.target === uuid(c) ? 'server' : 'tablet';
        return queue.includes(name) ? queued(signed.body.target, name) : direct(signed.body.target, name);
      },
      ...over,
    });
  return { run, call };
}
const states = (r: Awaited<ReturnType<typeof allowSetAll>>): Record<string, string> => Object.fromEntries(r.machines.map((m) => [m.name, m.state]));
const screen = (run: Run): string => run.said.join('');

describe('machine admin allow-set-all: one unlock, one review, N signed policies', () => {
  it('three machines: ONE passphrase, ONE y/N naming them all, three bodies each on its own base (compare-and-set), the same entries and alias table in each', async () => {
    const { run, call } = setup({ machines: ['laptop', 'server', 'tablet'] });
    const r = await call();
    expect(run.prompts).toHaveLength(1);
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toMatch(/\[y\/N\]/);
    expect(states(r)).toEqual({ laptop: 'installed', server: 'installed', tablet: 'installed' });
    expect(run.signed).toHaveLength(3);
    const byTarget = new Map(run.signed.map((s) => [s.body.target, s]));
    expect([...byTarget.keys()].sort()).toEqual([uuid(b), uuid(c), uuid(d)].sort());
    // Each body is its own document on its own base: laptop was at version 1, the others hold nothing.
    expect([byTarget.get(uuid(b))?.body.baseVersion, byTarget.get(uuid(b))?.body.version]).toEqual([1, 2]);
    expect([byTarget.get(uuid(c))?.body.baseVersion, byTarget.get(uuid(c))?.body.version]).toEqual([0, 1]);
    expect(new Set(run.signed.map((s) => s.signature)).size).toBe(3);
    for (const s of run.signed) {
      expect(s.body.defaults.map((x) => x.command ?? x.template)).toEqual(expect.arrayContaining(['flow status', 'flow show <flowId:name> --json', '<@flow> sbx']));
      expect(s.body.aliases).toEqual([{ name: 'flow', text: '/opt/bin/flow' }]);
    }
    expect(byTarget.get(uuid(b))?.body.defaults.map((x) => x.command)).toContain('plain command');
    // The single screen names every machine and every entry (not a count), before the question.
    for (const name of ['laptop', 'server', 'tablet']) expect(screen(run)).toContain(name);
    expect(screen(run)).toMatch(/"flow status"/);
    expect(screen(run)).toMatch(/"flow show <flowId:name> --json"/);
    expect(screen(run)).toMatch(/<@flow> sbx/);
    expect(screen(run)).toMatch(/version 1 -> 2/);
  });

  it('a machine in mode local is listed and SKIPPED with the exact fix; the others are signed', async () => {
    const { run, call } = setup();
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed', server: 'installed', tablet: 'installed', kiosk: 'skipped' });
    const kiosk = r.machines.find((m) => m.name === 'kiosk');
    expect(kiosk?.cause).toMatch(/manages its own allow list/);
    expect(kiosk?.fix).toContain('machine batch-allow kiosk --manifest');
    expect(kiosk?.fix).toContain('machine policy allow-set');
    expect(screen(run)).toMatch(/kiosk[^\n]*skipped/i);
    expect(run.signed.map((s) => s.body.target)).not.toContain(uuid(e));
    expect(run.prompts).toHaveLength(1);
  });

  it('a machine that cannot be read is listed and SKIPPED (never signed on a copy), with the fix; its read costs no second passphrase', async () => {
    const { run, call } = setup({}, [], { server: targetHoldingCache(a, uuid(c), false) });
    const r = await call();
    expect(states(r)).toMatchObject({ laptop: 'installed', server: 'skipped', tablet: 'installed' });
    const server = r.machines.find((m) => m.name === 'server');
    expect(server?.cause).toMatch(/cannot be reached|did not answer/);
    expect(server?.fix).toMatch(/machine wake server|start server/);
    expect(run.signed.map((s) => s.body.target)).not.toContain(uuid(c));
    expect(run.prompts).toHaveLength(1);
  });

  it('a machine whose delivery goes offline is QUEUED, not failed', async () => {
    const { call } = setup({ machines: ['laptop', 'server'] }, ['server']);
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed', server: 'queued' });
  });

  it('a failed delivery is FAILED with its cause, and the other machines are still sent', async () => {
    const { run, call } = setup(
      {
        machines: ['laptop', 'server'],
        distribute: async (signed) => {
          run.signed.push(signed);
          if (signed.body.target === uuid(c)) {
            throw new Error('relay refused the document');
          }
          return direct(signed.body.target, 'laptop');
        },
      },
    );
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed', server: 'failed' });
    const server = r.machines.find((m) => m.name === 'server');
    expect(server?.cause).toContain('relay refused the document');
    expect(server?.fix).toContain('machine admin allow-set-all');
    expect(server?.fix).toContain('--machines server');
  });

  it('this machine as a target is installed here, with no connection and no delivery', async () => {
    const { run, call } = setup({ machines: ['desktop'] });
    const r = await call();
    expect(states(r)).toEqual({ desktop: 'installed' });
    expect(run.signed).toHaveLength(0);
    expect(existsSync(join(a, 'policy.json'))).toBe(true);
  });

  it('a machine that already allows everything has nothing to sign and is said so', async () => {
    const same = { v: 1, name: 'x', entries: [{ id: 'plain', text: 'plain command', for: '30d' }] };
    const { run, call } = setup({ manifest: JSON.stringify(same), machines: ['laptop', 'server'] });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'unchanged', server: 'installed' });
    expect(run.signed).toHaveLength(1);
  });

  it('a machine with an own list for a peer: warned, left out of scope (the entries go to its default list)', async () => {
    const draft = join(root, 'draft-c.json');
    writeFileSync(draft, JSON.stringify({ v: 1, target: uuid(c), version: 1, baseVersion: 0, defaults: [], peers: { [uuid(b)]: [{ shell: 'sh', command: 'own command' }] } }));
    await ok(a, ['admin', 'sign-policy', draft, '--no-distribute', '--out', join(root, 'policy-c.json')], async () => passphrase);
    recordInstalled(a, JSON.parse(readFileSync(join(root, 'policy-c.json'), 'utf8')));
    const { run, call } = setup({ machines: ['server'] });
    await call();
    expect(screen(run)).toMatch(/\[warn\][^\n]*own list[^\n]*NOT affected[^\n]*laptop/);
  });

  it('not confirmed: nothing is signed or sent', async () => {
    const { run, call } = setup({ ask: async () => 'n' });
    await expect(call()).rejects.toThrow(/not confirmed/);
    expect(run.signed).toHaveLength(0);
  });

  it('an empty answer (type-ahead Enter) does not abort: the question is asked again with the hint, then y signs', async () => {
    const answers = ['', 'y'];
    const { run, call } = setup({ machines: ['server'], ask: async (l) => (run.asked.push(l), answers.shift() as string) });
    const r = await call();
    expect(states(r)).toEqual({ server: 'installed' });
    expect(run.asked).toHaveLength(2);
    expect(run.asked[1]).toMatch(/^Type y then Enter to sign, n then Enter to cancel\.\nSign /);
  });

  it('three empty answers fail saying so and what to do; nothing is signed', async () => {
    const { run, call } = setup({ ask: async (l) => (run.asked.push(l), '') });
    await expect(call()).rejects.toThrow(/3 empty answers.*run the same command again in a terminal window and answer the question that appears with y then Enter/);
    expect(run.signed).toHaveLength(0);
  });

  it('n says "[info] cancelled: nothing was signed or sent" and signs nothing', async () => {
    const { run, call } = setup({ ask: async () => 'n' });
    await expect(call()).rejects.toThrow(/not confirmed/);
    expect(screen(run)).toContain('[info] cancelled: nothing was signed or sent');
    expect(run.signed).toHaveLength(0);
  });

  it('progress lines come before the question: one per machine read, then "do not press Enter yet"', async () => {
    let seen = '';
    const { run, call } = setup({ machines: ['laptop', 'server'], ask: async (l) => ((seen = screen(run)), run.asked.push(l), 'y') });
    await call();
    const at = (s: string): number => seen.indexOf(s);
    expect(at('[info] reading laptop')).toBeGreaterThanOrEqual(0);
    expect(at('[info] reading server')).toBeGreaterThan(at('[info] reading laptop'));
    expect(at('[info] Do not press Enter yet: the question comes next.')).toBeGreaterThan(at('[info] reading server'));
  });

  it('a manifest that is not valid fails BEFORE the passphrase, naming the problem', async () => {
    const { run, call } = setup({ manifest: JSON.stringify({ v: 1, name: 'x', entries: [] }) });
    await expect(call()).rejects.toThrow(/manifest not valid/);
    expect(run.prompts).toHaveLength(0);
    expect(run.sessions['laptop']?.sessions).toBe(0);
  });

  it('an entry with no lifetime hint and no --for fails BEFORE the passphrase, with the flags to give', async () => {
    const bare = { v: 1, name: 'x', entries: [{ id: 'bare', text: 'bare command' }] };
    const { run, call } = setup({ manifest: JSON.stringify(bare) });
    await expect(call()).rejects.toThrow(/--for <duration>/);
    expect(run.prompts).toHaveLength(0);
  });

  it('--for gives the lifetime of every entry', async () => {
    const bare = { v: 1, name: 'x', entries: [{ id: 'bare', text: 'bare command' }] };
    const { run, call } = setup({ manifest: JSON.stringify(bare), lifetime: { for: '1h' }, machines: ['server'] });
    await call();
    expect(run.signed[0]?.body.defaults[0]?.limits?.expiresAt).toBeGreaterThan(now());
  });

  it('an unknown machine in --machines fails before anything, with the fix', async () => {
    const { run, call } = setup({ machines: ['laptop', 'nope'] });
    await expect(call()).rejects.toThrow(/nope/);
    expect(run.prompts).toHaveLength(0);
  });
});

describe('machine admin allow-set-all --check', () => {
  it('prints the table from the copies held here and signs NOTHING: no passphrase, no connection, no document, no file', async () => {
    const { run, call } = setup({ check: true, prompt: async () => { throw new Error('the passphrase must not be asked by --check'); }, ask: async () => { throw new Error('no question in --check'); } });
    const r = await call();
    expect(r.checked).toBe(true);
    for (const name of ['laptop', 'server', 'tablet']) expect(run.sessions[name]?.sessions).toBe(0);
    expect(run.signed).toHaveLength(0);
    expect(readdirSync(join(a, 'policies')).filter((f) => f.includes('pending'))).toEqual([]);
    expect(screen(run)).toMatch(/laptop/);
    expect(screen(run)).toMatch(/"flow status"/);
    expect(screen(run)).toMatch(/--check[^\n]*nothing was signed|nothing was signed[^\n]*--check/i);
    // What the copy says is not what the machine holds now: said.
    expect(screen(run)).toMatch(/not read/i);
  });
});

describe('machine admin allow-set-all: the command', () => {
  const file = (m: unknown = MANIFEST): string => {
    const path = join(root, 'manifest.json');
    writeFileSync(path, JSON.stringify(m));
    return path;
  };

  it('--check with the default scope names every trusted machine, this one included, and signs nothing', async () => {
    const r = await cli(a, ['admin', 'allow-set-all', '--manifest', file(), '--check'], async () => { throw new Error('no passphrase in --check'); });
    expect(r.code, r.err).toBe(0);
    for (const name of ['desktop', 'laptop', 'server', 'tablet', 'kiosk']) expect(r.out).toContain(name);
    expect(existsSync(join(a, 'policies', `${uuid(b)}.pending.json`))).toBe(false);
  });

  it('--alias-defs <file>: read, and each machine is checked with its own definitions (--check shows the skipped one with its fix)', async () => {
    const defsFile = join(root, 'defs.json');
    writeFileSync(defsFile, JSON.stringify({ laptop: [{ name: 'flow', text: '/opt/bin/flow' }] }));
    const r = await cli(a, ['admin', 'allow-set-all', '--manifest', file(), '--alias-defs', defsFile, '--check', '--machines', 'laptop,server', '--json']);
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { machines: Array<{ name: string; state: string; fix?: string }> };
    expect(doc.machines.map((m) => [m.name, m.state])).toEqual([['laptop', 'planned'], ['server', 'skipped']]);
    expect(doc.machines[1]?.fix).toContain('"server"');
  });

  it('without --manifest: a usage failure with the command to run', async () => {
    const r = await cli(a, ['admin', 'allow-set-all', '--check']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/--manifest/);
    expect(r.err).toMatch(/machine admin allow-set-all --manifest/);
  });

  it('--json --check: one document with a row per machine', async () => {
    const r = await cli(a, ['admin', 'allow-set-all', '--manifest', file(), '--check', '--machines', 'laptop,server', '--json']);
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { kind: string; checked: boolean; machines: Array<{ name: string; state: string }> };
    expect(doc.kind).toBe('allow-set-all');
    expect(doc.checked).toBe(true);
    expect(doc.machines.map((m) => m.name)).toEqual(['laptop', 'server']);
  });
});

describe('machine admin allow-set-all --alias-defs: the same commands everywhere, the definition of each alias per machine', () => {
  const defs = (over: Record<string, unknown> = {}): string =>
    JSON.stringify({ laptop: [{ name: 'flow', text: 'C:/Tools/flow.exe' }], server: [{ name: 'flow', text: '/opt/bin/flow' }], tablet: [{ name: 'flow', text: '/usr/local/bin/flow' }], ...over });

  it('installs the SAME entries on three machines with the definition of EACH machine in its alias table (replacing the manifest one), shown in full, one passphrase', async () => {
    const { run, call } = setup({ machines: ['laptop', 'server', 'tablet'], aliasDefs: defs() });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed', server: 'installed', tablet: 'installed' });
    expect(run.prompts).toHaveLength(1);
    const textOf = (dir: string): string | undefined => run.signed.find((s) => s.body.target === uuid(dir))?.body.aliases?.find((x) => x.name === 'flow')?.text;
    expect([textOf(b), textOf(c), textOf(d)]).toEqual(['C:/Tools/flow.exe', '/opt/bin/flow', '/usr/local/bin/flow']);
    for (const s of run.signed) expect(s.body.defaults.map((x) => x.command ?? x.template)).toEqual(expect.arrayContaining(['flow status', '<@flow> sbx']));
    for (const text of ['C:/Tools/flow.exe', '/opt/bin/flow', '/usr/local/bin/flow']) expect(screen(run)).toContain(`+ alias <@flow> = ${text}`);
  });

  it('a machine that uses an alias with no definition (none in --alias-defs, none held here) is refused with the fix BEFORE the passphrase; the others go on', async () => {
    const { run, call } = setup({ machines: ['laptop', 'tablet'], aliasDefs: defs({ tablet: undefined }) });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed', tablet: 'skipped' });
    const tablet = r.machines.find((m) => m.name === 'tablet');
    expect(tablet?.cause).toMatch(/<@flow>[^\n]*--alias-defs/);
    expect(tablet?.fix).toContain('"tablet"');
    expect(run.sessions['tablet']?.sessions).toBe(0);
    expect(run.signed.map((s) => s.body.target)).not.toContain(uuid(d));
    // Only that machine: no passphrase is asked at all.
    const alone = setup({ machines: ['tablet'], aliasDefs: defs({ tablet: undefined }) });
    await alone.call();
    expect(alone.run.prompts).toHaveLength(0);
  });

  it('an alias that an entry uses is signed even when the entry, once expanded, is already allowed (the machine then holds the alias)', async () => {
    const covered = { v: 1, name: 'x', entries: [{ id: 'pc', text: '<@pc> command', for: '30d' }] };
    const { run, call } = setup({ manifest: JSON.stringify(covered), machines: ['laptop'], aliasDefs: JSON.stringify({ laptop: [{ name: 'pc', text: 'plain' }] }) });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed' });
    expect(run.signed[0]?.body.aliases).toEqual([{ name: 'pc', text: 'plain' }]);
    expect(run.signed[0]?.body.version).toBe(2);
    expect(screen(run)).toMatch(/version 1 -> 2: 0 entries added, 1 alias/);
  });

  it('a name that is not a machine of the command fails BEFORE the passphrase, naming it', async () => {
    const { run, call } = setup({ machines: ['laptop'], aliasDefs: defs({ ghost: [{ name: 'flow', text: '/x/flow' }] }) });
    await expect(call()).rejects.toThrow(/"ghost"/);
    expect(run.prompts).toHaveLength(0);
  });

  it('a program path that can never match (a space) is refused BEFORE the passphrase, with the link to create', async () => {
    const { run, call } = setup({ machines: ['laptop'], aliasDefs: defs({ laptop: [{ name: 'flow', text: 'C:/Program Files/Flow/flow.exe' }] }) });
    await expect(call()).rejects.toThrow(/laptop[\s\S]*flow[\s\S]*mklink/);
    expect(run.prompts).toHaveLength(0);
  });

  it('a definition that is not a valid alias is refused by the manifest rules, naming the machine', async () => {
    const { run, call } = setup({ machines: ['laptop'], aliasDefs: defs({ laptop: [{ name: 'Bad Name', text: '/x/flow' }] }) });
    await expect(call()).rejects.toThrow(/laptop/);
    expect(run.prompts).toHaveLength(0);
  });
});

describe('machine admin allow-set-all --replace-alias / --drop-alias: change or drop a signed alias with the same passphrase (MACH-292)', () => {
  const withFlow = (text: string): string => JSON.stringify({ ...MANIFEST, aliases: [{ name: 'flow', text }] });
  /** Every machine given holds <@flow> = /opt/bin/flow and the entries of the manifest (signed by a first run). */
  async function seeded(machines: string[]): Promise<void> {
    await setup({ machines }).call();
  }

  it('without --replace-alias a changed text stays refused, and the review names the flag', async () => {
    await seeded(['laptop']);
    const { run, call } = setup({ manifest: withFlow('/new/bin/flow'), machines: ['laptop'], check: true });
    await call();
    expect(screen(run)).toContain('--replace-alias flow');
  });

  it('--replace-alias: ONE passphrase, the text is replaced on every machine, the review shows old and new text and every entry that uses it', async () => {
    await seeded(['laptop', 'server']);
    const { run, call } = setup({ manifest: withFlow('/new/bin/flow'), machines: ['laptop', 'server'], replaceAlias: ['flow'] });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed', server: 'installed' });
    expect(run.prompts).toHaveLength(1);
    expect(run.asked).toHaveLength(1);
    expect(run.signed).toHaveLength(2);
    for (const s of run.signed) {
      expect(s.body.aliases).toEqual([{ name: 'flow', text: '/new/bin/flow' }]);
    }
    // One version up on each base: laptop held 1 then the first run signed 2, server was built from nothing (1 then 2).
    expect(run.signed.map((s) => [s.body.target === uuid(b) ? 'laptop' : 'server', s.body.version])).toEqual([['laptop', 3], ['server', 2]]);
    const text = screen(run);
    expect(text).toContain('old: /opt/bin/flow');
    expect(text).toContain('new: /new/bin/flow');
    expect(text).toContain('was: /opt/bin/flow sbx');
    expect(text).toContain('now: /new/bin/flow sbx');
    expect(text).toMatch(/1 alias replaced/);
  });

  it('--check shows the same replacement and signs nothing', async () => {
    await seeded(['laptop']);
    const { run, call } = setup({ manifest: withFlow('/new/bin/flow'), machines: ['laptop'], replaceAlias: ['flow'], check: true });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'planned' });
    expect(screen(run)).toContain('new: /new/bin/flow');
    expect(run.signed).toHaveLength(0);
    expect(run.prompts).toHaveLength(0);
  });

  it('--replace-alias of a name that no definition gives is refused BEFORE the passphrase', async () => {
    const { run, call } = setup({ machines: ['laptop'], replaceAlias: ['nope'] });
    await expect(call()).rejects.toThrow(/--replace-alias[\s\S]*nope[\s\S]*Nothing was signed/);
    expect(run.prompts).toHaveLength(0);
  });

  it('--drop-alias: the alias AND the entries that use it are removed in the same policy, all listed in the review; the other entries stay', async () => {
    await seeded(['laptop']);
    const rest = { v: 1, name: 'x', entries: [{ id: 'up', text: 'uptime', for: '30d' }] };
    const { run, call } = setup({ manifest: JSON.stringify(rest), machines: ['laptop'], dropAlias: ['flow'] });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed' });
    const body = run.signed[0]?.body;
    expect(body?.aliases).toBeUndefined();
    const texts = body?.defaults.map((x) => x.command ?? x.template);
    expect(texts).toEqual(expect.arrayContaining(['plain command', 'uptime']));
    expect(texts).not.toContain('<@flow> sbx');
    const text = screen(run);
    expect(text).toContain('- alias <@flow> = /opt/bin/flow');
    expect(text).toContain('<@flow> sbx');
    expect(text).toMatch(/1 alias dropped/);
  });

  it('--drop-alias of a name no machine defines is refused once the machines are read, before anything is signed', async () => {
    const { run, call } = setup({ machines: ['laptop'], dropAlias: ['ghost'] });
    await expect(call()).rejects.toThrow(/--drop-alias[\s\S]*ghost[\s\S]*Nothing was signed/);
    expect(run.signed).toHaveLength(0);
  });

  it('a manifest whose entries use a dropped alias skips the machine with the cause', async () => {
    await seeded(['laptop']);
    const { call } = setup({ machines: ['laptop'], dropAlias: ['flow'] });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'skipped' });
    expect(r.machines[0]?.cause).toMatch(/<@flow>[\s\S]*--drop-alias/);
  });

  it('--replace-alias and --drop-alias on one name is refused', async () => {
    const { run, call } = setup({ machines: ['laptop'], replaceAlias: ['flow'], dropAlias: ['flow'] });
    await expect(call()).rejects.toThrow(/both/);
    expect(run.prompts).toHaveLength(0);
  });
});

describe('machine admin allow-set-all --message-right: the policies and the message rights under ONE passphrase', () => {
  const RIGHT = 'flow-request:desktop:laptop';
  const RIGHT2 = 'flow-result:laptop:desktop';
  const held = () => readMessageRights(a, readAdminPin(a).adminPublicKey);
  const report = (over: Partial<DistributionReport> = {}): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, ...over });
  /** Message rights that the admin machine already signed (one right), so the new document must keep it. */
  async function seedRights(): Promise<void> {
    await runMessageRights(a, { action: { kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }, prompt: async () => passphrase, say: () => undefined, now, distribute: async () => report() });
  }
  const rightsSetup = (over: Partial<AllowSetAllOptions> = {}) => {
    const sentRights: SignedMessageRights[] = [];
    const s = setup({ distributeRights: async (_c, signed) => (sentRights.push(signed), report()), ...over });
    return { ...s, sentRights };
  };

  it('policies and rights: ONE passphrase, ONE y/N, the rights table in the review, the new document keeps the existing right and its serial goes up', async () => {
    await seedRights();
    const before = held() as SignedMessageRights;
    const { run, call, sentRights } = rightsSetup({ machines: ['laptop'], messageRights: [RIGHT, RIGHT2] });
    const r = await call();
    expect(run.prompts).toHaveLength(1);
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toMatch(/message rights/);
    expect(states(r)).toEqual({ laptop: 'installed' });
    expect(r.messageRights?.state).toBe('signed');
    expect(run.signed).toHaveLength(1);
    expect(sentRights).toHaveLength(1);
    const topics = (held() as SignedMessageRights).body.rights.flatMap((e) => e.topics);
    expect(topics.sort()).toEqual(['flow-request', 'flow-result', 'task']);
    expect((held() as SignedMessageRights).body.serial).toBeGreaterThan(before.body.serial);
    expect(screen(run)).toMatch(/flow-request\s+desktop -> laptop\s+new/);
    expect(screen(run)).toMatch(/message rights/);
  });

  it('without --manifest only the rights are signed: one passphrase, no machine is read', async () => {
    const { run, call } = rightsSetup({ manifest: undefined, machines: undefined, messageRights: [RIGHT] });
    const r = await call();
    expect(run.prompts).toHaveLength(1);
    expect(r.machines).toEqual([]);
    expect(r.messageRights?.state).toBe('signed');
    expect(run.signed).toHaveLength(0);
    expect((held() as SignedMessageRights).body.rights.flatMap((e) => e.topics)).toEqual(['flow-request']);
  });

  it('--check shows the table, signs and stores nothing, asks no passphrase', async () => {
    await seedRights();
    const before = held();
    const { run, call } = rightsSetup({ machines: ['laptop'], messageRights: [RIGHT], check: true });
    const r = await call();
    expect(run.prompts).toHaveLength(0);
    expect(r.messageRights?.state).toBe('planned');
    expect(screen(run)).toMatch(/flow-request\s+desktop -> laptop\s+new/);
    expect(held()).toEqual(before);
  });

  it('a right that is already signed is shown as already present, and nothing is signed or asked', async () => {
    await seedRights();
    const { run, call } = rightsSetup({ manifest: undefined, machines: undefined, messageRights: ['task:desktop:laptop'] });
    const r = await call();
    expect(run.prompts).toHaveLength(0);
    expect(run.asked).toHaveLength(0);
    expect(r.messageRights?.state).toBe('unchanged');
    expect(screen(run)).toMatch(/already present/);
  });

  it('a stored document that does not verify stops BEFORE the passphrase, with the fix', async () => {
    await seedRights();
    writeFileSync(messageRightsFile(a), 'garbage');
    const { run, call } = rightsSetup({ machines: ['laptop'], messageRights: [RIGHT] });
    await expect(call()).rejects.toThrow(/cannot be used.*Delete it/s);
    expect(run.prompts).toHaveLength(0);
    expect(run.signed).toHaveLength(0);
  });

  it('a malformed --message-right or an unknown machine is refused BEFORE the passphrase', async () => {
    for (const bad of ['flow-request:desktop', 'Bad Topic:desktop:laptop', 'flow-request:nobody:laptop']) {
      const { run, call } = rightsSetup({ machines: ['laptop'], messageRights: [bad] });
      await expect(call()).rejects.toThrow();
      expect(run.prompts).toHaveLength(0);
    }
  });

  it('flags that only act on a manifest are refused when no --manifest is given', async () => {
    const { run, call } = rightsSetup({ manifest: undefined, machines: undefined, messageRights: [RIGHT], replaceAlias: ['flow'] });
    await expect(call()).rejects.toThrow(/--replace-alias.*no --manifest/);
    expect(run.prompts).toHaveLength(0);
  });

  it('the rights are signed but a machine could not be told: said as failed with signed state, the policies stay installed', async () => {
    const { run, call } = rightsSetup({ machines: ['laptop'], messageRights: [RIGHT], distributeRights: async () => report({ failures: [{ toUuid: 'u', toName: 'laptop', kind: 'message-rights', id: undefined, message: 'asleep' }] }) });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed' });
    expect(r.messageRights).toMatchObject({ state: 'failed', signed: true });
    expect(held()?.body.rights).toHaveLength(1);
    expect(run.warned.join('')).toMatch(/Signed: the policy of laptop, the message rights/);
  });

  it('the rights cannot be signed after the passphrase: the policies are kept, the message says what is missing and the command to finish', async () => {
    const { run, call } = rightsSetup({
      machines: ['laptop'],
      messageRights: [RIGHT],
      // The stored document breaks between the review and the signature.
      ask: async (l) => (run.asked.push(l), writeFileSync(messageRightsFile(a), 'garbage'), 'y'),
    });
    const r = await call();
    expect(states(r)).toEqual({ laptop: 'installed' });
    expect(r.messageRights).toMatchObject({ state: 'failed', signed: false });
    const warned = run.warned.join('');
    expect(warned).toMatch(/message rights NOT signed/);
    expect(warned).toContain('machine admin allow-set-all --message-right flow-request:desktop:laptop');
    expect(warned).toMatch(/Signed: the policy of laptop\. Not signed or not delivered: the message rights/);
  });

  it('the command: --message-right alone with --check works with no manifest', async () => {
    const r = await cli(a, ['admin', 'allow-set-all', '--message-right', RIGHT, '--check'], async () => { throw new Error('no passphrase in --check'); });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/flow-request\s+desktop -> laptop\s+new/);
    expect(existsSync(messageRightsFile(a))).toBe(false);
  });

  it('the command: neither --manifest nor --message-right is a usage failure with the fix', async () => {
    const r = await cli(a, ['admin', 'allow-set-all', '--check']);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('--message-right');
  });
});

describe('machine admin allow-set-all: review items of MACH-282 (guard once, drop typo first, exit code)', () => {
  const withMsys = JSON.stringify({ ...MANIFEST, entries: [...MANIFEST.entries, { id: 'ls-home', text: 'ls C:/Program Files/Git/Users/me', for: '30d' }] });
  // laptop (the FIRST machine) has no definition for <@flow>: it is skipped while the manifest is prepared.
  const defsWithoutLaptop = JSON.stringify({ server: [{ name: 'flow', text: '/opt/bin/flow' }], tablet: [{ name: 'flow', text: '/usr/local/bin/flow' }] });

  it('the msys guard runs once for the whole manifest even when the first machine is skipped', async () => {
    const { run, call } = setup({ manifest: withMsys, aliasDefs: defsWithoutLaptop, machines: ['laptop', 'server', 'tablet'] });
    await expect(call()).rejects.toThrow(/entry 4 \(ls-home\)[\s\S]*--allow-msys-paths/);
    expect(run.prompts).toHaveLength(0);
  });

  it('acknowledged: ONE warning for the manifest, not one per machine', async () => {
    const { run, call } = setup({ manifest: withMsys, machines: ['laptop', 'server', 'tablet'], allowMsysPaths: true });
    await call();
    expect(run.warned.filter((w) => w.includes('entry 4 (ls-home)'))).toHaveLength(1);
  });

  it('--drop-alias typo: refused BEFORE the passphrase and before any machine is read', async () => {
    const { run, call } = setup({ machines: ['laptop', 'server'], dropAlias: ['ghost'] });
    await expect(call()).rejects.toThrow(/--drop-alias[\s\S]*ghost[\s\S]*Nothing was signed/);
    expect(run.prompts).toHaveLength(0);
    expect(screen(run)).not.toMatch(/reading/);
    expect(run.warned.join('')).not.toMatch(/Reading the policy/);
  });

  it('exit code: a machine skipped by design (local policy mode) does not make the exit non-zero, the warning line stays', async () => {
    const { run, call } = setup();
    const r = await call();
    expect(r.machines.find((m) => m.name === 'kiosk')).toMatchObject({ state: 'skipped', byDesign: true });
    expect(allowSetAllExit(r)).toBe(0);
    expect(run.warned.join('')).toMatch(/\[skip\] kiosk[\s\S]*machine policy allow-set/);
  });

  it('exit code: an unreachable machine (a real failure) is still 1, even next to a local one', async () => {
    const { call } = setup({}, [], { server: targetHoldingCache(a, uuid(c), false) });
    const r = await call();
    expect(r.machines.find((m) => m.name === 'server')).toMatchObject({ state: 'skipped' });
    expect(r.machines.find((m) => m.name === 'server')?.byDesign).toBeUndefined();
    expect(allowSetAllExit(r)).toBe(1);
  });

  it('exit code: a failed delivery is 1; a refused rights document is 1', () => {
    const failed = { kind: 'allow-set-all' as const, checked: false, machines: [{ name: 'x', uuid: 'u', state: 'failed' as const }] };
    expect(allowSetAllExit(failed)).toBe(1);
    expect(allowSetAllExit({ kind: 'allow-set-all', checked: false, machines: [], messageRights: { state: 'failed', signed: false, rows: [] } })).toBe(1);
  });
});
