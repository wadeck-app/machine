import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyPolicyOp, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { policyRecordFile, runAllow } from './adminAllow.js';
import { runBlock } from './adminBlock.js';
import { readAdminPin } from './admin.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { listOps } from './opOutbox.js';
import { noteOpsLevel, readOpsCapability } from './opsCapabilityStore.js';
import { fakePeer, olderBuildReply, opStatusReply, type FakePeer } from './opsTesting.js';
import { acknowledgeSignedPolicies, provision } from './testing.js';

// Hybrid (policy-deltas-candidate.md section 1, user decision): a RESTRICTION (`admin allow --remove`, `admin block`) to a target known to hold ops is ONE signed op, with no
// read of the target and no whole policy. Anything else (unknown or old capability, an option an op cannot carry) goes as a whole policy, said, never silently.

const now = () => Math.floor(Date.now() / 1000);
let root: string;
let a: string;
let b: string;
let pass: string;
let uuid: string;

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-restrop-'));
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
const failing = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [{ toUuid: uuid, toName: 'laptop', kind: 'policy-op', id: undefined, message: 'the relay refused' }], aborted: false, machines: 1 });

interface Run {
  said: string[];
  warned: string[];
  asked: string[];
  prompts: string[];
  sent: SignedPolicyOp[];
  details: string[];
}
function harness(peer: FakePeer, report: () => DistributionReport = direct, answer = 'y'): Run & { common: any } {
  const run: Run = { said: [], warned: [], asked: [], prompts: [], sent: [], details: [] };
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
  return { ...run, details: run.details, said: run.said, warned: run.warned, asked: run.asked, prompts: run.prompts, sent: run.sent, common };
}
const capable = () => noteOpsLevel(a, { target: uuid, level: 1, source: 'policy-read', now: now() - 5 });
const block = (h: ReturnType<typeof harness>, over: Record<string, unknown> = {}) => runBlock(a, { reference: 'laptop', mode: 'block', command: 'systemctl reboot', shell: 'sh', ...h.common, ...over });
const remove = (h: ReturnType<typeof harness>, over: Record<string, unknown> = {}) => runAllow(a, { reference: 'laptop', mode: 'remove', command: 'echo listed', ...h.common, ...over });
const cacheVersion = (): number => JSON.parse(readFileSync(policyRecordFile(a, uuid), 'utf8')).body.version;

describe('a block to a target known to hold ops', () => {
  it('is one signed op: no connection, one question, one passphrase, nothing else changes', async () => {
    capable();
    const peer = fakePeer(opStatusReply(), false);
    const h = harness(peer);
    const r = await block(h);
    expect(r).toMatchObject({ kind: 'signed-op', name: 'laptop', delivery: 'direct', failed: false });
    // The target is never contacted by the command itself (the delivery is the injected one): no read, no probe.
    expect(peer.sessions).toBe(0);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toMatch(/Block this on "laptop".*restriction.*without reading/i);
    expect(h.prompts).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
    const op = h.sent[0] as SignedPolicyOp;
    expect(verifyPolicyOp(op, { adminPublicKey: readAdminPin(a).adminPublicKey, targetUuid: uuid }).ok).toBe(true);
    expect(op.body.items).toEqual([{ list: 'deny', shell: 'sh', text: 'systemctl reboot', action: 'put', expanded: 'systemctl reboot' }]);
    expect(op.body.signer).toBe(readMachine(a).uuid);
    expect(r.kind === 'signed-op' && r.opId).toBe(op.body.id);
    // The signed op is kept for `machine admin policy ops`; the cached policy of the target is untouched.
    expect(listOps(a, uuid).map((o) => o.body.id)).toEqual([op.body.id]);
    expect(cacheVersion()).toBe(1);
    expect(h.said.join('')).toContain('+ block sh  "systemctl reboot"');
    expect(h.said.join('')).toMatch(/signed WITHOUT reading laptop/);
    expect(h.said.join('')).toContain('machine admin policy ops laptop');
  });

  it('a direct acknowledgement records that the target admits ops (learned from an admitted op)', async () => {
    capable();
    await block(harness(fakePeer(opStatusReply(), false)));
    expect(readOpsCapability(a).targets[uuid]).toMatchObject({ level: 1, source: 'admitted' });
  });

  it('refused before the passphrase: nothing is signed when the person says no', async () => {
    capable();
    const h = harness(fakePeer(opStatusReply(), false), direct, 'n');
    await expect(block(h)).rejects.toThrow(/not confirmed.*Nothing was signed/);
    expect(h.prompts).toHaveLength(0);
    expect(h.sent).toHaveLength(0);
    expect(listOps(a, uuid)).toEqual([]);
  });

  it('a target that is offline and has no relay: signed, recorded, named as not in force with the command that sends it again', async () => {
    capable();
    const h = harness(fakePeer(opStatusReply(), false), offline);
    const r = await block(h);
    expect(r).toMatchObject({ kind: 'signed-op', delivery: 'offline', failed: false });
    const text = h.said.join('');
    expect(text).toMatch(/NOT in force on "laptop" yet/);
    expect(text).toContain('machine admin policy ops laptop --resend');
    expect(listOps(a, uuid)).toHaveLength(1);
  });

  it('a failed delivery is a failure, with the restriction kept for the retry', async () => {
    capable();
    const h = harness(fakePeer(opStatusReply(), false), failing);
    const r = await block(h);
    expect(r).toMatchObject({ kind: 'signed-op', failed: true });
    expect(h.warned.join('')).toContain('the relay refused');
    expect(listOps(a, uuid)).toHaveLength(1);
  });
});

