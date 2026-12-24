import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPolicyOp, documentId, signPolicyOp, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { originFile, recordOriginCopy } from './carryOrigin.js';
import { unlockAdminKey, readAdminPin } from './admin.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { recordOp } from './opOutbox.js';
import { readOpsCapability } from './opsCapabilityStore.js';
import { fakePeer, olderBuildReply, opStatusReply } from './opsTesting.js';
import { opsListLines, runPolicyOpsQuery } from './policyOps.js';
import { cli, provision } from './testing.js';

// `machine admin policy ops <machine>`: what became of the restrictions signed HERE for a machine (op-status: unsigned, no passphrase, display only), with the typed
// reason and the fix, and `--resend` for the ones the machine does not know (idempotent: the id is the op id).

const now = Math.floor(Date.now() / 1000);
let root: string;
let a: string;
let b: string;
let pass: string;
let uuid: string;
let key: Uint8Array;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policyops-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: 'sh', command: 'echo listed' }]);
  uuid = readMachine(b).uuid;
  key = (await unlockAdminKey(a, async () => pass)).privateKeyPkcs8;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sign = (items: SignedPolicyOp['body']['items'], at = now): SignedPolicyOp => {
  const op = signPolicyOp(buildPolicyOp({ target: uuid, adminKeyId: readAdminPin(a).adminKeyId, signer: readMachine(a).uuid, now: at, items }), key);
  recordOp(a, op);
  return op;
};
const block = (text: string, at = now) => sign([{ list: 'deny', shell: 'sh', text, action: 'put', expanded: text }], at);
const everyShell = (text: string) => sign(['cmd', 'ps', 'bash', 'sh'].map((shell) => ({ list: 'defaults', shell: shell as 'sh', text, action: 'remove' as const, expanded: text })));
const query = (peer: ReturnType<typeof fakePeer>, over: Record<string, unknown> = {}) =>
  runPolicyOpsQuery(a, { target: { uuid, name: 'laptop' }, withSession: peer.runner, now: () => now, resend: false, prompt: async () => pass, say: () => undefined, ...over });
const report = (over: Partial<DistributionReport> = {}): DistributionReport => ({ delivered: 1, alreadyThere: 0, failures: [], aborted: false, machines: 1, ...over });

