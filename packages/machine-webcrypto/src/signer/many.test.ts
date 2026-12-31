import { signNoticeRecipients as coreSignNoticeRecipients, verifyInboxDocument as coreVerifyDocument } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { NOW, U1, U2, noticeRecipientsBody, policyBody, revocationBody } from '#test-support/signerBodies.js';
import { keyId } from '@wadeck-app/machine-core';
import { newPair, webKeyFrom } from '#test-support/kit.js';
import { DOCUMENT_DOMAIN_V2, POLICY_DOMAIN } from '../documents.js';
import { NOTICE_RECIPIENTS_DOMAIN } from '../noticeRecipients.js';
import { canonicalize, type Json } from '../canonical.js';
import { verifyBody } from '../signed.js';
import { executeMany, prepareMany, type PreparedMany } from './many.js';
import { parsePageMessage, type SignManyPageMessage } from './messages.js';

async function world() {
  const admin = newPair();
  const adminKeyId = keyId(admin.publicKey);
  const target = newPair();
  return { admin, adminKeyId, privateKey: await webKeyFrom(admin), target };
}
type World = Awaited<ReturnType<typeof world>>;

const withoutDeny = ({ deny: _deny, ...rest }: Record<string, unknown>): Record<string, unknown> => rest;
const policyFor = (w: World, commands: string[], target = U1): Record<string, unknown> => ({
  ...withoutDeny(policyBody()),
  v: 1,
  target,
  adminKeyId: w.adminKeyId,
  defaults: commands.map(command => ({ shell: 'bash', command })),
  peers: {},
});

function message(w: World, items: unknown[], extra: Record<string, unknown> = {}): SignManyPageMessage {
  const p = parsePageMessage({ v: 2, type: 'sign-many', adminKeyId: w.adminKeyId, items, ...extra });
  if (!p.ok || p.message.type !== 'sign-many') {
    throw new Error(`fixture refused: ${JSON.stringify(p)}`);
  }
  return p.message;
}
const options = (w: World, over: Record<string, unknown> = {}) => ({ now: NOW, adminKeyId: w.adminKeyId, adminPublicKey: w.admin.publicKey, ...over });
async function prepare(w: World, m: SignManyPageMessage, over: Record<string, unknown> = {}): Promise<PreparedMany> {
  const r = await prepareMany(m, options(w, over));
  if (!r.ok) {
    throw new Error(`prepareMany refused: ${r.message}`);
  }
  return r.prepared;
}
const seal = (of: number, to = U1, key = 'A'.repeat(43)) => ({ kind: 'seal', docKind: 'policy', of, to, recipientIdentityPublicKey: key });
const signItem = (domain: string, body: unknown) => ({ kind: 'sign', domain, body });

