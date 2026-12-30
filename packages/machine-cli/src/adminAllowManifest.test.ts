import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPolicyOp, nextPolicyBody, signPolicy, signPolicyOp, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { allowSetAll, allowSetAllExit, type AllowSetAllOptions } from './adminAllowSetAll.js';
import { updateConnection } from './connectionsStore.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { recordOp } from './opOutbox.js';
import { policyPendingFile, readPendingPolicy, recordInstalled, recordPending } from './policyRecord.js';
import { cli, ok, provision, targetHoldingCache } from './testing.js';

// `machine admin allow <machine>... --manifest <file>`: every entry of a batch-allow manifest on every named machine, one passphrase. Fakes only: the targets answer the
// policy read from the copy held by the admin folder and the delivery is injected (no relay, no daemon, no terminal).

const MANIFEST = {
  v: 1,
  name: 'task actor',
  entries: [
    { id: 'create', text: 'task create', why: 'create a task', actor: 'task', for: 'permanent', stdin: { format: 'json', chars: ['utf8-text', 'json'], max: '64k', fields: [{ key: 'title', type: { kind: 'text', max: 100 } }] } },
    { id: 'list', text: 'task list', why: 'list tasks', for: 'permanent' },
  ],
};

let root: string;
let a: string;
let b: string;
let c: string;
let passphrase: string;
const uuid = (dir: string): string => readMachine(dir).uuid;
const now = (): number => Math.floor(Date.now() / 1000);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-allow-manifest-'));
  a = join(root, 'a');
  b = join(root, 'b');
  c = join(root, 'c');
  passphrase = await provision(root, a, b, [{ shell: 'sh', command: 'plain command' }]);
  const prompt = async () => passphrase;
  await ok(c, ['init', '--name', 'server']);
  await ok(c, ['peer', 'info', '--out', join(root, 'c-info.json')]);
  await ok(a, ['admin', 'register', join(root, 'c-info.json'), '--out', join(root, 'for-a-c.json')], prompt);
  await ok(a, ['peer', 'import', join(root, 'for-a-c.json')]);
  for (const dir of [b, c]) updateConnection(a, uuid(dir), (cur) => ({ type: 'direct', ...(cur ?? {}), shell: 'sh' }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const report = (extra: Partial<DistributionReport>): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, ...extra });

interface Run {
  prompts: number;
  asked: string[];
  said: string;
  signed: SignedPolicy[];
}

async function run(over: Partial<AllowSetAllOptions> & { offline?: string[]; refuseDelivery?: string[] } = {}): Promise<Run & { result: Awaited<ReturnType<typeof allowSetAll>> }> {
  const seen: Run = { prompts: 0, asked: [], said: '', signed: [] };
  const { offline = [], refuseDelivery = [], ...options } = over;
  const result = await allowSetAll(a, {
    manifest: JSON.stringify(MANIFEST),
    allow: { manifestFile: 'task.json' },
    machines: ['laptop', 'server'],
    lifetime: {},
    check: false,
    prompt: async () => {
      seen.prompts++;
      return passphrase;
    },
    ask: async (label) => {
      seen.asked.push(label);
      return 'y';
    },
    say: (t) => {
      seen.said += t;
    },
    warn: (t) => {
      seen.said += t;
    },
    now,
    sessionFor: (reference) => targetHoldingCache(a, uuid(reference === 'server' ? c : b), !offline.includes(reference)).runner,
    audit: async () => undefined,
    distribute: async (signed) => {
      seen.signed.push(signed);
      const to = { toUuid: signed.body.target, toName: 'x', kind: 'policy' as const };
      return refuseDelivery.includes(signed.body.target) ? report({ offline: [{ ...to, cause: 'asleep' }] }) : report({ direct: [{ ...to, outcome: 'installed', ms: 5 }] });
    },
    ...options,
  });
  return { ...seen, result };
}

const sign = async (body: SignedPolicy['body']): Promise<SignedPolicy> => signPolicy(body, (await unlockAdminKey(a, async () => passphrase)).privateKeyPkcs8);

function edited(current: SignedPolicy['body'] | undefined, dir: string, command: string): SignedPolicy['body'] {
  const edit = nextPolicyBody(current, { target: uuid(dir), adminKeyId: readAdminPin(a).adminKeyId, now: now() }, { kind: 'allow', entry: { shell: 'sh', command } });
  if (!edit.changed) {
    throw new Error('fixture: nothing changed');
  }
  return edit.body;
}

/** What the admin holds as installed on `dir`: a first version with one command. */
async function installedOn(dir: string): Promise<void> {
  recordInstalled(a, await sign(edited(undefined, dir, 'held command')));
}

/** A policy of `dir` signed and never confirmed, one version above what the target holds. */
async function pendingEntry(dir: string, command: string): Promise<void> {
  const held = JSON.parse(readFileSync(join(a, 'policies', `${uuid(dir)}.json`), 'utf8')) as SignedPolicy;
  recordPending(a, await sign(edited(held.body, dir, command)));
}

const commands = (s: SignedPolicy): string[] => s.body.defaults.map((e) => ('command' in e ? e.command : e.template) as string);