describe('machine admin policy ops: the list', () => {
  it('nothing signed here: says so, asks nothing, connects to nothing', async () => {
    const peer = fakePeer(opStatusReply());
    const r = await query(peer);
    expect(r.rows).toEqual([]);
    expect(peer.sessions).toBe(0);
    expect(opsListLines('laptop', r, now).join('\n')).toMatch(/No restriction was signed here for laptop/);
  });

  it('asks op-status with the ids, shows the state with its words, and records the level the machine answered', async () => {
    const x = block('reboot');
    const y = everyShell('uptime');
    const z = block('halt');
    const peer = fakePeer(opStatusReply({ store: 'ok', retainedCount: 2, states: { [x.body.id]: 'admitted', [y.body.id]: 'deferred:store-full', [z.body.id]: 'lifted' } }));
    const r = await query(peer);
    expect(peer.frames).toHaveLength(1);
    expect(peer.frames[0].ids.sort()).toEqual([x.body.id, y.body.id, z.body.id].sort());
    expect(r.rows.map((row) => [row.op.body.id, row.text.label]).sort()).toEqual([[x.body.id, 'applied'], [y.body.id, 'held'], [z.body.id, 'lifted']].sort());
    expect(readOpsCapability(a).targets[uuid]).toMatchObject({ level: 1, source: 'op-status' });
    const text = opsListLines('laptop', r, now).join('\n');
    expect(text).toContain('reported by laptop, not verified');
    expect(text).toContain('block sh  "reboot"');
    expect(text).toContain('remove "uptime" (every shell)');
    expect(text).toMatch(/held.*\n\s+.*store-full/);
    expect(text).toMatch(/Fix: .*reads/);
    expect(text).toContain('laptop holds 2 restriction(s)');
  });

  it('a state of an op past its window is expired, with the way to sign it again', async () => {
    const old = block('reboot', now - 5 * 86_400);
    const r = await query(fakePeer(opStatusReply()));
    expect(r.rows[0]?.op.body.id).toBe(old.body.id);
    expect(r.rows[0]?.text).toMatchObject({ label: 'expired' });
    expect(opsListLines('laptop', r, now).join('\n')).toMatch(/Fix: sign it again/);
  });

  it('an unreachable machine: the signed ops are still listed, the state is said unknown, and the error names the next step', async () => {
    block('reboot');
    const r = await query(fakePeer(opStatusReply(), false));
    expect(r.status).toMatchObject({ asked: false });
    const text = opsListLines('laptop', r, now).join('\n');
    expect(text).toMatch(/laptop cannot be reached \(connect timed out\)/);
    expect(text).toContain('block sh  "reboot"');
    expect(text).toMatch(/state not known/);
  });

  it('an older build: said with the update advice, nothing recorded', async () => {
    block('reboot');
    const r = await query(fakePeer(olderBuildReply));
    expect(r.status).toMatchObject({ asked: false });
    expect(opsListLines('laptop', r, now).join('\n')).toMatch(/machine cli update/);
    expect(readOpsCapability(a).targets).toEqual({});
  });

  it('a store that is not usable says what to do', async () => {
    block('reboot');
    const r = await query(fakePeer(opStatusReply({ store: 'damaged' })));
    expect(opsListLines('laptop', r, now).join('\n')).toMatch(/\[warn\].*damaged.*machine admin policy reset laptop/);
  });

  it('more than 64 ops are asked in batches', async () => {
    for (let i = 0; i < 65; i++) block(`cmd${i}`, now - i);
    const peer = fakePeer(opStatusReply());
    const r = await query(peer);
    expect(peer.frames.map((f) => f.ids.length).sort((x, y) => x - y)).toEqual([1, 64]);
    expect(r.rows).toHaveLength(65);
  });

  it('a skew of the clock of the machine is warned', async () => {
    block('reboot');
    const r = await query(fakePeer(opStatusReply({ now: now + 3600 })));
    expect(opsListLines('laptop', r, now).join('\n')).toMatch(/\[warn\].*laptop/);
  });
});

describe('machine admin policy ops --resend', () => {
  it('sends again only what the machine does not hold (unknown, held), not what is applied, lifted or refused, nor an expired one; one passphrase', async () => {
    const known = block('a');
    const waiting = block('b');
    const held = block('c');
    const refused = block('d');
    const expired = block('e', now - 5 * 86_400);
    const peer = fakePeer(opStatusReply({ states: { [known.body.id]: 'admitted', [held.body.id]: 'deferred:store-busy', [refused.body.id]: 'refused:wrong-mode' } }));
    const sent: string[] = [];
    const prompts: string[] = [];
    const r = await query(peer, {
      resend: true,
      prompt: async (l: string) => (prompts.push(l), pass),
      distributeOp: async (op: SignedPolicyOp) => (sent.push(op.body.id), report({ delivered: 1 })),
    });
    expect(sent.sort()).toEqual([waiting.body.id, held.body.id].sort());
    expect(sent).not.toContain(expired.body.id);
    expect(prompts).toHaveLength(1);
    expect(r.resent).toMatchObject({ count: 2, failed: false });
    expect(opsListLines('laptop', r, now).join('\n')).toMatch(/sent again: 2/);
  });

  it('with nothing to send again it asks no passphrase', async () => {
    const known = block('a');
    const prompts: string[] = [];
    const r = await query(fakePeer(opStatusReply({ states: { [known.body.id]: 'admitted' } })), { resend: true, prompt: async (l: string) => (prompts.push(l), pass), distributeOp: async () => report() });
    expect(prompts).toHaveLength(0);
    expect(r.resent).toBeUndefined();
    expect(opsListLines('laptop', r, now).join('\n')).toMatch(/nothing to send again/);
  });

  it('an unreachable machine still gets the ops through the relay inbox: every op that is not expired is sent (idempotent), and a failure is reported', async () => {
    const x = block('a');
    const r = await query(fakePeer(opStatusReply(), false), { resend: true, distributeOp: async () => report({ delivered: 0, failures: [{ toUuid: uuid, toName: 'laptop', kind: 'policy-op', id: undefined, message: 'the relay refused' }] }) });
    expect(r.resent).toMatchObject({ count: 1, failed: true });
    expect(r.resent?.err).toContain('the relay refused');
    expect(x.body.id).toBeTruthy();
  });
});

