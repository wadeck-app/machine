import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPolicyOp, newCandidacyRandom, signPolicyOp, type SignedDocument, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { unlockAdminKey } from './admin.js';
import type { DirectDelivery } from './directDelivery.js';
import { adminMachineUuid, adminRelayAccess, distributePolicyOp, type Sender } from './distribute.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { exportMachineInfo } from './network.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

// A signed restriction op travels like a policy (direct first, then the relay inbox) as a document of kind `policy-op`, with an id derived from the op id so that a
// retry is the same document. It never carries the list of notice recipients (that rides policies).

let root: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const pass = async () => admin.passphrase;
const dirOf = (name: string) => join(root, name);
const nowSeconds = () => Math.floor(Date.now() / 1000);
const opPuts = () => relay.requests.filter((q) => q.method === 'PUT' && /\/inbox\//.test(q.path) && (q.body as { body?: { kind?: string } } | undefined)?.body?.kind === 'policy-op');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-distop-'));
  adminDir = dirOf('desktop');
  for (const name of ['desktop', 'laptop']) {
    mkdirSync(dirOf(name));
    await ok(dirOf(name), ['init', '--name', name]);
  }
  relay = await startFakeRelay();
  admin = makeAdmin(adminDir);
  await ok(adminDir, ['admin', 'login', '87654321', '--full-access', '--relay', relay.url]);
  const info = exportMachineInfo(dirOf('laptop'));
  relay.addCandidacy('cand-laptop', { name: info.name, hostname: 'h', identityPublicKey: info.identityPublicKey, random: newCandidacyRandom(), uuid: info.uuid });
  const approved = await cli(adminDir, ['admin', 'approve', 'cand-laptop', '--relay', relay.url], pass, { ask: async () => 'y' });
  if (approved.code !== 0) {
    throw new Error(approved.err);
  }
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

async function senderWith(direct: DirectDelivery | undefined, now = nowSeconds): Promise<{ sender: Sender; sent: SignedDocument[] }> {
  const key = await unlockAdminKey(adminDir, pass);
  const access = adminRelayAccess(adminDir);
  const sent: SignedDocument[] = [];
  const wrapped: DirectDelivery | undefined = direct === undefined ? undefined : async (to, document) => (sent.push(document), await direct(to, document));
  return { sender: { client: access.client, adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminUuid: adminMachineUuid(adminDir), now, configDir: adminDir, ...(wrapped ? { direct: wrapped } : {}) }, sent };
}

async function signedOp(windowSeconds?: number): Promise<SignedPolicyOp> {
  const key = await unlockAdminKey(adminDir, pass);
  const body = buildPolicyOp({ target: readMachine(dirOf('laptop')).uuid, adminKeyId: admin.adminKeyId, signer: readMachine(adminDir).uuid, now: nowSeconds(), items: [{ list: 'deny', shell: 'sh', text: 'reboot', action: 'put', expanded: 'reboot' }], ...(windowSeconds === undefined ? {} : { windowSeconds }) });
  return signPolicyOp(body, key.privateKeyPkcs8);
}

const delivered: DirectDelivery = async () => ({ ok: true, outcome: 'installed', ms: 5 });

describe('distributePolicyOp', () => {
  it('delivers the op directly as a policy-op document, with nothing else, and not through the inbox', async () => {
    const { sender, sent } = await senderWith(delivered);
    const op = await signedOp();
    const report = await distributePolicyOp(op, sender);
    expect(sent.map((d) => d.body.kind)).toEqual(['policy-op']);
    expect(sent[0]?.body.to).toBe(op.body.target);
    // The payload is sealed to the addressee: the relay never sees the restriction.
    expect(JSON.stringify(sent[0]?.body.payload)).not.toContain('reboot');
    expect(report.direct?.[0]).toMatchObject({ toName: 'laptop', kind: 'policy-op' });
    expect(report.failures).toEqual([]);
    expect(opPuts()).toHaveLength(0);
  });

  it('with no direct channel the document goes to the relay inbox, and sending again is the same document (the relay says it is already there)', async () => {
    const { sender } = await senderWith(undefined);
    const op = await signedOp();
    const first = await distributePolicyOp(op, sender);
    expect(first).toMatchObject({ delivered: 1, alreadyThere: 0, failures: [] });
    const again = await distributePolicyOp(op, sender);
    expect(again).toMatchObject({ delivered: 0, alreadyThere: 1, failures: [] });
    expect(opPuts()).toHaveLength(2);
    expect((opPuts()[0]?.body as { body: { id: string } }).body.id).toBe((opPuts()[1]?.body as { body: { id: string } }).body.id);
  });

  it('an op past its window is a failure that says to sign it again, nothing is sent', async () => {
    const { sender } = await senderWith(delivered, () => nowSeconds() + 10 * 86_400);
    const report = await distributePolicyOp(await signedOp(), sender);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]?.message).toMatch(/restriction.*(passed|expired).*sign it again/);
    expect(opPuts()).toHaveLength(0);
  });
});
