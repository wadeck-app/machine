import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';
import {
  NO_EXPIRY_SECONDS,
  approvalSealContext,
  candidacyCode,
  encryptAdminKey,
  finalCode as coreFinalCode,
  generateSigningKeyPair,
  importCandidateSealContext,
  localModeApprovalNotice,
  keyId,
  newCandidacyRandom,
  openSealed,
  signAliases as coreSignAliases,
  signRegistration as coreSignRegistration,
  verifyInboxDocument,
  type RegistrationBody,
  type SignedDocument,
  type SignedRegistration,
} from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { adminKeyHolder } from './adminKeyHolder.js';
import type { AllowApi } from './allowFlow.js';
import { outcomeOf } from './deliveryOutcome.js';
import { checkApprovable, loadApproveContext, recordApprovalCode, signAndApprove, type ApproveContext, type ApproveRow } from './approveFlow.js';
import { recordAuditReport } from './auditReports.testUtil.js';
import { assertNoPassphraseSent, extensionFor, resetExtensionRouteAfterEach } from './signer/extensionRoute.testUtil.js';

// The approval from the page without React: context (after the PIN), the checks that need no passphrase, then ONE unlock that signs the approval and the
// documents for the other peers, the key locked before anything is posted. Real crypto (each unlock derives 600 000 PBKDF2 rounds: a few in this file).
// The server side is a recording stub, so the tests read EVERY byte that leaves the page.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);

const admin = generateSigningKeyPair();
const ADMIN_KEY_ID = keyId(admin.publicKey);
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));

const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ADMIN_MACHINE = { uuid: uuid(1), name: 'desktop', identity: generateSigningKeyPair() };
const CANDIDATE = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair() };
const PEER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };

const registrationOf = (m: { uuid: string; name: string; identity: { publicKey: string } }, signer = admin): SignedRegistration => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(signer.publicKey) };
  return coreSignRegistration(body, signer.privateKeyPkcs8);
};

const RANDOM = newCandidacyRandom();
const row = (over: Partial<ApproveRow> = {}): ApproveRow => ({
  id: 'cand-1',
  name: CANDIDATE.name,
  hostname: 'LAPTOP',
  uuid: CANDIDATE.uuid,
  observedIp: '203.0.113.7',
  identityPublicKey: CANDIDATE.identity.publicKey,
  random: RANDOM,
  code: candidacyCode(CANDIDATE.identity.publicKey, RANDOM),
  rebind: false,
  problems: [],
  ...over,
});

const context = (over: Partial<ApproveContext> = {}): ApproveContext => ({
  ok: true,
  adminMachine: { uuid: ADMIN_MACHINE.uuid, name: ADMIN_MACHINE.name, identityPublicKey: ADMIN_MACHINE.identity.publicKey },
  adminPublicKey: admin.publicKey,
  adminKeyId: ADMIN_KEY_ID,
  candidate: { trusted: false },
  others: [registrationOf(PEER)],
  noticeRecipients: null,
  aliases: null,
  ...over,
});