describe('a removal to a target known to hold ops', () => {
  it('without --shell names every shell (nothing is read to know which one the entry was allowed under)', async () => {
    capable();
    const h = harness(fakePeer(opStatusReply(), false));
    const r = await remove(h);
    expect(r).toMatchObject({ kind: 'signed-op' });
    expect((h.sent[0] as SignedPolicyOp).body.items.map((i) => [i.list, i.shell, i.action, i.text])).toEqual([
      ['defaults', 'cmd', 'remove', 'echo listed'],
      ['defaults', 'ps', 'remove', 'echo listed'],
      ['defaults', 'bash', 'remove', 'echo listed'],
      ['defaults', 'sh', 'remove', 'echo listed'],
    ]);
    expect(h.said.join('')).toContain('- remove "echo listed" (every shell)');
    expect(h.said.join('')).toMatch(/nothing was read/i);
    expect(cacheVersion()).toBe(1);
  });

  it('with --shell it names that shell only', async () => {
    capable();
    const h = harness(fakePeer(opStatusReply(), false));
    await remove(h, { shell: 'sh' });
    expect((h.sent[0] as SignedPolicyOp).body.items).toHaveLength(1);
    expect(h.said.join('')).toContain('- remove sh  "echo listed"');
  });
});

describe('capability unknown: the target is asked, without a passphrase and without a read', () => {
  it('a target that answers op-status is recorded and gets the op', async () => {
    const peer = fakePeer(opStatusReply({ opsLevel: 1 }));
    const h = harness(peer);
    const r = await block(h);
    expect(r).toMatchObject({ kind: 'signed-op' });
    expect(peer.frames.map((f) => f.type)).toEqual(['op-status']);
    expect(readOpsCapability(a).targets[uuid]).toMatchObject({ level: 1 });
    // The question comes before the passphrase.
    expect(h.prompts).toHaveLength(1);
  });

  it('an older build: the whole policy goes as it always did, the update advice is for the command log only, nothing is said on the screen', async () => {
    const peer = fakePeer(olderBuildReply);
    const h = harness(peer, direct, 'n');
    await expect(block(h)).rejects.toThrow(/not confirmed/);
    expect(h.said.join('')).not.toMatch(/\[info\]/);
    expect(h.details.join('\n')).toMatch(/older build.*whole policy.*machine cli update/s);
    expect(h.sent).toHaveLength(0);
    expect(h.asked[0]).toMatch(/Sign on the last verified copy without reading laptop/);
    expect(readOpsCapability(a).targets).toEqual({});
  });

  it('an unreachable target is probed ONCE: the whole-policy path does not try to reach it a second time', async () => {
    const peer = fakePeer(opStatusReply(), false);
    const h = harness(peer, direct, 'n');
    await expect(block(h)).rejects.toThrow(/not confirmed/);
    expect(peer.sessions).toBe(1);
    expect(h.said.join('')).toMatch(/laptop cannot be reached \(connect timed out\)/);
    expect(h.sent).toHaveLength(0);
  });
});

describe('what an op cannot carry goes as a whole policy, said', () => {
  it.each([
    ['--reason on a block', () => ({ reason: 'never' }), 'block', /--reason/],
    ['--out', () => ({ out: join(root, 'x.json') }), 'block', /--out/],
    ['--index on a removal', () => ({ index: 1, command: undefined }), 'remove', /--index/],
    ['a command alias', () => ({ command: '<@flow> show x' }), 'remove', /alias/],
  ] as const)('%s', async (_name, over, which, info) => {
    capable();
    // The peer is offline: the whole-policy path stops at its explicit choice, which the test answers no.
    const h = harness(fakePeer(opStatusReply(), false), direct, 'n');
    await expect((which === 'block' ? block : remove)(h, over())).rejects.toThrow(/not confirmed/);
    expect(h.said.join('')).toMatch(/\[info\]/);
    expect(h.said.join('')).toMatch(info);
    expect(h.sent).toHaveLength(0);
  });

  it('removing a block (unblock) widens: always a whole policy, no question about capability', async () => {
    capable();
    const peer = fakePeer(opStatusReply(), false);
    const h = harness(peer, direct, 'n');
    await expect(runBlock(a, { reference: 'laptop', mode: 'remove', command: 'systemctl reboot', ...h.common })).rejects.toThrow(/not confirmed/);
    expect(h.sent).toHaveLength(0);
  });
});
