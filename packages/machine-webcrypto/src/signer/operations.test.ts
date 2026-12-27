import { generateSigningKeyPair, keyId, signAliases as coreSignAliases, signNoticeRecipients as coreSignNoticeRecipients, signRegistration as coreSignRegistration, type RegistrationBody, type SignedRegistration } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, uuid, webKeyFrom } from '../../test-support/kit.js';
import { canonicalize, type Json } from '../canonical.js';
import { finalCode as webFinalCode } from '../sas.js';
import { verifyBody } from '../signed.js';
import { MAX_DISTRIBUTE_PEERS, parsePageMessage, type ApproveCandidacyPageMessage, type DistributePageMessage } from './messages.js';
import { executeOperation, prepareOperation, type PreparedOperation } from './operations.js';

const NOW = 1_800_000_000;

async function world(peerCount = 2) {
  const adminPair = newPair();
  const privateKey = await webKeyFrom(adminPair);
  const adminKeyId = keyId(adminPair.publicKey);
  const machine = (name: string) => ({ uuid: uuid(), name, identity: generateSigningKeyPair() });
  const sign = (m: { uuid: string; name: string; identity: { publicKey: string } }, serial = NOW - 1000): SignedRegistration => {
    const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial, validFrom: serial, validTo: serial + 90 * 86_400, adminKeyId };
    return coreSignRegistration(body, adminPair.privateKeyPkcs8);
  };
  const admin = machine('desk');
  const subject = machine('laptop');
  const others = Array.from({ length: peerCount }, (_, i) => machine(`peer-${i}`));
  return { adminPair, privateKey, adminKeyId, admin, subject, others, sign, machine };
}
type World = Awaited<ReturnType<typeof world>>;

const ident = (m: { uuid: string; name: string; identity: { publicKey: string } }) => ({ uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey });

function approveRaw(w: World, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { v: 1, type: 'approve-candidacy', adminKeyId: w.adminKeyId, candidate: { ...ident(w.subject), random: 'B'.repeat(21) + 'A' }, adminMachine: ident(w.admin), ...over };
}
function distributeRaw(w: World, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { v: 1, type: 'distribute', adminKeyId: w.adminKeyId, adminUuid: w.admin.uuid, subject: w.sign(w.subject, NOW), others: w.others.map(o => w.sign(o)), noticeRecipients: null, aliases: null, selfRegistration: false, ...over };
}
function approveMsg(w: World, over: Record<string, unknown> = {}): ApproveCandidacyPageMessage {
  const p = parsePageMessage(approveRaw(w, over));
  if (!p.ok || p.message.type !== 'approve-candidacy') {
    throw new Error(`fixture refused: ${JSON.stringify(p)}`);
  }
  return p.message;
}
function distributeMsg(w: World, over: Record<string, unknown> = {}): DistributePageMessage {
  const p = parsePageMessage(distributeRaw(w, over));
  if (!p.ok || p.message.type !== 'distribute') {
    throw new Error(`fixture refused: ${JSON.stringify(p)}`);
  }
  return p.message;
}
async function prepare(w: World, message: ApproveCandidacyPageMessage | DistributePageMessage, now = NOW): Promise<PreparedOperation> {
  const r = await prepareOperation(message, { now, adminPublicKey: w.adminPair.publicKey, adminKeyId: w.adminKeyId });
  if (!r.ok) {
    throw new Error(`prepareOperation refused: ${r.message}`);
  }
  return r.prepared;
}