// What the daemon answers per machine (machine-cli `deliveryMachines`): the structure the page shows, so it never parses the text of the CLI.
const DELIVERED_SERVER = { uuid: PEER.uuid, name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' };
const INBOX_LAPTOP = { uuid: CANDIDATE.uuid, name: 'laptop', state: 'inbox', code: 'unreachable', reason: 'offline', next: 'installs by itself when it is back, nothing to do' };
const FAILED_SERVER = { uuid: PEER.uuid, name: 'server', state: 'failed', code: 'not-stored', reason: 'documents not stored', next: `run \`machine admin resend ${CANDIDATE.uuid}\`` };

interface Sent { method: string; path: string; body?: unknown }
function stubApi(answers: { post?: Record<string, unknown | Error>; get?: Record<string, unknown | Error> } = {}): AllowApi & { sent: Sent[]; elevated: number } {
  const sent: Sent[] = [];
  const api = {
    sent,
    elevated: 0,
    async elevate() { api.elevated++; },
    async get(path: string) {
      sent.push({ method: 'GET', path });
      const answer = answers.get?.[path] ?? (path === '/admin-key' ? { ok: true, file: keyFile } : undefined);
      if (answer instanceof Error) {
        throw answer;
      }
      if (answer === undefined) {
        throw new Error(`no stub for GET ${path}`);
      }
      return answer;
    },
    async post(path: string, body: unknown) {
      // The audit report of a failed action (decision 125) is not a document: kept apart (auditReports.testUtil.ts).
      if (recordAuditReport(path, body)) {
        return { ok: true };
      }
      sent.push({ method: 'POST', path, body });
      const answer = answers.post?.[path] ?? (path.endsWith('/approve') ? { ok: true, id: 'cand-1', message: 'approved' } : { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: false, report: {}, text: { out: '[ok] 2 document(s) stored by the relay for 1 machine(s)\n', err: '' }, machines: [DELIVERED_SERVER, INBOX_LAPTOP], retry: `machine admin resend ${CANDIDATE.uuid}` });
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
  };
  return api;
}

describe('loadApproveContext', () => {
  it('asks for the PIN first, then reads the context of the candidate', async () => {
    const api = stubApi({ get: { [`/approve-context/${CANDIDATE.uuid}`]: context() } });
    const loaded = await loadApproveContext(api, row());
    expect(api.elevated).toBe(1);
    expect(api.sent).toEqual([{ method: 'GET', path: `/approve-context/${CANDIDATE.uuid}` }]);
    expect(loaded.adminMachine.name).toBe('desktop');
  });

  it('a row without a uuid cannot be approved: said before anything is asked', async () => {
    const api = stubApi();
    await expect(loadApproveContext(api, row({ uuid: undefined }))).rejects.toThrow(/no uuid/);
    expect(api.elevated).toBe(0);
  });

  it('an answer without the "aliases" key (an older daemon) is refused loudly: the new machine would never receive the network aliases', async () => {
    const { aliases: _omitted, ...older } = context();
    const api = stubApi({ get: { [`/approve-context/${CANDIDATE.uuid}`]: older } });
    await expect(loadApproveContext(api, row())).rejects.toThrow(/unexpected answer.*aliases/s);
  });

  it('refuses an answer that is not a context, with the fix (an older module backend)', async () => {
    const api = stubApi({ get: { [`/approve-context/${CANDIDATE.uuid}`]: { ok: true } } });
    await expect(loadApproveContext(api, row())).rejects.toThrow(/unexpected answer.*update the machine module/s);
  });
});

describe('checkApprovable: the allow list the candidate declared (decision 135)', () => {
  it('a candidate that chose local is warned before signing, with the sentence of machine-core (the terminal says the same)', async () => {
    const out = await checkApprovable(row({ policyMode: 'local' }), context());
    expect(out.warnings).toEqual([localModeApprovalNotice(CANDIDATE.name)]);
  });

  it.each([['admin' as const], [undefined]])('declared %s: no warning, and the approval is not blocked', async (policyMode) => {
    const out = await checkApprovable(row({ policyMode }), context());
    expect(out.warnings).toEqual([]);
  });
});

describe('checkApprovable: everything that needs no passphrase', () => {
  it('recomputes the candidacy code from the key and random as received and returns the final code of machine-core', async () => {
    const out = await checkApprovable(row(), context());
    expect(out.finalCode).toBe(coreFinalCode(CANDIDATE.identity.publicKey, admin.publicKey, RANDOM));
    expect(out.warnings).toEqual([]);
    expect(out.peersToInform.map((p) => p.name)).toEqual(['server']);
  });

  it('a machine revoked here earlier was enrolled before: its admin key is already pinned there, so there is no security code to compare (noCode); a first enrollment has one', async () => {
    const before = await checkApprovable(row(), context({ candidate: { trusted: false, revokedSerial: 3 } }));
    expect(before.noCode).toBe(true);
    expect((await checkApprovable(row(), context())).noCode).toBe(false);
  });

  it('REFUSES when the code of the list does not match the key and random (a relay that swapped the key): nothing is asked', async () => {
    await expect(checkApprovable(row({ identityPublicKey: generateSigningKeyPair().publicKey }), context())).rejects.toThrow(/does not match/);
  });

  it('refuses a candidacy with problems, a missing key and a missing code, naming the fix', async () => {
    await expect(checkApprovable(row({ problems: ['the relay sent a verification code that does not match'] }), context())).rejects.toThrow(/cannot be approved.*does not match.*Reject/s);
    await expect(checkApprovable(row({ identityPublicKey: undefined }), context())).rejects.toThrow(/no usable key or random/);
    await expect(checkApprovable(row({ code: undefined }), context())).rejects.toThrow(/no code to cross-check/);
  });

  it('refuses a uuid already trusted here with ANOTHER identity key, as the daemon would, before the passphrase', async () => {
    const trusted = context({ candidate: { trusted: true, name: 'laptop', identityPublicKey: generateSigningKeyPair().publicKey } });
    await expect(checkApprovable(row(), trusted)).rejects.toThrow(/already trusted.*machine admin approve/s);
  });

  it('a renewal of the same key is fine; a machine revoked earlier is a warning, a rebind of the relay uuid binding is a warning', async () => {
    const out = await checkApprovable(row({ rebind: true, bindingNote: undefined, boundTokenLabel: 'old laptop' }), context({ candidate: { trusted: true, name: 'laptop', identityPublicKey: CANDIDATE.identity.publicKey, revokedSerial: 12 } }));
    expect(out.warnings.join('\n')).toMatch(/REVOKED here earlier \(serial 12\)/);
    expect(out.warnings.join('\n')).toMatch(/old laptop.*replaces/s);
  });

  it('the relay placeholder label of a revoked token is worded as "a revoked token", never as a label in awkward quotes (UX review 6, 9)', async () => {
    const out = await checkApprovable(row({ rebind: true, bindingNote: undefined, boundTokenLabel: '(revoked token)' }), context());
    const text = out.warnings.join(' ');
    expect(text).toContain('already bound to a revoked token: approving replaces that binding.');
    expect(text).not.toContain('(revoked token)');
    expect(text).not.toContain('labelled');
  });

  it('the admin machine renewing ITSELF while it has peers is refused (the peers could not be informed from the page): the CLI command is named', async () => {
    const self = row({ name: ADMIN_MACHINE.name, uuid: ADMIN_MACHINE.uuid, identityPublicKey: ADMIN_MACHINE.identity.publicKey, code: candidacyCode(ADMIN_MACHINE.identity.publicKey, RANDOM) });
    await expect(checkApprovable(self, context())).rejects.toThrow(/machine admin approve cand-1/);
    const alone = await checkApprovable(self, context({ others: [] }));
    expect(alone.selfApproval).toBe(true);
    expect(alone.peersToInform).toEqual([]);
  });
});

describe('signAndApprove: one passphrase, one unlock, the key locked before the network', () => {
  it('reads the key file, then posts the approval, THEN the documents; the body of each is exactly what the route accepts and no secret is in them', async () => {
    const api = stubApi();
    const events: string[] = [];
    const result = await signAndApprove(api, context(), row(), PASSPHRASE, NOW, { onSigned: () => events.push('signed'), onApproved: () => events.push('approved') });
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /admin-key', 'POST /candidacies/cand-1/approve', 'POST /approve-distribute']);
    expect(events).toEqual(['signed', 'approved']);

    const approve = api.sent[1]?.body as { approval: { v: number; random: string; sealed: string }; adminImport: Record<string, unknown> };
    expect(Object.keys(approve).sort()).toEqual(['adminImport', 'approval']);
    expect(Object.keys(approve.adminImport).sort()).toEqual(['adminUuid', 'candidateUuid', 'random', 'registration', 'sealedPairSecret']);
    // The candidate opens its approval; the admin machine opens its import (the pair secret is the same one).
    const inner = JSON.parse(new TextDecoder().decode(openSealed(CANDIDATE.identity.privateKeyPkcs8, approve.approval.sealed, approvalSealContext(CANDIDATE.uuid, RANDOM)))) as { admin: { adminPublicKey: string } };
    expect(inner.admin.adminPublicKey).toBe(admin.publicKey);
    // No expiry (decision 130): the page passes no number of days, the registration ends 100 years out.
    expect((approve.adminImport['registration'] as { body: { validFrom: number; validTo: number } }).body.validTo).toBe(NOW + NO_EXPIRY_SECONDS);
    expect(openSealed(ADMIN_MACHINE.identity.privateKeyPkcs8, approve.adminImport['sealedPairSecret'] as string, importCandidateSealContext(ADMIN_MACHINE.uuid, CANDIDATE.uuid, RANDOM))).toHaveLength(32);

    const distribute = api.sent[2]?.body as { candidateUuid: string; documents: SignedDocument[]; noticeRecipients: unknown };
    expect(Object.keys(distribute).sort()).toEqual(['candidateUuid', 'documents', 'noticeRecipients']);
    expect(distribute.candidateUuid).toBe(CANDIDATE.uuid);
    const toPeer = distribute.documents.filter((d) => d.body.to === PEER.uuid);
    expect(toPeer).toHaveLength(2);
    const opened = toPeer.map((d) => verifyInboxDocument(d, { adminPublicKey: admin.publicKey, selfUuid: PEER.uuid, now: NOW, identityPrivateKeyPkcs8: PEER.identity.privateKeyPkcs8 }));
    expect(opened.every((o) => o.ok)).toBe(true);

    // Neither the passphrase nor any key text leaves the page.
    const wire = JSON.stringify(api.sent.slice(1));
    expect(wire).not.toContain(PASSPHRASE);
    expect(wire).not.toContain(Buffer.from(admin.privateKeyPkcs8).toString('base64url'));
    expect(result.finalCode).toBe(coreFinalCode(CANDIDATE.identity.publicKey, admin.publicKey, RANDOM));
    expect(result.distribution).toMatchObject({ status: 'delivered' });
    // No unlock window: nothing is kept by the holder.
    expect(adminKeyHolder.current()).toBeNull();
  });

  it('a wrong passphrase: loud, nothing posted but the read of the key file', async () => {
    const api = stubApi();
    await expect(signAndApprove(api, context(), row(), 'not the passphrase', NOW, {})).rejects.toThrow();
    expect(api.sent.map((s) => s.method)).toEqual(['GET']);
  });

  it('a key that is not the pinned one: refused, nothing posted', async () => {
    const api = stubApi();
    const other = generateSigningKeyPair();
    await expect(signAndApprove(api, context({ adminKeyId: keyId(other.publicKey), adminPublicKey: other.publicKey }), row(), PASSPHRASE, NOW, {})).rejects.toThrow(/not the admin key pinned on this machine/);
    expect(api.sent.map((s) => s.method)).toEqual(['GET']);
  });

  describe('the stored network aliases (decision 116, D-alias-on-approval)', () => {
    const stored = (signer = admin) => coreSignAliases({ v: 1, adminKeyId: keyId(signer.publicKey), serial: NOW - 5, issuedAt: NOW - 5, entries: [{ alias: 'box', uuid: PEER.uuid }] }, signer.privateKeyPkcs8);

    it('seals the stored list as it is to the NEW machine only, in the documents of the same post: no new field, no second passphrase', async () => {
      const api = stubApi();
      const list = stored();
      await signAndApprove(api, context({ aliases: list }), row(), PASSPHRASE, NOW, {});
      const distribute = api.sent[2]?.body as { documents: SignedDocument[] };
      expect(Object.keys(distribute).sort()).toEqual(['candidateUuid', 'documents', 'noticeRecipients']);
      const aliasDocs = distribute.documents.filter((d) => d.body.kind === 'aliases');
      expect(aliasDocs.map((d) => d.body.to)).toEqual([CANDIDATE.uuid]);
      const opened = verifyInboxDocument(aliasDocs[0], { adminPublicKey: admin.publicKey, selfUuid: CANDIDATE.uuid, now: NOW, identityPrivateKeyPkcs8: CANDIDATE.identity.privateKeyPkcs8 });
      expect(opened).toMatchObject({ ok: true, kind: 'aliases' });
      if (!opened.ok || opened.kind !== 'aliases') {
        throw new Error('not an aliases document');
      }
      expect(opened.aliases).toEqual(list);
      expect(JSON.stringify(api.sent)).not.toContain(PASSPHRASE);
    });

    it('no stored list: no aliases document', async () => {
      const api = stubApi();
      await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
      const distribute = api.sent[2]?.body as { documents: SignedDocument[] };
      expect(distribute.documents.some((d) => d.body.kind === 'aliases')).toBe(false);
    });

    it('a list the unlocked key did not sign (a hostile backend): refused before anything is posted', async () => {
      const api = stubApi();
      await expect(signAndApprove(api, context({ aliases: stored(generateSigningKeyPair()) }), row(), PASSPHRASE, NOW, {})).rejects.toThrow(/network aliases.*not signed by the admin key/s);
      expect(api.sent.map((x) => x.method)).toEqual(['GET']);
    });
  });

  it('a registration of another peer that the admin key did not sign: refused before anything is posted', async () => {
    const api = stubApi();
    const forged = registrationOf(PEER, generateSigningKeyPair());
    await expect(signAndApprove(api, context({ others: [forged] }), row(), PASSPHRASE, NOW, {})).rejects.toThrow(/not signed by the admin key/);
    expect(api.sent.map((s) => s.method)).toEqual(['GET']);
  });

  it('the approval is refused by the backend: its message is the error, nothing about the other peers is posted', async () => {
    const api = stubApi({ post: { '/candidacies/cand-1/approve': new Error('the candidacy is no longer pending. Nothing was approved') } });
    await expect(signAndApprove(api, context(), row(), PASSPHRASE, NOW, {})).rejects.toThrow(/no longer pending/);
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /admin-key', 'POST /candidacies/cand-1/approve']);
  });

  it('the documents fail AFTER the approval: the approval stands, the code is still returned, the exact retry command is named', async () => {
    const api = stubApi({ post: { '/approve-distribute': new Error('the daemon is not running') } });
    const result = await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
    expect(result.finalCode).toMatch(/\d/);
    expect(result.distribution.status).toBe('failed');
    expect(result.distribution.text).toMatch(/the daemon is not running/);
    expect(result.distribution.text).not.toContain('machine admin resend');
    expect(result.distribution.retryCommand).toBe(`machine admin resend ${CANDIDATE.uuid}`);
    expect(result.distribution.text).toMatch(/approval stands/);
    expect(result.distribution).toMatchObject({ status: 'failed', machines: [], waiting: 0, said: '', retryCommand: `machine admin resend ${CANDIDATE.uuid}` });
  });

  it('a delivery that partly failed keeps the report of the daemon and says so', async () => {
    const answer = { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: true, report: {}, text: { out: '', err: '[error] server (x): peer document not stored: relay down\n[warn] the approval stands: nothing was undone. Run `machine admin resend y`\n' }, machines: [FAILED_SERVER, INBOX_LAPTOP], retry: `machine admin resend ${CANDIDATE.uuid}` };
    const result = await signAndApprove(stubApi({ post: { '/approve-distribute': answer } }), context(), row(), PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('partial');
    expect(result.distribution.text).toContain('relay down');
    expect(result.distribution.machines).toEqual([FAILED_SERVER, INBOX_LAPTOP]);
    expect(result.distribution).toMatchObject({ waiting: 1, retryCommand: `machine admin resend ${CANDIDATE.uuid}` });
  });

  it('the structure of the daemon answer is what the page shows: the machines, how many wait in the inbox; the raw text is kept for the Details, without repeated lines', async () => {
    const answer = { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: false, report: {}, text: { out: '[ok] a\n[info] sealed\n', err: '[info] sealed\n' }, machines: [DELIVERED_SERVER, INBOX_LAPTOP], retry: `machine admin resend ${CANDIDATE.uuid}` };
    const result = await signAndApprove(stubApi({ post: { '/approve-distribute': answer } }), context(), row(), PASSPHRASE, NOW, {});
    expect(result.distribution).toMatchObject({ status: 'delivered', waiting: 1, machines: [DELIVERED_SERVER, INBOX_LAPTOP] });
    expect(result.distribution.text).toBe('[ok] a\n[info] sealed');
  });

  it('an answer without the list of machines (an older daemon or module) is loud: the page and the module are not the same version, the documents are reported as NOT confirmed with the retry command', async () => {
    const answer = { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: false, report: {}, text: { out: '[ok] x\n', err: '' }, retry: 'machine admin resend z' };
    const result = await signAndApprove(stubApi({ post: { '/approve-distribute': answer } }), context(), row(), PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('failed');
    expect(result.distribution.text).toMatch(/unexpected answer.*update the machine module/s);
    expect(result.distribution.retryCommand).toBe(`machine admin resend ${CANDIDATE.uuid}`);
    expect(outcomeOf(result.distribution, true).sentence).not.toContain('machine admin resend');
  });

  describe('retryDelivery: the same documents again, no passphrase (UX review 4, e)', () => {
  const PARTIAL = { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: true, report: {}, text: { out: '', err: '[error] server (x): peer document not stored: relay down\n' }, machines: [FAILED_SERVER, INBOX_LAPTOP], retry: `machine admin resend ${CANDIDATE.uuid}` };
  const RETRIED = { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: false, report: {}, text: { out: '[ok] 1 document(s) stored by the relay for 1 machine(s)\n', err: '' }, machines: [DELIVERED_SERVER, INBOX_LAPTOP], retry: `machine admin resend ${CANDIDATE.uuid}` };

  it('a partial delivery: the retry asks the daemon route with the uuid ONLY (the documents are held there), no key file is read, and the new report replaces the old one', async () => {
    const api = stubApi({ post: { '/approve-distribute': PARTIAL, '/delivery-retry': RETRIED } });
    const result = await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('partial');
    const before = api.sent.length;
    const again = await (result.retryDelivery as () => Promise<unknown>)();
    // MACH-361: the machine nobody holds a document for is woken first; the one the relay holds is not.
    expect(api.sent.slice(before)).toEqual([{ method: 'POST', path: '/wake', body: { machine: PEER.uuid, ifConfigured: true } }, { method: 'POST', path: '/delivery-retry', body: { uuid: CANDIDATE.uuid } }]);
    expect(again).toMatchObject({ status: 'delivered', machines: [DELIVERED_SERVER, INBOX_LAPTOP], retryCommand: `machine admin resend ${CANDIDATE.uuid}` });
  });

  it('a retry that still fails stays partial with the new report, and can be asked again', async () => {
    const api = stubApi({ post: { '/approve-distribute': PARTIAL, '/delivery-retry': PARTIAL } });
    const result = await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
    const again = (await (result.retryDelivery as () => Promise<{ status: string }>)());
    expect(again.status).toBe('partial');
  });

  it('the daemon could not be asked the first time: the retry posts the SAME documents again (the page still holds them), nothing is signed again', async () => {
    const post: Record<string, unknown> = { '/approve-distribute': new Error('the daemon is not running') };
    const api = stubApi({ post });
    const result = await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('failed');
    const first = api.sent.find((s) => s.path === '/approve-distribute');
    const before = api.sent.length;
    // The daemon is back.
    post['/approve-distribute'] = RETRIED;
    const again = await (result.retryDelivery as () => Promise<{ status: string }>)();
    expect(api.sent.slice(before)).toEqual([{ method: 'POST', path: '/approve-distribute', body: first?.body }]);
    expect(again.status).toBe('delivered');
  });

  it('a machine that REFUSED (older build) is not a failed delivery, but the retry stays offered, and its cause is kept', async () => {
    const cause = 'laptop runs a build that does not know the document kind aliases: run machine cli update on laptop';
    const refused = { ...INBOX_LAPTOP, code: 'peer-too-old', reason: 'runs an older build', cause };
    const api = stubApi({ post: { '/approve-distribute': { ...RETRIED, machines: [DELIVERED_SERVER, refused] }, '/delivery-retry': RETRIED } });
    const result = await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('delivered');
    expect(result.distribution.machines[1]).toMatchObject({ code: 'peer-too-old', cause });
    expect(result.retryDelivery).toBeTypeOf('function');
    expect((await (result.retryDelivery as () => Promise<{ status: string }>)()).status).toBe('delivered');
  });

  it('delivered or nobody to tell: there is nothing to retry', async () => {
    const delivered = await signAndApprove(stubApi(), context(), row(), PASSPHRASE, NOW, {});
    expect(delivered.retryDelivery).toBeUndefined();
  });

  it('a refusal of the daemon (nothing retained: it restarted) is the error, as it is worded, so the dialog can show it with the command', async () => {
    const api = stubApi({ post: { '/approve-distribute': PARTIAL, '/delivery-retry': new Error('the daemon holds nothing to retry for this machine (it restarted): run machine admin resend') } });
    const result = await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
    await expect((result.retryDelivery as () => Promise<unknown>)()).rejects.toThrow(/holds nothing to retry/);
  });

  it('an answer of another shape is refused loudly, never read as a success', async () => {
    const api = stubApi({ post: { '/approve-distribute': PARTIAL, '/delivery-retry': { ok: true } } });
    const result = await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
    await expect((result.retryDelivery as () => Promise<unknown>)()).rejects.toThrow(/unexpected answer/);
  });
});

  it('a machine entry of another shape is refused the same way', async () => {
    const answer = { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: false, report: {}, text: { out: '', err: '' }, machines: [{ name: 'server', state: 'weird' }], retry: 'x' };
    const result = await signAndApprove(stubApi({ post: { '/approve-distribute': answer } }), context(), row(), PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('failed');
  });

  it('the approval hook receives the security code (the only moment the page can hand it over: the relay purges the random once approved)', async () => {
    const codes: string[] = [];
    const result = await signAndApprove(stubApi(), context(), row(), PASSPHRASE, NOW, { onApproved: (code) => codes.push(code) });
    expect(codes).toEqual([result.finalCode]);
    expect(codes[0]).toMatch(/^\d{5}( \d{5}){4}$/);
  });

  it('the first machine approving itself: no import, no documents, and it says there is nobody to inform', async () => {
    const api = stubApi();
    const self = row({ name: ADMIN_MACHINE.name, uuid: ADMIN_MACHINE.uuid, identityPublicKey: ADMIN_MACHINE.identity.publicKey, code: candidacyCode(ADMIN_MACHINE.identity.publicKey, RANDOM) });
    const result = await signAndApprove(api, context({ others: [] }), self, PASSPHRASE, NOW, {});
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /admin-key', 'POST /candidacies/cand-1/approve']);
    expect((api.sent[1]?.body as { adminImport: unknown }).adminImport).toBeNull();
    expect(result.distribution).toMatchObject({ status: 'none', machines: [], waiting: 0, said: 'No other machine to tell: this is the first machine of the network.' });
  });
});

describe('a machine of the acceptance window of this machine (source "introduction", relay-free.md section 3.1)', () => {
  const intro = (over: Partial<ApproveRow> = {}): ApproveRow => row({ id: 'Zm9vYmFyYmF6cXV4MTIzNA', source: 'introduction', ...over });

  it('is signed with the same flow and posted to the routes of the window: the approval to the introduction route, the documents with the id of the candidate (they ride its session), the same security code as the CLI', async () => {
    const api = stubApi({ post: { '/introduction/candidates/Zm9vYmFyYmF6cXV4MTIzNA/approve': { ok: true, id: 'Zm9vYmFyYmF6cXV4MTIzNA', message: 'laptop approved' } } });
    const result = await signAndApprove(api, context(), intro(), PASSPHRASE, NOW, {});
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /admin-key', 'POST /introduction/candidates/Zm9vYmFyYmF6cXV4MTIzNA/approve', 'POST /approve-distribute']);
    const approve = api.sent[1]?.body as { approval: { v: number }; adminImport: Record<string, unknown> };
    expect(Object.keys(approve).sort()).toEqual(['adminImport', 'approval']);
    expect(approve.approval.v).toBe(2);
    expect(approve.adminImport['candidateUuid']).toBe(CANDIDATE.uuid);
    const distribute = api.sent[2]?.body;
    if (!isRecord(distribute)) {
      throw new Error('/approve-distribute was not posted with a JSON object body');
    }
    expect(Object.keys(distribute).sort()).toEqual(['candidateUuid', 'documents', 'introductionId', 'noticeRecipients']);
    expect(distribute['introductionId']).toBe('Zm9vYmFyYmF6cXV4MTIzNA');
    expect(result.finalCode).toBe(coreFinalCode(CANDIDATE.identity.publicKey, admin.publicKey, RANDOM));
    expect(JSON.stringify(api.sent.slice(1))).not.toContain(PASSPHRASE);
  });

  it('a relay candidacy still goes to the relay route and its documents carry no introductionId', async () => {
    const api = stubApi();
    await signAndApprove(api, context(), row(), PASSPHRASE, NOW, {});
    expect(api.sent.map((s) => s.path)).toEqual(['/admin-key', '/candidacies/cand-1/approve', '/approve-distribute']);
    expect(Object.keys(api.sent[2]?.body as object).sort()).toEqual(['candidateUuid', 'documents', 'noticeRecipients']);
  });

  it('a machine that claims the uuid of THIS machine is refused before the passphrase: the window never admits the admin machine itself, and no import would be sent', async () => {
    const self = intro({ name: ADMIN_MACHINE.name, uuid: ADMIN_MACHINE.uuid, identityPublicKey: ADMIN_MACHINE.identity.publicKey, code: candidacyCode(ADMIN_MACHINE.identity.publicKey, RANDOM) });
    await expect(checkApprovable(self, context({ others: [] }))).rejects.toThrow(/claims the uuid of this machine/);
    const api = stubApi();
    await expect(signAndApprove(api, context({ others: [] }), self, PASSPHRASE, NOW, {})).rejects.toThrow(/claims the uuid of this machine/);
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
  });

  it('the delivery report of a window candidate keeps the retry command and the offline reading of the daemon', async () => {
    const offline = { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: true, report: {}, text: { out: '', err: '[error] laptop: no longer connected' }, machines: [{ uuid: CANDIDATE.uuid, name: 'laptop', state: 'failed', code: 'unreachable', reason: 'its introduction connection ended', next: `run \`machine admin resend ${CANDIDATE.uuid}\`` }], retry: `machine admin resend ${CANDIDATE.uuid}` };
    const result = await signAndApprove(stubApi({ post: { '/approve-distribute': offline } }), context({ others: [] }), intro(), PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('partial');
    expect(result.distribution.retryCommand).toBe(`machine admin resend ${CANDIDATE.uuid}`);
  });
});

describe('recordApprovalCode: the code is kept by the module so it can be read again after the dialog is closed', () => {
  it('posts exactly the uuid, the name and the code (public values), nothing else', async () => {
    const api = stubApi({ post: { '/approval-codes': { ok: true } } });
    await recordApprovalCode(api, { uuid: CANDIDATE.uuid, name: 'laptop' }, '12345 67890 12345 67890 12345');
    expect(api.sent).toEqual([{ method: 'POST', path: '/approval-codes', body: { uuid: CANDIDATE.uuid, name: 'laptop', code: '12345 67890 12345 67890 12345' } }]);
  });

  it('a refusal is loud: it says the code was not kept, that it is still on screen, and why', async () => {
    const api = stubApi({ post: { '/approval-codes': new Error('approval-codes.json is damaged: delete it') } });
    await expect(recordApprovalCode(api, { uuid: CANDIDATE.uuid, name: 'laptop' }, '12345 67890 12345 67890 12345')).rejects.toThrow(/could not be kept.*damaged.*note it now/s);
  });
});


describe('with the signer extension (signOnlyWithExtension ON)', () => {
  resetExtensionRouteAfterEach();

  it('approving goes through the extension: the popup of each operation shows the inputs, the page reads no key file and holds no passphrase, the documents open at their addressees', async () => {
    const fake = await extensionFor(admin);
    const api = stubApi();
    const result = await signAndApprove(api, context(), row(), null, NOW, {});
    // Two operations, two popups (approve, then distribute): the pair secret is derived inside the extension, never asked for.
    expect(fake.received.map((m) => (m as { type: string }).type).filter((t) => t !== 'status')).toEqual(['approve-candidacy', 'distribute']);
    expect(fake.shown.map((s) => s.summary.domain)).toEqual(['approve-candidacy', 'distribute']);
    expect(fake.shown[0]?.summary.text).toContain(result.finalCode);
    expect(fake.shown[1]?.summary.text).toContain(PEER.name);
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /candidacies/cand-1/approve', 'POST /approve-distribute']);
    assertNoPassphraseSent(fake);
    expect(result.finalCode).toBe(coreFinalCode(CANDIDATE.identity.publicKey, admin.publicKey, RANDOM));

    const approve = api.sent[0]?.body as { approval: { sealed: string }; adminImport: { sealedPairSecret: string } };
    expect(openSealed(ADMIN_MACHINE.identity.privateKeyPkcs8, approve.adminImport.sealedPairSecret, importCandidateSealContext(ADMIN_MACHINE.uuid, CANDIDATE.uuid, RANDOM))).toHaveLength(32);
    const distribute = api.sent[1]?.body as { documents: SignedDocument[] };
    const toPeer = distribute.documents.filter((d) => d.body.to === PEER.uuid);
    expect(toPeer).toHaveLength(2);
    expect(toPeer.map((d) => verifyInboxDocument(d, { adminPublicKey: admin.publicKey, selfUuid: PEER.uuid, now: NOW, identityPrivateKeyPkcs8: PEER.identity.privateKeyPkcs8 }).ok)).toEqual([true, true]);
    // No key text on the wire of the page.
    expect(JSON.stringify(api.sent)).not.toContain(Buffer.from(admin.privateKeyPkcs8).toString('base64url'));
  });

  it('a refusal in the first popup: nothing is posted and nothing more is asked', async () => {
    const fake = await extensionFor(admin);
    fake.behavior.popup = 'refuse';
    const api = stubApi();
    await expect(signAndApprove(api, context(), row(), null, NOW, {})).rejects.toThrow(/Nothing was signed/);
    expect(api.sent.filter((s) => s.method === 'POST' && !s.path.startsWith('/audit'))).toEqual([]);
    expect(fake.received.map((m) => (m as { type: string }).type).filter((t) => t !== 'status')).toEqual(['approve-candidacy']);
  });

  it('the checks run before any popup: a candidacy that cannot be approved never reaches the extension', async () => {
    const fake = await extensionFor(admin);
    const api = stubApi();
    await expect(signAndApprove(api, context(), row({ problems: ['its code does not match'] }), null, NOW, {})).rejects.toThrow(/cannot be approved/);
    expect(fake.received).toEqual([]);
  });

  it('a candidate that is the admin machine itself is approved with one popup and no distribution', async () => {
    const fake = await extensionFor(admin);
    const api = stubApi();
    const self = { uuid: CANDIDATE.uuid, name: CANDIDATE.name, identityPublicKey: CANDIDATE.identity.publicKey };
    const result = await signAndApprove(api, context({ adminMachine: self, others: [] }), row(), null, NOW, {});
    expect(fake.shown.map((s) => s.summary.domain)).toEqual(['approve-candidacy']);
    expect(result.distribution.status).toBe('none');
  });

  it('a passphrase handed to the extension route is a bug of the page: loud, nothing sent to the extension', async () => {
    const fake = await extensionFor(admin);
    await expect(signAndApprove(stubApi(), context(), row(), PASSPHRASE, NOW, {})).rejects.toThrow(/passphrase reached the extension route/);
    expect(fake.received).toEqual([]);
  });
});
