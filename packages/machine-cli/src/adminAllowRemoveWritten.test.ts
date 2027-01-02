import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDocument, buildPolicyOp, documentId, generateSigningKeyPair, newPolicyRead, policyBodyVersion, signPolicy, signPolicyOp, signPolicyRead, type Json, type PolicyBody, type SignedPolicy, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAllow } from './adminAllow.js';
import { runCmdAlias } from './adminCmdAlias.js';
import { checkDroppedEntries } from './signPolicyRemoval.js';
import { policyReadCommand } from './policyReadViaDaemon.js';
import { recordInstalled } from './policyRecord.js';
import { allowContext } from './policyWeb.js';
import { readAdminPin, unlockAdminKey } from './admin.js';
import type { DistributionReport } from './distribute.js';
import { createDocumentApplier } from './documentApply.js';
import type { SessionRunner } from './editBase.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { makeOpStatusDeps } from './opStatusView.js';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';
import { makePolicyReadDeps } from './policyReadView.js';
import { acknowledgeSignedPolicies, cli, provision } from './testing.js';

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

/** The target `b` answering policy-read and op-status on a real loopback channel. `older`: a build that does not report which entries a write keeps. */
async function sessionToB(older = false): Promise<SessionRunner> {
  const { keptByWrites, ...olderRead } = makePolicyReadDeps(b, () => undefined);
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
    policyRead: older || keptByWrites === undefined ? olderRead : { ...olderRead, keptByWrites },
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

// MACH-382: the other paths that sign a whole policy.
/** What the page is answered when it reads laptop's policy, signed by the admin key. */
async function pageRead(older = false) {
  const key = (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8;
  const run = await sessionToB(older);
  const opened = async () => {
    let done: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (done = resolve));
    const session = await new Promise<PeerSession>((resolve) => void run(async (s) => (resolve(s), await held)));
    return { ok: true as const, session: Object.assign(session, { close: done }) };
  };
  const request = signPolicyRead(newPolicyRead({ source: readMachine(a).uuid, target: readMachine(b).uuid, now: now() }), key);
  return policyReadCommand(a, { peer: 'laptop', request }, now(), { open: opened as never });
}

const heldListed = [{ shell: 'sh', text: 'echo listed', removeWith: 'machine admin allow laptop --remove --shell sh -- "echo listed"' }];

describe('what the Allowed page is told about written commands', () => {
  it('another machine: the context says nothing, the read says exactly the entries its writes keep', async () => {
    expect(await pageRead()).toMatchObject({ ok: true, read: true, heldByWrites: [] });
    await allowByOp('echo hello');
    // `echo hello` is not in the signed policy: nothing of the list is held.
    expect(await pageRead()).toMatchObject({ ok: true, heldByWrites: [] });
    await allowByOp('echo listed', { lifetime: { times: '3' } });
    expect(allowContext(a, { machine: 'laptop' }, now())).not.toHaveProperty('heldByWrites');
    expect(await pageRead()).toMatchObject({ ok: true, heldByWrites: heldListed });
  });

  it('after the removal by text the entry is no longer held, and a policy without it leaves the command refused', async () => {
    await allowByOp('echo listed', { lifetime: { times: '3' } });
    await admin({ command: 'echo listed' });
    expect(allowedOn(b)).toEqual([]);
    expect(await pageRead()).toMatchObject({ ok: true, heldByWrites: [] });
    const current = loadNetwork(b, now()).policy as PolicyBody;
    const next: PolicyBody = { ...current, defaults: [], version: 2, baseVersion: 1, issuedAt: now(), notBefore: now() - 60, notAfter: now() + 3600 };
    await apply(b, 'policy', signPolicy(next, (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8));
    expect(allowedOn(b)).toEqual([]);
  });

  it('a target that does not report it (older build): nothing is claimed', async () => {
    await allowByOp('echo listed', { lifetime: { times: '3' } });
    const answer = await pageRead(true);
    expect(answer).toMatchObject({ ok: true, read: true });
    expect(answer).not.toHaveProperty('heldByWrites');
  });

  it('this machine itself: only the entries a write keeps', async () => {
    await writeOnSelf();
    const name = readMachine(a).name;
    // `echo own` is in the policy only: a whole policy removes it.
    expect(allowContext(a, { machine: name }, now())).toMatchObject({ ok: true, heldByWrites: [] });
    const pin = readAdminPin(a);
    const key = (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8;
    const item = { list: 'defaults' as const, shell: 'sh' as const, text: 'echo own', action: 'put' as const, expanded: 'echo own' };
    await apply(a, 'policy-op', signPolicyOp(buildPolicyOp({ target: readMachine(a).uuid, adminKeyId: pin.adminKeyId, signer: readMachine(a).uuid, now: now(), items: [item] }), key, { allowWrites: true }));
    expect(allowContext(a, { machine: name }, now())).toMatchObject({ ok: true, heldByWrites: [{ shell: 'sh', text: 'echo own', removeWith: expect.stringContaining('--remove --shell sh -- "echo own"') }] });
  });
});

/** The check `admin sign-policy` runs between the passphrase and the signature, for a draft of laptop with `defaults`; returns the warnings. */
async function checkDraft(defaults: PolicyBody['defaults'], older = false): Promise<string> {
  const current = loadNetwork(b, now()).policy as PolicyBody;
  const warned: string[] = [];
  const run = await sessionToB(older);
  await checkDroppedEntries(a, { ...current, defaults }, { privateKeyPkcs8: (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8, withSession: () => run, warn: (t) => warned.push(t), now });
  return warned.join('');
}

const byText = /machine admin allow laptop --remove --shell sh -- "echo listed"/;

describe('admin sign-policy with a draft that drops a command', () => {
  /** The draft of the target: the next version of its policy with `defaults`. */
  function draft(dir: string, defaults: PolicyBody['defaults']): string {
    const current = loadNetwork(dir, now()).policy as PolicyBody;
    const file = join(root, 'next.json');
    writeFileSync(file, JSON.stringify({ v: 1, target: current.target, version: current.version + 1, baseVersion: current.version, defaults, peers: {} }));
    return file;
  }

  it('an entry the target got without a read: refused with the removal by text; kept in the draft: accepted', async () => {
    await allowByOp('echo listed', { lifetime: { times: '3' } });
    await expect(checkDraft([])).rejects.toThrow(/does not remove.*echo listed.*nothing was signed.*machine admin allow laptop --remove --shell sh -- "echo listed"/is);
    expect(await checkDraft([{ shell: 'sh', command: 'echo listed' }])).toBe('');
  });

  it('an entry no write keeps, also after its removal by text, is dropped without a word', async () => {
    expect(await checkDraft([])).toBe('');
    await allowByOp('echo listed', { lifetime: { times: '3' } });
    await admin({ command: 'echo listed' });
    expect(await checkDraft([])).toBe('');
  });

  it('a target that does not report it: signed, with the removal by text as a warning', async () => {
    await allowByOp('echo listed', { lifetime: { times: '3' } });
    const warned = await checkDraft([], true);
    expect(warned).toMatch(/\[warn\].*not known.*does not say/s);
    expect(warned).toMatch(byText);
  });

  it('through the CLI, a target that cannot be read: signed, with the warning', async () => {
    const r = await cli(a, ['admin', 'sign-policy', draft(b, []), '--no-distribute'], async () => pass);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/\[warn\].*not known.*could not be read/s);
    expect(r.err).toMatch(byText);
  });

  it('for this machine itself: refused when a write keeps the command', async () => {
    await writeOnSelf();
    const r = await cli(a, ['admin', 'sign-policy', draft(a, [{ shell: 'sh', command: 'echo own' }])], async () => pass);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/nothing was signed.*another admin machine.*--remove --shell sh -- "echo mine"/is);
  });
});

describe('admin cmd-alias rm after the entries were removed by restriction', () => {
  it('the entry is still in the policy: the refusal names sign-policy, which drops it', async () => {
    const current = loadNetwork(b, now()).policy as PolicyBody;
    const aliases = [{ name: 'e', text: 'echo' }];
    const defaults: PolicyBody['defaults'] = [{ shell: 'sh', command: '<@e> aliased' }];
    const body: PolicyBody = { ...current, aliases, defaults, version: current.version + 1, baseVersion: current.version, issuedAt: now(), notBefore: now() - 60, notAfter: now() + 3600, v: policyBodyVersion([defaults], current.deny, aliases, {}) };
    const signed = signPolicy(body, (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8);
    await apply(b, 'policy', signed);
    recordInstalled(a, signed);
    await allowByOp('echo hello');
    await admin({ command: '<@e> aliased' });
    expect(allowedOn(b)).toEqual(['echo hello']);
    await expect(
      runCmdAlias(a, { reference: 'laptop', mode: 'remove', name: 'e', prompt: async () => pass, ask: async () => 'y', say: () => undefined, now, withSession: await sessionToB() }),
    ).rejects.toThrow(/is used by 1 entry.*machine admin sign-policy/is);
  });
});

/** `a` (the admin machine) gets its own policy, then `echo mine` by a write, as another admin machine would send it. */
async function writeOnSelf(): Promise<void> {
  const pin = readAdminPin(a);
  const self = readMachine(a);
  const key = (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8;
  const base: PolicyBody = { v: 1, target: self.uuid, version: 1, baseVersion: 0, adminKeyId: pin.adminKeyId, issuedAt: now(), notBefore: now() - 60, notAfter: now() + 3600, defaults: [{ shell: 'sh', command: 'echo own' }], peers: {} };
  await apply(a, 'policy', signPolicy(base, key));
  const body = buildPolicyOp({ target: self.uuid, adminKeyId: pin.adminKeyId, signer: self.uuid, now: now(), items: [{ list: 'defaults', shell: 'sh', text: 'echo mine', action: 'put', expanded: 'echo mine' }] });
  await apply(a, 'policy-op', signPolicyOp(body, key, { allowWrites: true }));
}

/** A whole policy that defines the alias `e` = `echo` on the target. */
async function installAlias(): Promise<void> {
  const current = loadNetwork(b, now()).policy as PolicyBody;
  const aliases = [{ name: 'e', text: 'echo' }];
  const body: PolicyBody = { ...current, aliases, version: current.version + 1, baseVersion: current.version, issuedAt: now(), notBefore: now() - 60, notAfter: now() + 3600, v: policyBodyVersion([current.defaults], current.deny, aliases, {}) };
  await apply(b, 'policy', signPolicy(body, (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8));
}