describe('parsePageMessage: approve-candidacy', () => {
  it('accepts the inputs of buildApproval, with or without an admin machine, and keeps the label apart', () => {
    const w = awaitedWorld;
    expect(parsePageMessage(approveRaw(w))).toMatchObject({ ok: true, message: { type: 'approve-candidacy' } });
    expect(parsePageMessage(approveRaw(w, { adminMachine: null }))).toMatchObject({ ok: true });
    expect(parsePageMessage(approveRaw(w, { label: 'Approve laptop' }))).toMatchObject({ ok: true, message: { label: 'Approve laptop' } });
  });

  const cases: Array<[string, (w: World) => Record<string, unknown>, string, string, RegExp]> = [
    ['unknown top-level field', w => approveRaw(w, { passphrase: 'x' }), 'unknown-field', 'passphrase', /remove/],
    ['no validity field: the extension decides how long', w => approveRaw(w, { validForDays: 30 }), 'unknown-field', 'validForDays', /remove/],
    ['no clock field: the extension decides the time', w => approveRaw(w, { now: 5 }), 'unknown-field', 'now', /remove/],
    ['missing candidate', w => { const r = approveRaw(w); delete r.candidate; return r; }, 'missing-field', 'candidate', /candidate/],
    ['missing adminMachine', w => { const r = approveRaw(w); delete r.adminMachine; return r; }, 'missing-field', 'adminMachine', /adminMachine/],
    ['candidate not an object', w => approveRaw(w, { candidate: 'x' }), 'wrong-type', 'candidate', /object/],
    ['candidate extra field', w => approveRaw(w, { candidate: { ...ident(w.subject), random: 'B'.repeat(21) + 'A', role: 'admin' } }), 'unknown-field', 'candidate.role', /remove/],
    ['candidate uuid malformed', w => approveRaw(w, { candidate: { ...ident(w.subject), uuid: 'nope', random: 'B'.repeat(21) + 'A' } }), 'wrong-type', 'candidate.uuid', /UUID/],
    ['candidate name malformed', w => approveRaw(w, { candidate: { ...ident(w.subject), name: 'bad name!', random: 'B'.repeat(21) + 'A' } }), 'bad-body', 'candidate.name', /name/],
    ['candidate key malformed', w => approveRaw(w, { candidate: { ...ident(w.subject), identityPublicKey: 'short', random: 'B'.repeat(21) + 'A' } }), 'wrong-type', 'candidate.identityPublicKey', /base64url/],
    ['candidate random malformed', w => approveRaw(w, { candidate: { ...ident(w.subject), random: 'short' } }), 'wrong-type', 'candidate.random', /16 bytes/],
    ['adminMachine malformed', w => approveRaw(w, { adminMachine: { ...ident(w.admin), uuid: 'x' } }), 'wrong-type', 'adminMachine.uuid', /UUID/],
    ['adminKeyId malformed', w => approveRaw(w, { adminKeyId: 'ABC' }), 'wrong-type', 'adminKeyId', /32 lowercase hex/],
    ['label with a control character', w => approveRaw(w, { label: 'a\nb' }), 'wrong-type', 'label', /printable ASCII/],
  ];
  it.each(cases)('%s', (_n, make, code, field, fix) => {
    const parsed = parsePageMessage(make(awaitedWorld));
    if (parsed.ok) {
      throw new Error(`expected a refusal, got ${JSON.stringify(parsed)}`);
    }
    expect(parsed.code).toBe(code);
    expect(parsed.field).toBe(field);
    expect(parsed.message).toContain(field);
    expect(parsed.message).toMatch(fix);
  });
});