describe('prepareMany: ONE short view for the whole action', () => {
  it('3 commands on 1 machine: one headline, the commands one per line, the documents only in the details', async () => {
    const w = await world();
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, ['orch status', 'orch logs', 'uptime'])), seal(0, U1, w.target.publicKey)]));
    // The machine is named even when there is one; the commands are "<shell> \"text\"", without the exact/typed marker or the lifetime.
    expect(p.view.headline).toBe('Allow 3 commands on machine 11111111');
    expect(p.view.widens).toBe(true);
    expect(p.view.commands.map(c => c.text)).toEqual(['bash "orch status"', 'bash "orch logs"', 'bash "uptime"']);
    expect(p.view.moreCommands).toBe(0);
    expect(p.view.documents).toBe(2);
    expect(p.view.details).toHaveLength(2);
    expect(p.view.details[1]?.title).toMatch(/Sealed policy.*11111111/);
  });

  it('shows a few commands and says how many more there are; a command is never cut in the middle without saying so', async () => {
    const w = await world();
    const many = Array.from({ length: 12 }, (_, i) => `orch ${'x'.repeat(300)} ${i}`);
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, many))]));
    expect(p.view.commands.length).toBeLessThanOrEqual(3);
    expect(p.view.commands[0]?.text).toMatch(/\(cut: full text in the details\)$/);
    expect(p.view.moreCommands).toBe(12 - p.view.commands.length);
    // A command that fits is whole.
    const short = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, ['x'.repeat(200)]))]));
    expect(short.view.commands[0]?.text).toBe(`bash "${'x'.repeat(200)}"`);
  });

  it('"+N more" counts only the granted commands that are not on screen, never the unchanged or removed ones (MACH-106: "+133 more" for 1 added command)', async () => {
    const w = await world();
    const before = Array.from({ length: 40 }, (_, i) => `keep${i}`);
    const baseline = { ...policyFor(w, before), version: 7, baseVersion: 6 } as never;
    const next = policyFor(w, [...before.slice(0, 30), 'new one']);
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, next)]), { maxItemsPerSection: 5, baselineFor: () => ({ baseline }) });
    expect(p.view.headline).toBe('Adds 1 command, removes 10 on machine 11111111');
    // Every change is on screen (the 10 removed too), never cut.
    expect(p.view.commands.map(c => c.text)).toEqual(['Added, permanent: bash "new one"', ...before.slice(30).map(c => `Removed: bash "${c}"`)]);
    expect(p.view.unchanged).toBe(30);
    // 25 unchanged are cut from the details, none of them is "more": nothing granted is hidden.
    expect(p.view.moreCommands).toBe(0);
    expect(p.decision.requireFullView).toBe(false);
  });

  it('the headline and the list say what is added, changed and removed (MACH-338)', async () => {
    const w = await world();
    const before = policyFor(w, ['a', 'b', 'c']);
    (before['defaults'] as Array<Record<string, unknown>>)[0]!['limits'] = { maxCalls: 1 };
    const baseline = { ...before, version: 7, baseVersion: 6 } as never;
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, ['a', 'c', 'd']))]), { baselineFor: async () => ({ baseline }) });
    expect(p.view.headline).toBe('Adds 1 command, changes 1, removes 1 on machine 11111111');
    expect(p.view.commands).toEqual([
      { text: 'Changed, 1 call -> permanent: bash "a"', widens: true },
      { text: 'Added, permanent: bash "d"', widens: true },
      { text: 'Removed: bash "b"', widens: false },
    ]);
    expect(p.view.unchanged).toBe(1);
    expect(p.view.noComparison).toBeNull();
  });

  it('without a previous policy it says why in one line; a first version needs none', async () => {
    const w = await world();
    const next = policyFor(w, ['a']);
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, next)]), { baselineFor: () => ({ noBaselineReason: 'its signature does not verify' }) });
    expect(p.view.noComparison).toBe('its signature does not verify');
    const first = await prepare(w, message(w, [signItem(POLICY_DOMAIN, { ...next, version: 1, baseVersion: 0 })]), { baselineFor: () => ({ noBaselineReason: 'never signed' }) });
    expect(first.view.noComparison).toBeNull();
  });

  it('says each distinct reason once, however many documents share it', async () => {
    const w = await world();
    const items = [signItem(POLICY_DOMAIN, policyFor(w, ['a'])), seal(0, U1, w.target.publicKey), signItem(POLICY_DOMAIN, policyFor(w, ['b'], U2)), seal(2, U2, w.target.publicKey)];
    const p = await prepare(w, message(w, items));
    expect(new Set(p.decision.reasons).size).toBe(p.decision.reasons.length);
    expect(p.decision.click).toBe('per-signature');
    expect(p.decision.reasons[0]).toMatch(/widens/);
    expect(p.view.headline).toMatch(/machine 11111111.*machine 22222222/);
  });

  it('a sealed copy built here is not "blind": the extension seals what it signed itself', async () => {
    const w = await world();
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, ['a'])), seal(0, U1, w.target.publicKey)]));
    expect(p.decision.reasons.join('\n')).not.toMatch(/sealed and cannot be shown/);
    expect(p.decision.requireFullView).toBe(false);
  });

  it('a granted command that is not on screen asks for the full list, once', async () => {
    const w = await world();
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, Array.from({ length: 40 }, (_, i) => `c${i}`)))]), { maxItemsPerSection: 5 });
    expect(p.decision.requireFullView).toBe(true);
    expect(p.decision.reasons.filter(r => /not shown/.test(r))).toHaveLength(1);
  });

  it('a notice list that rides along with a policy is in the details, not in the sentence of the action', async () => {
    const w = await world();
    const list = signItem(NOTICE_RECIPIENTS_DOMAIN, { ...noticeRecipientsBody(), adminKeyId: w.adminKeyId });
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, ['a', 'b', 'c'])), list]));
    expect(p.view.headline).toBe('Allow 3 commands on machine 11111111');
    expect(p.view.details).toHaveLength(2);
    const alone = await prepare(w, message(w, [list]));
    expect(alone.view.headline).toMatch(/Set who receives request notices/);
  });

  it('a signature that grants nothing says its title and does not widen', async () => {
    const w = await world();
    const p = await prepare(w, message(w, [signItem('machine/revocation/v1', { ...revocationBody(), adminKeyId: w.adminKeyId })]));
    expect(p.view.widens).toBe(false);
    expect(p.view.headline).toMatch(/Revoke 2 machines/);
    expect(p.decision.reasons[0]).toMatch(/grants no right/);
  });

  it('the digest covers every item and the extension clock, never the label', async () => {
    const w = await world();
    const items = [signItem(POLICY_DOMAIN, policyFor(w, ['a'])), seal(0, U1, w.target.publicKey)];
    const a = await prepare(w, message(w, items));
    expect((await prepare(w, message(w, items, { label: 'Allow on box' }))).digest).toBe(a.digest);
    expect((await prepare(w, message(w, items, { label: 'Allow on box' }))).pageLabel).toBe('Allow on box');
    expect((await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, ['b'])), items[1]]))).digest).not.toBe(a.digest);
    expect((await prepare(w, message(w, [items[0], seal(0, U1, newPair().publicKey)]))).digest).not.toBe(a.digest);
    expect((await prepare(w, message(w, items), { now: NOW + 1 })).digest).not.toBe(a.digest);
  });

  it('refuses another admin key than the pinned one, and a stored list the pinned key did not sign', async () => {
    const w = await world();
    const items = [signItem(POLICY_DOMAIN, policyFor(w, ['a']))];
    const wrong = await prepareMany(message(w, items), options(w, { adminKeyId: 'f'.repeat(32) }));
    expect(wrong).toMatchObject({ ok: false, code: 'key-mismatch' });
    const other = newPair();
    const forged = coreSignNoticeRecipients({ v: 1, adminKeyId: w.adminKeyId, serial: 1, issuedAt: NOW, recipients: [U1] }, other.privateKeyPkcs8);
    const stored = { kind: 'seal', docKind: 'notice-recipients', signed: forged, to: U1, recipientIdentityPublicKey: w.target.publicKey };
    const r = await prepareMany(message(w, [stored]), options(w));
    expect(r).toMatchObject({ ok: false, code: 'bad-signature', field: 'items[0].signed' });
  });
});

