import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyPolicyOp, type InputDeclaration, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { policyRecordFile, runAllow } from './adminAllow.js';
import { readAdminPin } from './admin.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { listOps } from './opOutbox.js';
import { noteOpsLevel, readOpsCapability } from './opsCapabilityStore.js';
import { fakePeer, olderBuildReply, opStatusReply, type FakePeer } from './opsTesting.js';
import { acknowledgeSignedPolicies, provision } from './testing.js';

// MACH-239 step 4: `machine admin allow <machine> -- <command>` to a target KNOWN to take allows (writes: true, D-237-1) is ONE signed format 2 op, no read of the
// target, no whole policy. Anything else goes as the whole policy it always did, with a line that says why and what to do (never a silent fallback).

const now = () => Math.floor(Date.now() / 1000);
let root: string;
let a: string;
let b: string;
let pass: string;
let uuid: string;

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-allowop-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: 'sh', command: 'echo listed' }]);
  uuid = readMachine(b).uuid;
});
afterEach(() => {
  acknowledgeSignedPolicies(false);
  rmSync(root, { recursive: true, force: true });
});

const direct = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid: uuid, toName: 'laptop', kind: 'policy-op', outcome: 'installed', ms: 4 }] });
const offline = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, offline: [{ toUuid: uuid, toName: 'laptop', kind: 'policy-op', cause: 'connect timed out' }] });

function harness(peer: FakePeer, report: () => DistributionReport = direct, answer = 'y') {
  const run = { said: [] as string[], warned: [] as string[], asked: [] as string[], prompts: [] as string[], sent: [] as SignedPolicyOp[], details: [] as string[] };
  const common = {
    prompt: async (label: string) => (run.prompts.push(label), pass),
    ask: async (label: string) => (run.asked.push(label), answer),
    say: (t: string) => run.said.push(t),
    warn: (t: string) => run.warned.push(t),
    detail: (t: string) => run.details.push(t),
    now,
    withSession: peer.runner,
    distributeOp: async (op: SignedPolicyOp) => (run.sent.push(op), report()),
  };
  return { ...run, common };
}
const writesCapable = () => noteOpsLevel(a, { target: uuid, level: 1, source: 'op-status', now: now() - 5, writes: true });
const allow = (h: ReturnType<typeof harness>, over: Record<string, unknown> = {}) => runAllow(a, { reference: 'laptop', mode: 'allow', command: 'echo hello', shell: 'sh', ...h.common, ...over });
const cacheVersion = (): number => JSON.parse(readFileSync(policyRecordFile(a, uuid), 'utf8')).body.version;

describe('an allow to a target known to take allows', () => {
  it('is one signed format 2 op: no connection, no read, one question, one passphrase, the cached policy untouched', async () => {
    writesCapable();
    const peer = fakePeer(opStatusReply(), false);
    const h = harness(peer);
    const r = await allow(h);
    expect(r).toMatchObject({ kind: 'signed-op', name: 'laptop', delivery: 'direct', failed: false });
    expect(peer.sessions).toBe(0);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toMatch(/Allow this on "laptop".*WITHOUT reading laptop/i);
    expect(h.prompts).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
    const op = h.sent[0] as SignedPolicyOp;
    expect(op.body.v).toBe(2);
    expect(verifyPolicyOp(op, { adminPublicKey: readAdminPin(a).adminPublicKey, targetUuid: uuid, acceptWrites: true }).ok).toBe(true);
    expect(op.body.items).toEqual([{ list: 'defaults', shell: 'sh', text: 'echo hello', action: 'put', expanded: 'echo hello' }]);
    expect(listOps(a, uuid).map((o) => o.body.id)).toEqual([op.body.id]);
    expect(cacheVersion()).toBe(1);
    expect(h.said.join('')).toContain('+ sh  "echo hello"');
    expect(h.said.join('')).toMatch(/signed WITHOUT reading laptop.*machine admin policy ops laptop/s);
  });

  it('carries the lifetime (--times, --until) as the limits of the entry', async () => {
    writesCapable();
    const h = harness(fakePeer(opStatusReply(), false));
    await allow(h, { lifetime: { times: '3' } });
    expect((h.sent[0] as SignedPolicyOp).body.items[0]).toMatchObject({ limits: { maxCalls: 3 } });
  });

  it('a direct acknowledgement records level and writes (learned from an admitted op)', async () => {
    writesCapable();
    await allow(harness(fakePeer(opStatusReply(), false)));
    expect(readOpsCapability(a).targets[uuid]).toMatchObject({ level: 1, source: 'admitted', writes: true });
  });

  it('nothing is signed when the person says no', async () => {
    writesCapable();
    const h = harness(fakePeer(opStatusReply(), false), direct, 'n');
    await expect(allow(h)).rejects.toThrow(/not confirmed.*Nothing was signed/);
    expect(h.prompts).toHaveLength(0);
    expect(listOps(a, uuid)).toEqual([]);
  });

  it('an offline target: signed, recorded, named as NOT in force with the command that sends it again', async () => {
    writesCapable();
    const h = harness(fakePeer(opStatusReply(), false), offline);
    const r = await allow(h);
    expect(r).toMatchObject({ kind: 'signed-op', delivery: 'offline', failed: false });
    expect(h.said.join("")).toMatch(/NOT in force on "laptop" yet/);
    expect(h.said.join("")).toMatch(/machine admin policy ops laptop --resend/);
  });

  it('says how it is ordered: the date of the op decides against another write of the same command', async () => {
    writesCapable();
    const h = harness(fakePeer(opStatusReply(), false));
    await allow(h);
    expect(h.said.join('')).toMatch(/dated now|the latest write on a command wins/i);
  });
});