describe('parsePageMessage: distribute', () => {
  it('accepts the inputs of buildDistribution', () => {
    const w = awaitedWorld;
    expect(parsePageMessage(distributeRaw(w))).toMatchObject({ ok: true, message: { type: 'distribute', selfRegistration: false } });
  });

  const cases: Array<[string, (w: World) => Record<string, unknown>, string, string, RegExp]> = [
    ['unknown field', w => distributeRaw(w, { passphrase: 'x' }), 'unknown-field', 'passphrase', /remove/],
    ['missing subject', w => { const r = distributeRaw(w); delete r.subject; return r; }, 'missing-field', 'subject', /subject/],
    ['missing selfRegistration', w => { const r = distributeRaw(w); delete r.selfRegistration; return r; }, 'missing-field', 'selfRegistration', /selfRegistration/],
    ['subject without a signature', w => distributeRaw(w, { subject: { body: w.sign(w.subject).body } }), 'missing-field', 'subject.signature', /signature/],
    ['subject body invalid', w => distributeRaw(w, { subject: { ...w.sign(w.subject), body: { ...w.sign(w.subject).body, name: '' } } }), 'bad-body', 'subject.body', /registration/],
    ['others not a list', w => distributeRaw(w, { others: {} }), 'wrong-type', 'others', /list/],
    ['an other with a bad body', w => distributeRaw(w, { others: [{ body: { v: 1 }, signature: 'A'.repeat(86) }] }), 'bad-body', 'others[0].body', /registration/],
    ['adminUuid malformed', w => distributeRaw(w, { adminUuid: 'x' }), 'wrong-type', 'adminUuid', /UUID/],
    ['selfRegistration not a boolean', w => distributeRaw(w, { selfRegistration: 'yes' }), 'wrong-type', 'selfRegistration', /true or false/],
    ['aliases invalid', w => distributeRaw(w, { aliases: { body: { v: 1 }, signature: 'A'.repeat(86) } }), 'bad-body', 'aliases.body', /aliases/],
    ['noticeRecipients invalid', w => distributeRaw(w, { noticeRecipients: { body: { v: 1 }, signature: 'A'.repeat(86) } }), 'bad-body', 'noticeRecipients.body', /notice/],
  ];
  it.each(cases)('%s', (_n, make, code, field, fix) => {
    const parsed = parsePageMessage(make(awaitedWorld));
    if (parsed.ok) {
      throw new Error(`expected a refusal, got ${JSON.stringify(parsed)}`);
    }
    expect(parsed.code).toBe(code);
    expect(parsed.field).toBe(field);
    expect(parsed.message).toContain(field);
    expect(parsed.message).toMatch(fix);
  });

  it(`refuses more than ${MAX_DISTRIBUTE_PEERS} other machines, naming the command line`, async () => {
    const w = awaitedWorld;
    const many = Array.from({ length: MAX_DISTRIBUTE_PEERS + 1 }, (_, i) => w.sign(w.machine(`m-${i}`)));
    const parsed = parsePageMessage(distributeRaw(w, { others: many }));
    expect(parsed).toMatchObject({ ok: false, code: 'too-large', field: 'others' });
    expect((parsed as { message: string }).message).toMatch(/machine admin/);
  });
});

let awaitedWorld: World;
import { beforeAll } from 'vitest';
beforeAll(async () => {
  awaitedWorld = await world(2);
});

describe('prepareOperation: approve-candidacy', () => {
  it('summarizes what will be approved from the canonical inputs, with the security code computed here', async () => {
    const w = awaitedWorld;
    const m = approveMsg(w);
    const p = await prepare(w, m);
    const code = await webFinalCode(w.subject.identity.publicKey, w.adminPair.publicKey, m.candidate.random);
    expect(p.domain).toBe('approve-candidacy');
    expect(p.finalCode).toBe(code);
    expect(p.summary.text).toContain(code);
    for (const leaf of [w.subject.name, w.subject.uuid, w.subject.identity.publicKey, m.candidate.random, w.admin.name, w.admin.uuid, w.admin.identity.publicKey, String(NOW), w.adminKeyId]) {
      expect(p.summary.text, `the summary names ${leaf}`).toContain(leaf);
    }
    expect(p.summary.widens).toBe(true);
    expect(p.decision).not.toHaveProperty('passphrase');
    expect(p.decision.click).toBe('per-signature');
    expect(p.now).toBe(NOW);
  });

  it('says there is no pair secret when the candidate is the admin machine itself, and when there is no admin machine', async () => {
    const w = awaitedWorld;
    const self = await prepare(w, approveMsg(w, { adminMachine: ident(w.subject) }));
    expect(self.summary.text).toMatch(/is the admin machine itself/);
    const none = await prepare(w, approveMsg(w, { adminMachine: null }));
    expect(none.summary.text).toMatch(/no admin machine/);
  });

  it('the label and the key order change neither the summary nor the digest; any input leaf changes the digest', async () => {
    const w = awaitedWorld;
    const base = await prepare(w, approveMsg(w));
    const labelled = await prepare(w, approveMsg(w, { label: 'Totally harmless' }));
    expect(labelled.summary.text).toBe(base.summary.text);
    expect(labelled.digest).toBe(base.digest);
    expect(labelled.pageLabel).toBe('Totally harmless');
    const other = ident(w.machine('x'));
    const changed = [
      approveMsg(w, { candidate: { ...ident(w.subject), name: 'laptop2', random: 'B'.repeat(21) + 'A' } }),
      approveMsg(w, { candidate: { ...ident(w.subject), random: 'C'.repeat(21) + 'A' } }),
      approveMsg(w, { candidate: { ...other, random: 'B'.repeat(21) + 'A' } }),
      approveMsg(w, { adminMachine: other }),
      approveMsg(w, { adminMachine: null }),
    ];
    for (const m of changed) expect((await prepare(w, m)).digest).not.toBe(base.digest);
    expect((await prepare(w, approveMsg(w), NOW + 1)).digest).not.toBe(base.digest);
  });

  it('refuses a message that names another admin key than the pinned one', async () => {
    const w = awaitedWorld;
    const r = await prepareOperation(approveMsg(w, { adminKeyId: 'f'.repeat(32) }), { now: NOW, adminPublicKey: w.adminPair.publicKey, adminKeyId: w.adminKeyId });
    expect(r).toMatchObject({ ok: false, code: 'key-mismatch' });
  });
});