describe('executeMany: one click, every document', () => {
  it('signs every item with the pinned key and builds the seals from what it signed, in order', async () => {
    const w = await world();
    const mine = coreSignNoticeRecipients({ v: 1, adminKeyId: w.adminKeyId, serial: 4, issuedAt: NOW, recipients: [U1] }, w.admin.privateKeyPkcs8);
    const items = [
      signItem(POLICY_DOMAIN, policyFor(w, ['orch status'])),
      seal(0, U1, w.target.publicKey),
      signItem(NOTICE_RECIPIENTS_DOMAIN, { ...noticeRecipientsBody(), adminKeyId: w.adminKeyId }),
      { kind: 'seal', docKind: 'notice-recipients', of: 2, to: U1, recipientIdentityPublicKey: w.target.publicKey },
      { kind: 'seal', docKind: 'notice-recipients', signed: mine, to: U1, recipientIdentityPublicKey: w.target.publicKey },
    ];
    const p = await prepare(w, message(w, items));
    const reply = await executeMany(p, w, { adminKeyId: w.adminKeyId, adminPublicKey: w.admin.publicKey });
    expect(reply.v).toBe(2);
    expect(reply.results.map(r => r.kind)).toEqual(['signed', 'sealed', 'signed', 'sealed', 'sealed']);
    const [policy, policyDoc, , listDoc, storedDoc] = reply.results;
    if (policy?.kind !== 'signed' || policyDoc?.kind !== 'sealed' || listDoc?.kind !== 'sealed' || storedDoc?.kind !== 'sealed') {
      throw new Error('shape');
    }
    expect(canonicalize(policy.signed.body as Json)).toBe(canonicalize(policyFor(w, ['orch status']) as Json));
    expect(await verifyBody(POLICY_DOMAIN, policy.signed as never, w.admin.publicKey)).toBe(true);
    for (const doc of [policyDoc.document, listDoc.document, storedDoc.document]) expect(await verifyBody(DOCUMENT_DOMAIN_V2, doc as never, w.admin.publicKey)).toBe(true);
    const opened = coreVerifyDocument(policyDoc.document, { adminPublicKey: w.admin.publicKey, selfUuid: U1, now: NOW, identityPrivateKeyPkcs8: w.target.privateKeyPkcs8 });
    expect(opened.ok).toBe(true);
    if (opened.ok && opened.kind === 'policy') {
      expect(opened.policy).toEqual({ body: policy.signed.body, signature: policy.signed.signature });
    }
  });

  it('refuses a key that is not the pinned admin key, and signs nothing', async () => {
    const w = await world();
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, ['a']))]));
    await expect(executeMany(p, { privateKey: await webKeyFrom(newPair()) }, { adminKeyId: w.adminKeyId, adminPublicKey: w.admin.publicKey })).rejects.toThrow(/did not verify with the pinned admin key/);
  });

  it('a seal that cannot be built (the policy can no longer be applied) fails the whole action: nothing is returned', async () => {
    const w = await world();
    const p = await prepare(w, message(w, [signItem(POLICY_DOMAIN, policyFor(w, ['a'])), seal(0, U1, w.target.publicKey)]), { now: NOW });
    await expect(executeMany({ ...p, now: NOW + 40 * 86_400 }, w, { adminKeyId: w.adminKeyId, adminPublicKey: w.admin.publicKey })).rejects.toThrow(/sign it again/);
  });
});
