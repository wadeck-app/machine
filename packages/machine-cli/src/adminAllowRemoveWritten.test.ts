import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDocument, buildPolicyOp, documentId, generateSigningKeyPair, policyBodyVersion, signPolicy, signPolicyOp, type Json, type PolicyBody, type SignedPolicy, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAllow } from './adminAllow.js';
import { readAdminPin, unlockAdminKey } from './admin.js';
import type { DistributionReport } from './distribute.js';
import { createDocumentApplier } from './documentApply.js';
import type { SessionRunner } from './editBase.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { makeOpStatusDeps } from './opStatusView.js';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';
import { makePolicyReadDeps } from './policyReadView.js';
import { acknowledgeSignedPolicies, provision } from './testing.js';

// MACH-381: a command allowed by a signed write (`admin allow` to a target that takes ops) is applied ON TOP of any later whole policy. Every form of
// `admin allow --remove` must end with the command refused on the target, or fail and name the command that works: never a silent success.
// Real CLI functions, real policy-read over a loopback channel, real document applier of the target. Only the delivery of the signed document is replaced.

const now = () => Math.floor(Date.now() / 1000);
let root: string;
let a: string;
let b: string;
let pass: string;
const closers: Array<() => void> = [];

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-rmwritten-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: 'sh', command: 'echo listed' }]);
});
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
  acknowledgeSignedPolicies(false);
  rmSync(root, { recursive: true, force: true });
});

/** Seals a signed policy or op as the admin document and hands it to the applier of `dir`, as the inbox does. */
async function apply(dir: string, kind: 'policy' | 'policy-op', payload: SignedPolicy | SignedPolicyOp): Promise<void> {
  const self = readMachine(dir);
  const key = (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8;
  const document = buildDocument({ kind, to: self.uuid, id: documentId(`test:${kind}:${JSON.stringify(payload.signature)}`), issuedAt: now(), expiresAt: now() + 3600, payload: payload as unknown as Json, recipientIdentityPublicKey: self.identity.publicKey }, key);
  const result = createDocumentApplier({ configDir: dir, self, now })(document);
  expect(result).toMatchObject({ status: 'installed' });
}

/** The target `b` answering policy-read and op-status on a real loopback channel. */
async function sessionToB(): Promise<SessionRunner> {
  const identity = generateSigningKeyPair();
  const secret = randomBytes(32);
  const self = readMachine(b);
  const deps: PeerServiceDeps = {
    self,
    directory: { lookup: (key) => (key === identity.publicKey ? { peerId: readMachine(a).uuid, name: 'a', pairSecret: secret } : undefined) },
    policy: () => undefined,
    usage: { count: () => 0, record: () => undefined },
    audit: { write: () => undefined },
    now,
    run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 }),
    onProblem: () => undefined,
    policyRead: makePolicyReadDeps(b, () => undefined),
    opStatus: makeOpStatusDeps(b),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  return async (use) => {
    const session = await connectToPeer({ identity, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: self.identity.publicKey, pairSecret: secret });
    try {
      return { ok: true, value: await use(session) };
    } finally {
      session.close();
    }
  };
}

const report = (toUuid: string): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid, toName: 'laptop', kind: 'policy-op', outcome: 'installed', ms: 1 }] });

async function admin(over: Record<string, unknown>) {
  const said: string[] = [];
  const asked: string[] = [];
  const result = await runAllow(a, {
    reference: 'laptop',
    mode: 'remove',
    prompt: async () => pass,
    ask: async (q: string) => (asked.push(q), 'y'),
    say: (t: string) => said.push(t),
    warn: (t: string) => said.push(t),
    now,
    withSession: await sessionToB(),
    distributeOp: async (op: SignedPolicyOp) => (await apply(b, 'policy-op', op), report(readMachine(b).uuid)),
    distribute: async (signed: SignedPolicy) => (await apply(b, 'policy', signed), { ...report(readMachine(b).uuid), direct: [{ toUuid: readMachine(b).uuid, toName: 'laptop', kind: 'policy' as const, outcome: 'installed' as const, ms: 1 }] }),
    ...over,
  } as Parameters<typeof runAllow>[1]);
  return { result, said: said.join(''), asked };
}

const allowedOn = (dir: string): string[] => (loadNetwork(dir, now()).policy?.defaults ?? []).map((e) => e.command ?? e.template ?? '').sort();