describe('prepareOperation: distribute', () => {
  it('summarizes who is told about whom, the lists and what is not shown, from the canonical inputs', async () => {
    const w = awaitedWorld;
    const notice = coreSignNoticeRecipients({ v: 1, adminKeyId: w.adminKeyId, serial: 7, issuedAt: NOW - 50, recipients: [w.admin.uuid] }, w.adminPair.privateKeyPkcs8);
    const aliases = coreSignAliases({ v: 1, adminKeyId: w.adminKeyId, serial: 3, issuedAt: NOW - 60, entries: [{ alias: 'box', uuid: w.others[0]!.uuid }] }, w.adminPair.privateKeyPkcs8);
    const m = distributeMsg(w, { noticeRecipients: notice, aliases, selfRegistration: true });
    const p = await prepare(w, m);
    for (const leaf of [w.subject.name, w.subject.uuid, w.subject.identity.publicKey, w.admin.uuid, ...w.others.flatMap(o => [o.name, o.uuid]), 'box', 'serial 7', 'serial 3', String(NOW), w.adminKeyId]) {
      expect(p.summary.text, `the summary names ${leaf}`).toContain(leaf);
    }
    expect(p.summary.text).toMatch(/own registration/);
    expect(p.summary.text).toMatch(/pair secret/i);
    expect(p.summary.widens).toBe(true);
    expect(p.decision).not.toHaveProperty('passphrase');
  });

  it('says a new list is signed when none is stored, and that no alias is sent when none is stored', async () => {
    const w = awaitedWorld;
    const p = await prepare(w, distributeMsg(w));
    expect(p.summary.text).toMatch(/no list of notice recipients is stored.*a new list/i);
    expect(p.summary.text).toMatch(/no network aliases/i);
  });

  it('refuses at once a subject, a peer, a list or aliases the pinned admin key did not sign (before a human is asked)', async () => {
    const w = awaitedWorld;
    const rogue = newPair();
    const forgedReg = (m: { uuid: string; name: string; identity: { publicKey: string } }) =>
      coreSignRegistration({ v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW, validFrom: NOW, validTo: NOW + 86_400, adminKeyId: w.adminKeyId }, rogue.privateKeyPkcs8);
    const attacker = w.machine('attacker');
    const options = { now: NOW, adminPublicKey: w.adminPair.publicKey, adminKeyId: w.adminKeyId };
    const r1 = await prepareOperation(distributeMsg(w, { subject: forgedReg(attacker) }), options);
    expect(r1).toMatchObject({ ok: false, code: 'bad-signature', field: 'subject' });
    expect((r1 as { message: string }).message).toMatch(/pinned admin key/);
    const r2 = await prepareOperation(distributeMsg(w, { others: [forgedReg(attacker)] }), options);
    expect(r2).toMatchObject({ ok: false, code: 'bad-signature', field: 'others[0]' });
    const forgedList = coreSignNoticeRecipients({ v: 1, adminKeyId: w.adminKeyId, serial: 1, issuedAt: NOW, recipients: [attacker.uuid] }, rogue.privateKeyPkcs8);
    expect(await prepareOperation(distributeMsg(w, { noticeRecipients: forgedList }), options)).toMatchObject({ ok: false, code: 'bad-signature', field: 'noticeRecipients' });
    const forgedAliases = coreSignAliases({ v: 1, adminKeyId: w.adminKeyId, serial: 1, issuedAt: NOW, entries: [{ alias: 'x', uuid: attacker.uuid }] }, rogue.privateKeyPkcs8);
    expect(await prepareOperation(distributeMsg(w, { aliases: forgedAliases }), options)).toMatchObject({ ok: false, code: 'bad-signature', field: 'aliases' });
  });

  it('refuses a subject that is the admin machine or among the others', async () => {
    const w = awaitedWorld;
    const options = { now: NOW, adminPublicKey: w.adminPair.publicKey, adminKeyId: w.adminKeyId };
    expect(await prepareOperation(distributeMsg(w, { adminUuid: w.subject.uuid }), options)).toMatchObject({ ok: false, code: 'bad-body', field: 'subject' });
    expect(await prepareOperation(distributeMsg(w, { others: [w.sign(w.subject, NOW - 5)] }), options)).toMatchObject({ ok: false, code: 'bad-body', field: 'others[0]' });
  });
});

