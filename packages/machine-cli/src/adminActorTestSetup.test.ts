import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nextPolicyBody, signPolicy, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { actorTestSetup, actorTestExit, type ActorTestOptions } from './adminActorTestSetup.js';
import { updateConnection } from './connectionsStore.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { policyPendingFile, readPendingPolicy, recordInstalled, recordPending } from './policyRecord.js';
import { cli, ok, provision, targetHoldingCache } from './testing.js';

// `machine admin actor test-setup` (MACH-331): the test actor and one test message on several machines, one passphrase. Fakes only: the targets answer the policy read from
// the copy held by the admin folder and the delivery is injected (no relay, no daemon, no terminal).

let root: string;
let a: string;
let b: string;
let c: string;
let passphrase: string;
const uuid = (dir: string): string => readMachine(dir).uuid;
const now = (): number => Math.floor(Date.now() / 1000);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-actor-test-'));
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
const direct = (toUuid: string, toName: string): DistributionReport => report({ direct: [{ toUuid, toName, kind: 'policy', outcome: 'installed', ms: 5 }] });

const names = async (): Promise<{ b: string; c: string }> => ({ b: (await nameOf(b)), c: 'server' });
async function nameOf(dir: string): Promise<string> {
  return (await cli(dir, ['peer', 'info', '--json'])).out.match(/"name":\s*"([^"]+)"/)?.[1] as string;
}

interface Run {
  prompts: number;
  asked: string[];
  said: string;
  signed: SignedPolicy[];
}

async function run(over: Partial<ActorTestOptions> & { offline?: string[]; refuseDelivery?: string[] } = {}): Promise<Run & { result: Awaited<ReturnType<typeof actorTestSetup>> }> {
  const seen: Run = { prompts: 0, asked: [], said: '', signed: [] };
  const n = await names();
  const { offline = [], refuseDelivery = [], ...options } = over;
  const result = await actorTestSetup(a, {
    machines: [n.b, n.c],
    remove: false,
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
    sessionFor: (reference) => targetHoldingCache(a, uuid(reference === n.c ? c : b), !offline.includes(reference)).runner,
    audit: async () => undefined,
    distribute: async (signed) => {
      seen.signed.push(signed);
      if (refuseDelivery.includes(signed.body.target)) {
        return report({ offline: [{ toUuid: signed.body.target, toName: 'x', kind: 'policy', cause: 'asleep' }] });
      }
      return direct(signed.body.target, 'x');
    },
    ...options,
  });
  return { ...seen, result };
}

/** A policy of `dir` signed by the admin and recorded as pending (never confirmed), one version above what the target holds. */
async function pendingEntry(dir: string, command: string): Promise<SignedPolicy> {
  const pin = readAdminPin(a);
  const held = JSON.parse((await import('node:fs')).readFileSync(join(a, 'policies', `${uuid(dir)}.json`), 'utf8')) as SignedPolicy;
  const edit = nextPolicyBody(held.body, { target: uuid(dir), adminKeyId: pin.adminKeyId, now: now() }, { kind: 'allow', entry: { shell: 'sh', command } });
  if (!edit.changed) {
    throw new Error('fixture: nothing changed');
  }
  const key = await unlockAdminKey(a, async () => passphrase);
  const signed = signPolicy(edit.body, key.privateKeyPkcs8);
  recordPending(a, signed);
  return signed;
}

/** What the admin holds as installed on `dir`: a first version with one command. */
async function installedOn(dir: string): Promise<SignedPolicy> {
  const pin = readAdminPin(a);
  const edit = nextPolicyBody(undefined, { target: uuid(dir), adminKeyId: pin.adminKeyId, now: now() }, { kind: 'allow', entry: { shell: 'sh', command: 'held command' } });
  if (!edit.changed) {
    throw new Error('fixture: nothing changed');
  }
  const signed = signPolicy(edit.body, (await unlockAdminKey(a, async () => passphrase)).privateKeyPkcs8);
  recordInstalled(a, signed);
  return signed;
}