/** The allow by op: `echo hello` only exists as a write; `echo listed` (with a lifetime) is in the base AND a write. */
async function allowByOp(command: string, over: Record<string, unknown> = {}) {
  const r = await admin({ mode: 'allow', command, shell: 'sh', ...over });
  expect(r.result).toMatchObject({ kind: 'signed-op' });
  expect(allowedOn(b)).toContain(command);
}

describe('removing a command that was allowed by a signed write', () => {
  it('by text: one restriction op, the command is refused on the target', async () => {
    await allowByOp('echo hello');
    const r = await admin({ command: 'echo hello' });
    expect(r.result).toMatchObject({ kind: 'signed-op' });
    expect(allowedOn(b)).toEqual(['echo listed']);
  });

  it('--index on an entry the base also lists: the command is refused on the target', async () => {
    await allowByOp('echo listed', { lifetime: { times: '3' } });
    const r = await admin({ index: 1 });
    expect(allowedOn(b)).toEqual([]);
    expect(r.result).toMatchObject({ kind: 'signed-op' });
    expect(r.asked.join('')).toMatch(/Remove this on "laptop"/);
    expect(r.said).toContain('- remove sh  "echo listed"');
  });

  it('--index a,b: every named command is refused on the target', async () => {
    await allowByOp('echo listed', { lifetime: { times: '3' } });
    const r = await admin({ indexes: [1] });
    expect(allowedOn(b)).toEqual([]);
    expect(r.result).toMatchObject({ kind: 'signed-op' });
  });

  it('by a command alias: the expansion is refused on the target, even when only a write holds it', async () => {
    await installAlias();
    await allowByOp('echo hello');
    const r = await admin({ command: '<@e> hello' });
    expect(allowedOn(b)).toEqual(['echo listed']);
    expect(r.result).toMatchObject({ kind: 'signed-op' });
  });

  it('--out: refused before anything is signed, naming the removal by text; no file, nothing changed', async () => {
    await allowByOp('echo hello');
    const out = join(root, 'removal.json');
    await expect(admin({ command: 'echo hello', out })).rejects.toThrow(/--out.*nothing was signed.*machine admin allow laptop --remove -- /is);
    expect(() => readFileSync(out)).toThrow();
    expect(allowedOn(b)).toEqual(['echo hello', 'echo listed']);
  });

  it('more --index numbers than one restriction holds: refused, nothing signed, never a whole policy instead', async () => {
    rmSync(root, { recursive: true, force: true });
    pass = await provision(root, a, b, Array.from({ length: 33 }, (_, i) => ({ shell: 'sh', command: `echo n${i}` })));
    await expect(admin({ indexes: Array.from({ length: 33 }, (_, i) => i + 1) })).rejects.toThrow(/33 entries.*at most 32.*nothing was signed/is);
    expect(allowedOn(b)).toHaveLength(33);
  });

  it('on this machine itself: refused, naming the removal from another admin machine', async () => {
    const pin = readAdminPin(a);
    const self = readMachine(a);
    const key = (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8;
    const base: PolicyBody = { v: 1, target: self.uuid, version: 1, baseVersion: 0, adminKeyId: pin.adminKeyId, issuedAt: now(), notBefore: now() - 60, notAfter: now() + 3600, defaults: [{ shell: 'sh', command: 'echo own' }], peers: {} };
    await apply(a, 'policy', signPolicy(base, key));
    const body = buildPolicyOp({ target: self.uuid, adminKeyId: pin.adminKeyId, signer: self.uuid, now: now(), items: [{ list: 'defaults', shell: 'sh', text: 'echo mine', action: 'put', expanded: 'echo mine' }] });
    await apply(a, 'policy-op', signPolicyOp(body, key, { allowWrites: true }));
    expect(allowedOn(a)).toContain('echo mine');
    await expect(admin({ reference: self.name, command: 'echo mine' })).rejects.toThrow(/nothing was signed.*another admin machine.*--remove --shell sh -- /is);
    expect(allowedOn(a)).toContain('echo mine');
  });
});

/** A whole policy that defines the alias `e` = `echo` on the target. */
async function installAlias(): Promise<void> {
  const current = loadNetwork(b, now()).policy as PolicyBody;
  const aliases = [{ name: 'e', text: 'echo' }];
  const body: PolicyBody = { ...current, aliases, version: current.version + 1, baseVersion: current.version, issuedAt: now(), notBefore: now() - 60, notAfter: now() + 3600, v: policyBodyVersion([current.defaults], current.deny, aliases, {}) };
  await apply(b, 'policy', signPolicy(body, (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8));
}