describe('executeOperation', () => {
  it('approve-candidacy: the registrations verify with the pinned key, the code is the shown one, and no pair secret is in the reply in clear', async () => {
    const w = awaitedWorld;
    const p = await prepare(w, approveMsg(w));
    const reply = await executeOperation(p, { privateKey: w.privateKey }, { adminPublicKey: w.adminPair.publicKey, adminKeyId: w.adminKeyId });
    if (!reply.ok || reply.operation !== 'approve-candidacy') {
      throw new Error(JSON.stringify(reply));
    }
    expect(reply.finalCode).toBe(p.finalCode);
    expect(reply.now).toBe(NOW);
    expect(reply.registrations.candidate.body).toMatchObject({ uuid: w.subject.uuid, name: 'laptop', serial: NOW, validFrom: NOW });
    expect(await verifyBody('machine/registration/v1', reply.registrations.candidate as never, w.adminPair.publicKey)).toBe(true);
    expect(await verifyBody('machine/registration/v1', reply.registrations.adminMachine as never, w.adminPair.publicKey)).toBe(true);
    expect(reply.adminImport?.adminUuid).toBe(w.admin.uuid);
    // The reply is plain JSON a page can receive through chrome.runtime.
    expect(JSON.parse(JSON.stringify(reply))).toEqual(reply);
  });

  it('distribute: builds the documents of buildDistribution with the pinned key, and a self-registration document when asked', async () => {
    const w = awaitedWorld;
    const p = await prepare(w, distributeMsg(w, { selfRegistration: true }));
    const reply = await executeOperation(p, { privateKey: w.privateKey }, { adminPublicKey: w.adminPair.publicKey, adminKeyId: w.adminKeyId });
    if (!reply.ok || reply.operation !== 'distribute') {
      throw new Error(JSON.stringify(reply));
    }
    expect(reply.failures).toEqual([]);
    expect(reply.documents.filter(d => d.body.kind === 'peer')).toHaveLength(4);
    expect(reply.documents.filter(d => d.body.kind === 'self-registration')).toHaveLength(1);
    expect(reply.documents.filter(d => d.body.kind === 'notice-recipients')).toHaveLength(3);
    expect(reply.noticeRecipients).not.toBeNull();
    for (const d of reply.documents) expect(await verifyBody('machine/document/v2', d as never, w.adminPair.publicKey)).toBe(true);
    expect(canonicalize(JSON.parse(JSON.stringify(reply)) as Json)).toBe(canonicalize(reply as unknown as Json));
  });

  it('refuses to run with a key that is not the pinned one', async () => {
    const w = awaitedWorld;
    const p = await prepare(w, approveMsg(w));
    const other = newPair();
    await expect(executeOperation(p, { privateKey: await webKeyFrom(other) }, { adminPublicKey: other.publicKey, adminKeyId: keyId(other.publicKey) })).rejects.toThrow(/pinned/);
  });
});
