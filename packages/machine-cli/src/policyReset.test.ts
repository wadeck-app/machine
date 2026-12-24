import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyPolicySignature, type SignedPolicy } from '@wadeck-app/machine-core';
import { readAdminPin } from './admin.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { fakePeer, opStatusReply } from './opsTesting.js';
import { policyRecordFile } from './policyRecord.js';
import { resetLines, runPolicyResetFlow } from './policyReset.js';
import { acknowledgeSignedPolicies, cli, provision } from './testing.js';

// `machine admin policy reset <machine>` (policy-deltas-candidate.md 2.3): the admin-signed repair of a restriction store that cannot be read. The target issues a token bound to
// the damaged file (answered to an extended read); the reset policy carries it on the reset base. It DROPS what the store retained: said first, confirmed, signed once.

const now = Math.floor(Date.now() / 1000);
const TOKEN = 'AAAAAAAAAAAAAAAAAAAAAA';
let root: string;
let a: string;
let b: string;
let pass: string;
let uuid: string;

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-reset-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: 'sh', command: 'echo listed' }]);
  uuid = readMachine(b).uuid;
});
afterEach(() => {
  acknowledgeSignedPolicies(false);
  rmSync(root, { recursive: true, force: true });
});

const unusable = (state: string, extra: Record<string, unknown> = {}) => (frame: any) => ({
  type: 'policy-read',
  id: frame.request.body.id,
  now,
  mode: 'admin',
  version: 0,
  highestSeen: 4,
  ops: { state, opsLevel: 1, gen: 0, total: 0, cursor: 0, retained: [], floor: 4, message: `the file policy-store.0000000003.json cannot be parsed. Fix: reset`, ...extra },
});
const damaged = unusable('damaged', { reset: { token: TOKEN, fileDigest: 'a'.repeat(64), resetBase: 4 } });
const delivered = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid: uuid, toName: 'laptop', kind: 'policy', outcome: 'installed', ms: 3 }] });

interface Harness {
  prompts: string[];
  asked: string[];
  said: string[];
  sent: SignedPolicy[];
}
function flow(peer: ReturnType<typeof fakePeer>, answer = 'y') {
  const h: Harness = { prompts: [], asked: [], said: [], sent: [] };
  const run = () =>
    runPolicyResetFlow(a, {
      target: { uuid, name: 'laptop' },
      selfUuid: readMachine(a).uuid,
      withSession: peer.runner,
      now: () => now,
      prompt: async (l) => (h.prompts.push(l), pass),
      ask: async (l) => (h.asked.push(l), answer),
      say: (t) => h.said.push(t),
      distribute: async (signed) => (h.sent.push(signed), delivered()),
    });
  return { h, run };
}

describe('machine admin policy reset', () => {
  it('a damaged store: shows what it drops, asks, signs ONE policy that carries the token on the reset base, and delivers it', async () => {
    const { h, run } = flow(fakePeer(damaged));
    const r = await run();
    expect(r).toMatchObject({ kind: 'reset', version: 5, failed: false });
    expect(h.prompts).toHaveLength(1);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toMatch(/Reset the restriction store of "laptop".*sign policy version 5/);
    expect(h.sent).toHaveLength(1);
    const signed = h.sent[0] as SignedPolicy;
    expect(signed.body).toMatchObject({ v: 6, version: 5, baseVersion: 4, resets: TOKEN, target: uuid, defaults: [{ shell: 'sh', command: 'echo listed' }] });
    expect(signed.body.reads).toBeUndefined();
    expect(verifyPolicySignature(signed, readAdminPin(a).adminPublicKey, 'admin')).toBe(true);
    const text = h.said.join('');
    expect(text).toMatch(/DROPS every restriction retained on laptop/);
    expect(text).toMatch(/built on the last verified copy held here \(version 1/);
    expect(text).toMatch(/WIDENS/);
    // The acknowledged reset is the cache: the base of the next edit.
    expect(JSON.parse(readFileSync(policyRecordFile(a, uuid), 'utf8')).body.version).toBe(5);
  });

  it('declined: nothing is signed or sent', async () => {
    const { h, run } = flow(fakePeer(damaged), 'n');
    await expect(run()).rejects.toThrow(/not confirmed.*Nothing was signed/);
    expect(h.sent).toHaveLength(0);
  });

  it('no verified copy held here: the reset policy is EMPTY and says so before the question', async () => {
    const { rmSync: rm } = await import('node:fs');
    rm(policyRecordFile(a, uuid), { force: true });
    const { h, run } = flow(fakePeer(damaged));
    const r = await run();
    expect(r).toMatchObject({ kind: 'reset' });
    expect((h.sent[0] as SignedPolicy).body.defaults).toEqual([]);
    expect(h.said.join('')).toMatch(/no verified copy.*EMPTY policy/s);
  });

  it('a store that is fine needs no reset: nothing is signed', async () => {
    const { h, run } = flow(fakePeer((frame: any) => ({ type: 'policy-read', id: frame.request.body.id, now, mode: 'admin', version: 0, highestSeen: 0, ops: { state: 'old-layout', opsLevel: 1, gen: 0, total: 0, cursor: 0, retained: [] } })));
    expect(await run()).toMatchObject({ kind: 'not-needed' });
    expect(h.sent).toHaveLength(0);
    expect(h.asked).toHaveLength(0);
  });

  it.each(['missing', 'rolled-back', 'io'])('%s: no token exists, the cause of the machine is shown and the reset is NOT built (stated gap)', async (state) => {
    const { h, run } = flow(fakePeer(unusable(state)));
    const r = await run();
    expect(r).toMatchObject({ kind: 'not-supported', state, floor: 4 });
    expect(resetLines('laptop', r).join('\n')).toMatch(new RegExp(`${state}.*cannot be parsed`, 's'));
    expect(h.sent).toHaveLength(0);
  });

  it('an unreachable machine is refused BEFORE the passphrase with the next step', async () => {
    const { h, run } = flow(fakePeer(damaged, false));
    const r = await run();
    expect(r).toMatchObject({ kind: 'failed', reason: 'unreachable' });
    expect(h.prompts).toHaveLength(0);
  });

  it('an older build cannot hold restrictions: nothing to reset, with the update advice', async () => {
    const { run } = flow(fakePeer((frame: any) => (frame.request.body.v === 2 ? { type: 'refused', reason: 'malformed', message: 'x' } : opStatusReply()(frame))));
    const r = await run();
    expect(r).toMatchObject({ kind: 'failed', reason: 'peer-ops-unsupported' });
    expect(r.kind === 'failed' && r.fix).toMatch(/machine cli update/);
  });

  it('a machine in mode local is refused with its own fix', async () => {
    const { run } = flow(fakePeer((frame: any) => ({ type: 'policy-read', id: frame.request.body.id, now, mode: 'local', version: 0, highestSeen: 0 })));
    expect(await run()).toMatchObject({ kind: 'failed', reason: 'mode-local' });
  });
});

describe('machine admin policy reset through the CLI', () => {
  it('needs a machine; refuses a stray argument; an unreachable machine fails with the next step', async () => {
    const none = await cli(a, ['admin', 'policy', 'reset'], async () => pass);
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/needs a machine/);
    const extra = await cli(a, ['admin', 'policy', 'reset', 'laptop', 'more'], async () => pass);
    expect(extra.code).toBe(2);
    const down = await cli(a, ['admin', 'policy', 'reset', 'laptop'], async () => pass, { ask: async () => 'y' });
    expect(down.code).toBe(1);
    expect(down.err).toMatch(/laptop cannot be reached/);
  });
});