describe('capability unknown or absent: the whole policy goes, with a line that says why', () => {
  it('a target that answers op-status WITH writes is recorded and gets the op', async () => {
    const peer = fakePeer(opStatusReply({ writes: true }));
    const h = harness(peer);
    expect(await allow(h)).toMatchObject({ kind: 'signed-op' });
    expect(peer.frames.map((f) => f.type)).toEqual(['op-status']);
    expect(readOpsCapability(a).targets[uuid]).toMatchObject({ level: 1, writes: true });
  });

  it('a target that holds restrictions but did not say writes: whole policy, a visible [info] line names the fix', async () => {
    const h = harness(fakePeer(opStatusReply({ writes: false })), direct, 'n');
    await expect(allow(h)).rejects.toThrow(/not confirmed/);
    expect(h.sent).toHaveLength(0);
    expect(h.said.join('')).toMatch(/\[info\].*did not say it takes allows without a read.*machine cli update.*whole policy/s);
  });

  it('an older build (no ops at all): whole policy as before (decision 62: the advice goes to the command log, not the screen)', async () => {
    const h = harness(fakePeer(olderBuildReply), direct, 'n');
    await expect(allow(h)).rejects.toThrow(/not confirmed/);
    expect(h.said.join('')).not.toMatch(/\[info\]/);
    expect(h.details.join('\n')).toMatch(/older build.*machine cli update.*whole policy/s);
    expect(readOpsCapability(a).targets).toEqual({});
  });

  it('an unreachable target is probed ONCE: the whole-policy path does not try again', async () => {
    const peer = fakePeer(opStatusReply(), false);
    const h = harness(peer, direct, 'n');
    await expect(allow(h)).rejects.toThrow(/not confirmed/);
    expect(peer.sessions).toBe(1);
    expect(h.said.join('')).toMatch(/laptop cannot be reached \(connect timed out\)/);
  });
});

describe('an allow with --stdin is never signed without reading the machine: the entry it replaces may hold a field list', () => {
  const open: InputDeclaration = { format: 'json', maxBytes: 100, chars: ['json'] };

  it('refuses to open a strict entry: nothing signed, nothing sent', async () => {
    pass = await provision(join(root, 'strict'), join(root, 'strict', 'a'), join(root, 'strict', 'b'), [{ shell: 'sh', command: 'tool put', input: { ...open, fields: [{ key: 'id', type: { kind: 'uuid' } }] } }]);
    a = join(root, 'strict', 'a');
    uuid = readMachine(join(root, 'strict', 'b')).uuid;
    writesCapable();
    const h = harness(fakePeer(opStatusReply(), false));
    await expect(allow(h, { command: 'tool put', input: open })).rejects.toThrow(/field list.*nothing was signed.*--remove/s);
    expect(h.sent).toEqual([]);
    expect(listOps(a, uuid)).toEqual([]);
    expect(h.said.join('')).toMatch(/\[info\].*--stdin.*field list.*whole policy/s);
  });
});

describe('what an op cannot carry goes as a whole policy, said', () => {
  it.each([
    ['--renew', () => ({ renew: true }), /--renew/],
    ['--out', () => ({ out: join(root, 'x.json') }), /--out/],
    ['a command alias', () => ({ command: '<@flow> show x' }), /alias/],
  ] as const)('%s', async (_name, over, info) => {
    writesCapable();
    const h = harness(fakePeer(opStatusReply(), false), direct, 'n');
    await expect(allow(h, over())).rejects.toThrow(/not confirmed/);
    expect(h.said.join('')).toMatch(/\[info\]/);
    expect(h.said.join('')).toMatch(info);
    expect(h.sent).toHaveLength(0);
  });
});