describe('machine admin policy ops through the CLI', () => {
  it('a machine that cannot be reached: the signed restrictions are listed, exit 1, the next step is named', async () => {
    block('reboot');
    const r = await cli(a, ['admin', 'policy', 'ops', 'laptop'], async () => pass);
    expect(r.code).toBe(1);
    expect(r.out + r.err).toContain('block sh  "reboot"');
    expect(r.err).toMatch(/laptop cannot be reached/);
  });

  it('needs a machine, and refuses a stray argument', async () => {
    const none = await cli(a, ['admin', 'policy', 'ops'], async () => pass);
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/needs a machine/);
    const extra = await cli(a, ['admin', 'policy', 'ops', 'laptop', 'more'], async () => pass);
    expect(extra.code).toBe(2);
  });

  it('--json carries the rows', async () => {
    const x = block('reboot');
    const r = await cli(a, ['admin', 'policy', 'ops', 'laptop', '--json'], async () => pass);
    const doc = JSON.parse(r.out) as { machine: string; ops: Array<{ id: string; state: string }> };
    expect(doc.machine).toBe('laptop');
    expect(doc.ops[0]).toMatchObject({ id: x.body.id, state: 'not-asked' });
  });
});

describe('help of the restriction commands', () => {
  it('each two-word subcommand has its own help text', async () => {
    const ops = await cli(a, ['admin', 'policy', 'ops', '--help'], async () => pass);
    expect(ops.out).toMatch(/machine admin policy ops <machine> \[--resend\]/);
    expect(ops.out).toMatch(/reported by|REPORTS/);
    const reset = await cli(a, ['admin', 'policy', 'reset', '--help'], async () => pass);
    expect(reset.out).toMatch(/machine admin policy reset <machine>/);
    expect(reset.out).toMatch(/DROPS/);
    const refresh = await cli(a, ['admin', 'policy', '--help'], async () => pass);
    expect(refresh.out).toMatch(/policy refresh <machine>/);
  });
});

describe('machine admin policy ops: carriers (carriers.md WP-12)', () => {
  const heldBy = (op: SignedPolicyOp, names: string[], at = now): void => {
    const document = { body: { v: 2, kind: 'policy-op', to: uuid, id: documentId(`v2:policy-op:${uuid}:${op.body.id}`), issuedAt: at, expiresAt: at + 86_400 }, signature: 'x' } as never;
    recordOriginCopy(a, { document, toName: 'laptop', holders: names.map((name, i) => ({ uuid: `${i}`, name, at })) }, at);
  };

  it('a restriction other machines say they hold: the line names them as a claim and says it is not applied until the machine answers', async () => {
    const x = block('reboot');
    heldBy(x, ['thinkcentre', 'yoga6']);
    const r = await query(fakePeer(opStatusReply({ states: {} })));
    expect(r.rows[0]?.heldBy).toEqual(['thinkcentre', 'yoga6']);
    const text = opsListLines('laptop', r, now).join('\n');
    expect(text).toContain('held by thinkcentre, yoga6 (reported by them): laptop applies it when it is back; "applied" needs laptop to say so');
  });

  it('an applied restriction has no held line', async () => {
    const x = block('reboot');
    heldBy(x, ['thinkcentre']);
    const r = await query(fakePeer(opStatusReply({ states: { [x.body.id]: 'admitted' } })));
    expect(opsListLines('laptop', r, now).join('\n')).not.toContain('held by thinkcentre');
  });

  it('a damaged origin file is a [warn] with the file, the list still works', async () => {
    block('reboot');
    writeFileSync(originFile(a), '{ nope');
    const r = await query(fakePeer(opStatusReply()));
    expect(r.rows).toHaveLength(1);
    expect(opsListLines('laptop', r, now).join('\n')).toMatch(/\[warn\].*carry-origin\.json.*not valid JSON/);
  });
});