describe('machine admin actor test-setup (MACH-331)', () => {
  it('asks the passphrase once and the question once, and signs the actor and the message on every machine', async () => {
    await installedOn(b);
    await installedOn(c);
    const r = await run();
    expect(r.prompts).toBe(1);
    expect(r.asked).toHaveLength(1);
    expect(r.signed).toHaveLength(2);
    for (const { body } of r.signed) {
      expect(body.actors).toEqual([{ name: 'machine-test', command: ['machine:test-actor'] }]);
      expect(body.defaults).toContainEqual({ shell: 'sh', command: 'test message', actor: 'machine-test' });
      expect(body.defaults).toContainEqual({ shell: 'sh', command: 'held command' });
      expect(body.version).toBe(2);
    }
    expect(r.said).toContain('+ actor "machine-test"');
    expect(r.said).toContain('machine distribute --actor machine-test -- test message');
    expect(actorTestExit(r.result)).toBe(0);
  });

  it('builds on a pending policy: its content is kept, the review says so', async () => {
    await installedOn(b);
    await installedOn(c);
    await pendingEntry(b, 'pending command');
    const r = await run();
    const forB = r.signed.find((s) => s.body.target === uuid(b)) as SignedPolicy;
    expect(forB.body.baseVersion).toBe(1);
    expect(forB.body.version).toBe(2);
    expect(forB.body.defaults).toContainEqual({ shell: 'sh', command: 'pending command' });
    expect(r.said).toContain('signed earlier as v2 and never confirmed');
    expect(r.said).toContain('pending command');
    expect(existsSync(policyPendingFile(a, uuid(b)))).toBe(false);
  });

  it('a machine that cannot be reached is not signed: the report says it and gives the one command to retry', async () => {
    await installedOn(b);
    await installedOn(c);
    await pendingEntry(c, 'pending command');
    const n = await names();
    const r = await run({ offline: [n.c] });
    expect(r.signed).toHaveLength(1);
    expect(r.result.machines.map((m) => m.state)).toEqual(['installed', 'skipped']);
    expect(r.said).toContain('its pending v2 is untouched');
    expect(r.said).toContain(`machine admin actor test-setup ${n.c}`);
    expect(actorTestExit(r.result)).toBe(1);
  });

  it('a signed policy that is not delivered is reported as waiting and stays pending', async () => {
    await installedOn(b);
    await installedOn(c);
    const r = await run({ refuseDelivery: [uuid(c)] });
    expect(r.result.machines.map((m) => m.state)).toEqual(['installed', 'queued']);
    expect(readPendingPolicy(a, uuid(c), readAdminPin(a).adminPublicKey)?.body.version).toBe(2);
  });

  it('--remove takes the actor and its message away, and does nothing when there is none', async () => {
    await installedOn(b);
    await installedOn(c);
    await run();
    const r = await run({ remove: true });
    expect(r.signed).toHaveLength(2);
    for (const { body } of r.signed) {
      expect(body.actors).toBeUndefined();
      expect(body.defaults).toEqual([{ shell: 'sh', command: 'held command' }]);
    }
    const again = await run({ remove: true });
    expect(again.signed).toHaveLength(0);
    expect(again.asked).toHaveLength(0);
    expect(again.result.machines.map((m) => m.state)).toEqual(['unchanged', 'unchanged']);
  });

  it('answering n signs nothing', async () => {
    await installedOn(b);
    await expect(run({ ask: async () => 'n' })).rejects.toThrow('Nothing was signed');
  });

  it('the command line refuses a call without a machine and takes --remove', async () => {
    const none = await cli(a, ['admin', 'actor', 'test-setup']);
    expect(none.code).toBe(2);
    expect(none.err).toContain('machine admin actor test-setup <machine>');
    const unknown = await cli(a, ['admin', 'actor', 'test-setup', 'nobody', '--remove']);
    expect(unknown.err).not.toContain('--remove does not apply');
    expect(unknown.err).toContain('nobody');
  });
});