describe('machine admin allow <machine>... --manifest', () => {
  it('one passphrase, one question, every entry on every machine, this one included, with actor and fields', async () => {
    await installedOn(b);
    await installedOn(c);
    const r = await run({ machines: ['desktop', 'laptop', 'server'] });
    expect(r.prompts).toBe(1);
    expect(r.asked).toHaveLength(1);
    expect(r.result.machines.map((m) => m.state)).toEqual(['installed', 'installed', 'installed']);
    expect(r.signed).toHaveLength(2);
    for (const s of r.signed) {
      expect(commands(s)).toEqual(['held command', 'task create', 'task list']);
      expect(s.body.defaults[1]).toMatchObject({ actor: 'task', input: { fields: [{ key: 'title' }] } });
    }
    expect(r.said).toContain('machine actor set task');
    expect(allowSetAllExit(r.result)).toBe(0);
  });

  it('says which entries are already allowed and does not duplicate them; a second run signs nothing', async () => {
    await installedOn(b);
    await installedOn(c);
    await run({ manifest: JSON.stringify({ ...MANIFEST, entries: [MANIFEST.entries[1]] }) });
    const r = await run();
    expect(r.said).toContain('already allowed, not repeated: list');
    expect(commands(r.signed[0] as SignedPolicy).filter((t) => t === 'task list')).toHaveLength(1);
    const again = await run({ sessionFor: () => { throw new Error('nothing to read'); } });
    expect(again.prompts).toBe(0);
    expect(again.signed).toHaveLength(0);
    expect(again.asked).toHaveLength(0);
    expect(again.said).toContain('nothing to sign');
    expect(again.said).toContain('machine admin policy refresh');
    expect(again.result.machines.map((m) => m.state)).toEqual(['unchanged', 'unchanged']);
    expect(allowSetAllExit(again.result)).toBe(0);
  });

  it('reads the machine again when a signed increment may have made the copy held here stale', async () => {
    await installedOn(b);
    await installedOn(c);
    await run();
    const body = buildPolicyOp({ target: uuid(b), adminKeyId: readAdminPin(a).adminKeyId, signer: uuid(a), now: now() + 1, items: [{ list: 'defaults', action: 'remove', shell: 'sh', text: 'task list', expanded: 'task list' }] });
    recordOp(a, signPolicyOp(body, (await unlockAdminKey(a, async () => passphrase)).privateKeyPkcs8));
    const r = await run();
    expect(r.prompts).toBe(1);
  });

  it('builds on a pending policy: its content is kept and the review says so', async () => {
    await installedOn(b);
    await installedOn(c);
    await pendingEntry(b, 'pending command');
    const r = await run();
    const forB = r.signed.find((s) => s.body.target === uuid(b)) as SignedPolicy;
    expect([forB.body.baseVersion, forB.body.version]).toEqual([1, 2]);
    expect(commands(forB)).toContain('pending command');
    expect(r.said).toContain('signed earlier as v2 and never confirmed');
    expect(existsSync(policyPendingFile(a, uuid(b)))).toBe(false);
  });

  it('a pending policy that already holds every entry is signed again, not reported as allowed', async () => {
    await installedOn(b);
    await installedOn(c);
    await run({ refuseDelivery: [uuid(c)] });
    expect(readPendingPolicy(a, uuid(c), readAdminPin(a).adminPublicKey)?.body.version).toBe(2);
    const r = await run({ machines: ['server'] });
    expect(r.result.machines.map((m) => m.state)).toEqual(['installed']);
    expect(commands(r.signed[0] as SignedPolicy)).toContain('task create');
  });

  it('partial failure: one retry command for the machines that were not signed', async () => {
    await installedOn(b);
    await installedOn(c);
    await pendingEntry(c, 'pending command');
    const r = await run({ offline: ['server'], lifetime: { for: '2d' } });
    expect(r.result.machines.map((m) => m.state)).toEqual(['installed', 'skipped']);
    expect(r.said).toContain('its pending v2 is untouched');
    expect(r.said).toContain('Retry, once server is fixed or awake: machine admin allow server --manifest task.json --for 2d\n');
    expect(allowSetAllExit(r.result)).toBe(1);
  });

  it('answering n signs nothing', async () => {
    await installedOn(b);
    await expect(run({ ask: async () => 'n' })).rejects.toThrow('Nothing was signed');
  });

  it('the command line takes several machines and refuses what a manifest cannot be combined with', async () => {
    const file = join(root, 'm.json');
    writeFileSync(file, JSON.stringify(MANIFEST));
    const unknown = await cli(a, ['admin', 'allow', 'laptop', 'nobody', '--manifest', file]);
    expect(unknown.err).toContain('nobody');
    const none = await cli(a, ['admin', 'allow', '--manifest', file]);
    expect(none.code).toBe(2);
    expect(none.err).toContain('needs a machine');
    for (const extra of [['--remove'], ['--list'], ['--actor', 'task'], ['--', 'ls']]) {
      const r = await cli(a, ['admin', 'allow', 'laptop', '--manifest', file, ...extra]);
      expect(r.code, extra.join(' ')).toBe(2);
      expect(r.err, extra.join(' ')).toContain('--manifest');
    }
  });
});
