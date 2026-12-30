import { encryptAdminKey, generateSigningKeyPair, keyId, signPolicy as coreSignPolicy, nextPolicyBodyMany as coreMany, type PolicyBody, type SignedPolicy } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { adminKeyHolder } from './adminKeyHolder.js';
import { prepareBatch, type AllowApi, type AllowContext } from './allowFlow.js';
import { groupSelection } from './batchAllow.js';
import { defaultTicks, entryAsBatchRow, entryLimits, markDeclined, partlyAllowed, prepareSetAllow, resolveSet, selectionOf, signAndSubmitSet, type AllowSetEntry } from './allowSetFlow.js';
import { recordAuditReport } from './auditReports.testUtil.js';
import { assertNoPassphraseSent, extensionFor, resetExtensionRouteAfterEach } from './signer/extensionRoute.testUtil.js';

// The Allow of a SET of commands without React (allow-set-request.md, slice 3): the entries the owner ticked are signed in ONE policy (one version, one passphrase) in the browser,
// then the set is marked on the machine that holds it. Real crypto for the two tests that sign (each unlock is 600 000 PBKDF2 rounds); everything else is arithmetic.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const SELF = '22222222-2222-4222-8222-222222222222';
const PEER = '11111111-1111-4111-8111-111111111111';
const SET_ID = '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab';

const admin = generateSigningKeyPair();
const ADMIN_KEY_ID = keyId(admin.publicKey);
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));

const signedBase = (version: number, defaults: PolicyBody['defaults'] = []): SignedPolicy =>
  coreSignPolicy({ v: 1, target: SELF, version, baseVersion: version - 1, adminKeyId: ADMIN_KEY_ID, issuedAt: NOW - 60, notBefore: NOW - 60, notAfter: NOW + 86400, defaults, peers: {} }, admin.privateKeyPkcs8);

const context = (over: Partial<AllowContext> = {}): AllowContext => ({ ok: true, target: { uuid: SELF, name: 'desktop' }, toSelf: true, policyMode: 'admin', adminKeyId: ADMIN_KEY_ID, adminPublicKey: admin.publicKey, current: null, source: 'installed on this machine', delivery: 'install', ...over });

const entry = (index: number, text: string, over: Partial<AllowSetEntry> = {}): AllowSetEntry => ({
  index,
  id: `entry-${index}`,
  shell: 'sh',
  text,
  kind: text.includes('<') ? 'typed' : 'exact',
  hintText: over.times !== undefined ? `${over.times} calls` : (over.for ?? 'no hint'),
  status: 'new',
  pickable: true,
  selected: true,
  ...over,
});

const E = [entry(1, 'flow status', { times: 5 }), entry(2, 'flow show <flowId:name> --json', { for: '30d' }), entry(3, 'queue peek', { times: 2, stdin: { format: 'json', maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'] } })];

interface Sent { method: string; path: string; body?: unknown }
function stubApi(answers: { get?: Record<string, unknown>; post?: Record<string, unknown | Error> } = {}): AllowApi & { sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    async elevate() {},
    async get(path: string) {
      sent.push({ method: 'GET', path });
      const a = answers.get?.[path];
      if (a === undefined) {
        throw new Error(`no stub for GET ${path}`);
      }
      return a;
    },
    async post(path: string, body: unknown) {
      if (recordAuditReport(path, body)) {
        return { ok: true };
      }
      sent.push({ method: 'POST', path, body });
      const a = answers.post?.[path] ?? { ok: true, target: { uuid: SELF, name: 'desktop' }, version: 1, delivery: 'installed' };
      if (a instanceof Error) {
        throw a;
      }
      return a;
    },
  };
}

describe('entryLimits: one lifetime per entry, from the hint of the caller or from the owner', () => {
  it('hints: calls give a count, a duration an expiry counted from now, permanent no limit', () => {
    expect(entryLimits(entry(1, 'a', { times: 5 }), { mode: 'hints' }, NOW)).toEqual({ ok: true, limits: { maxCalls: 5 }, source: 'hint' });
    expect(entryLimits(entry(1, 'a', { for: '30d' }), { mode: 'hints' }, NOW)).toEqual({ ok: true, limits: { expiresAt: NOW + 30 * 86400 }, source: 'hint' });
    expect(entryLimits(entry(1, 'a', { for: 'permanent' }), { mode: 'hints' }, NOW)).toEqual({ ok: true, limits: undefined, source: 'hint' });
  });

  it('hints with no hint on an entry: refused with the entry named and the way out, never permanent by default', () => {
    const r = entryLimits(entry(3, 'queue peek'), { mode: 'hints' }, NOW);
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toMatch(/entry 3 \(entry-3: "queue peek"\) carries no lifetime hint/);
    expect((r as { message: string }).message).toMatch(/Same for all/);
  });

  it('chosen: the owner flags win over the hint of every entry', () => {
    expect(entryLimits(entry(1, 'a', { times: 5 }), { mode: 'chosen', flags: { for: '1h' } }, NOW)).toEqual({ ok: true, limits: { expiresAt: NOW + 3600 }, source: 'chosen' });
    expect(entryLimits(entry(1, 'a', { times: 5 }), { mode: 'chosen', flags: {} }, NOW)).toEqual({ ok: true, limits: undefined, source: 'chosen' });
  });

  it('a hint the grammar of the lifetime refuses says so with the entry', () => {
    const r = entryLimits(entry(2, 'a', { for: '400d' }), { mode: 'hints' }, NOW);
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toMatch(/entry 2/);
  });
});

describe('selectionOf', () => {
  it('keeps the ticked entries that can be signed, in the order of the manifest, and counts what is left to decline', () => {
    const entries = [entry(1, 'a'), entry(2, 'b', { status: 'renew' }), entry(3, 'c', { status: 'already-allowed', pickable: false }), entry(4, 'd', { status: 'declined', pickable: false }), entry(5, 'e', { status: 'different' })];
    const pick = selectionOf(entries, new Set([1, 3, 5]));
    expect(pick.picked.map((e) => e.index)).toEqual([1, 5]);
    // 2 was pickable and not ticked: marked declined. 3 is already allowed and 4 declined already: nothing to mark.
    expect(pick.toDecline).toEqual([2]);
  });

  it('a ticked entry that cannot be signed is ignored, never signed', () => {
    const pick = selectionOf([entry(1, 'a', { status: 'refused', pickable: false })], new Set([1]));
    expect(pick.picked).toEqual([]);
  });
});

describe('prepareSetAllow (everything that can be refused without a key)', () => {
  it('signs the ticked entries in ONE policy: version + 1, every entry with its own lifetime and its stdin rule', async () => {
    const prepared = await prepareSetAllow(context({ current: signedBase(3, [{ shell: 'sh', command: 'ls' }]) }), E, { mode: 'hints' }, NOW);
    expect(prepared.body.version).toBe(4);
    expect(prepared.body.baseVersion).toBe(3);
    expect(prepared.added.map((e) => e.command ?? e.template)).toEqual(['flow status', 'flow show <flowId:name> --json', 'queue peek']);
    expect(prepared.added[0]?.limits).toEqual({ maxCalls: 5 });
    expect(prepared.added[1]?.limits).toEqual({ expiresAt: NOW + 30 * 86400 });
    expect(prepared.added[2]?.input).toEqual({ format: 'json', maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'] });
    expect(prepared.fromHint).toBe(3);
    expect(prepared.chosen).toBe(0);
  });

  it('a typed entry is signed as a template, an exact one as a command, whatever the shape of its text', async () => {
    const prepared = await prepareSetAllow(context(), E, { mode: 'hints' }, NOW);
    expect(prepared.added[1]).toMatchObject({ shell: 'sh', template: 'flow show <flowId:name> --json' });
    expect(prepared.added[0]).toMatchObject({ shell: 'sh', command: 'flow status' });
  });

  it('what is signed equals what machine-core signs for the same entries (the webcrypto copy and the CLI agree)', async () => {
    const prepared = await prepareSetAllow(context(), [E[0] as AllowSetEntry], { mode: 'chosen', flags: { times: '7' } }, NOW);
    const core = coreMany(undefined, { target: SELF, adminKeyId: ADMIN_KEY_ID, now: NOW }, [{ shell: 'sh', command: 'flow status', limits: { maxCalls: 7 } }]);
    expect(core.changed && prepared.body).toEqual(core.changed && core.body);
  });

  it('an entry already allowed by the policy is skipped and counted; if all are, nothing is signed and the page says so', async () => {
    const current = signedBase(2, [{ shell: 'sh', command: 'flow status' }]);
    // The same text with the same limits (permanent) is skipped; the same text with other limits is a renewal, not a skip.
    const same = entry(1, 'flow status', { for: 'permanent' });
    const some = await prepareSetAllow(context({ current }), [same, E[2] as AllowSetEntry], { mode: 'hints' }, NOW);
    expect(some.skipped).toBe(1);
    expect(some.added).toHaveLength(1);
    await expect(prepareSetAllow(context({ current }), [same], { mode: 'hints' }, NOW)).rejects.toThrow(/already allowed on "desktop": nothing to sign/);
  });

  it('an expired entry of the same text is pruned and the new one added: the summary counts a renewal and the pruned entry', async () => {
    const current = signedBase(2, [{ shell: 'sh', command: 'flow status', limits: { expiresAt: NOW - 5 } }]);
    const prepared = await prepareSetAllow(context({ current }), [E[0] as AllowSetEntry], { mode: 'hints' }, NOW);
    expect(prepared.prunedExpired + prepared.renewed).toBeGreaterThan(0);
    // One entry in the list after the edit: the expired one is gone, the new one is there (a replacement counts as a renewal, not as an addition).
    expect(prepared.added.length + prepared.renewed).toBe(1);
    expect(prepared.body.defaults).toHaveLength(1);
    expect(prepared.body.defaults[0]?.limits).toEqual({ maxCalls: 5 });
  });

  it('refuses before any key a base the pinned admin key did not sign (a base a backend wrote is never edited)', async () => {
    const other = generateSigningKeyPair();
    const forged = coreSignPolicy({ v: 1, target: SELF, version: 3, baseVersion: 2, adminKeyId: ADMIN_KEY_ID, issuedAt: NOW, notBefore: NOW, notAfter: NOW + 100, defaults: [{ shell: 'sh', command: 'evil' }], peers: {} }, other.privateKeyPkcs8);
    await expect(prepareSetAllow(context({ current: forged }), E, { mode: 'hints' }, NOW)).rejects.toThrow(/not signed by the admin key pinned/);
  });

  it('refuses the whole batch when one text cannot be signed: nothing for the others either, and the entry is named', async () => {
    await expect(prepareSetAllow(context(), [E[0] as AllowSetEntry, entry(2, 'git <name>', { kind: 'typed', times: 1 })], { mode: 'hints' }, NOW)).rejects.toThrow(/entry 2/);
  });

  it('refuses with the entry named when hints are chosen and one ticked entry has none', async () => {
    await expect(prepareSetAllow(context(), [entry(1, 'a'), E[0] as AllowSetEntry], { mode: 'hints' }, NOW)).rejects.toThrow(/entry 1 .*no lifetime hint/);
  });

  it('nothing ticked is refused with the way out', async () => {
    await expect(prepareSetAllow(context(), [], { mode: 'hints' }, NOW)).rejects.toThrow(/tick at least one entry/);
  });

  it('a policy over the sealed size cap is refused with the numbers BEFORE the passphrase, never trimmed', async () => {
    const big = Array.from({ length: 120 }, (_, i) => ({ shell: 'sh' as const, command: `echo ${i} ${'x'.repeat(480)}` }));
    const current = signedBase(2, big);
    await expect(prepareSetAllow(context({ current }), [E[0] as AllowSetEntry], { mode: 'hints' }, NOW)).rejects.toThrow(/KiB|bytes/);
  });

  it('warns from 80 percent of the cap and says nothing below', async () => {
    const small = await prepareSetAllow(context(), E, { mode: 'hints' }, NOW);
    expect(small.sizeWarning).toBeUndefined();
    expect(small.sizeLine).toMatch(/policy size: [\d.]+ of 64 KiB/);
  });
});

describe('signAndSubmitSet: one unlock, one signature, the post, then the mark', () => {
  it('signs ONE policy with the passphrase, posts only signed documents, and marks the entries that were not ticked as declined', async () => {
    const api = stubApi({ get: { '/admin-key': { file: keyFile } }, post: { '/allow-sets/resolve': { ok: true, id: SET_ID, name: 'task remote', state: 'partial', declined: [4] } } });
    let signedAt = 0;
    const out = await signAndSubmitSet(api, context(), { setId: SET_ID, machineRef: 'self', picked: E, toDecline: [4], lifetime: { mode: 'hints' } }, PASSPHRASE, NOW, () => {
      signedAt = api.sent.length;
    });
    adminKeyHolder.reset();
    // The key is read, the policy goes to /allow, then the mark goes to /allow-sets/resolve: in that order, and the signature comes before the first post.
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /admin-key', 'POST /allow', 'POST /allow-sets/resolve']);
    expect(signedAt).toBe(1);
    const posted = api.sent[1]?.body as { policy: SignedPolicy };
    expect(posted.policy.body.version).toBe(1);
    expect(posted.policy.body.defaults).toHaveLength(3);
    expect(JSON.stringify(api.sent)).not.toContain(PASSPHRASE);
    expect(api.sent[2]?.body).toEqual({ id: SET_ID, declined: [4] });
    expect(out.result.version).toBe(1);
    expect(out.mark).toEqual({ status: 'marked', declined: [4] });
  }, 60_000);

  it('a mark that fails AFTER the signature does not undo it: the outcome says the policy is signed and gives the fix', async () => {
    const failure = Object.assign(new Error('the set "task remote" already ended: withdrawn'), { status: 409, kind: 'set-closed' });
    const api = stubApi({ get: { '/admin-key': { file: keyFile } }, post: { '/allow-sets/resolve': failure } });
    const out = await signAndSubmitSet(api, context(), { setId: SET_ID, machineRef: PEER, picked: [E[0] as AllowSetEntry], toDecline: [2], lifetime: { mode: 'chosen', flags: { times: '1' } } }, PASSPHRASE, NOW);
    adminKeyHolder.reset();
    expect(out.result.version).toBe(1);
    expect(out.mark.status).toBe('failed');
    expect((out.mark as { message: string }).message).toMatch(/already ended: withdrawn/);
    expect((out.mark as { message: string }).message).toMatch(/policy is signed/);
    // For another machine the mark names it.
    expect(api.sent.find((s) => s.path === '/allow-sets/resolve')?.body).toEqual({ id: SET_ID, machine: PEER, declined: [2] });
  }, 60_000);

  it('a wrong passphrase signs nothing and posts nothing', async () => {
    const api = stubApi({ get: { '/admin-key': { file: keyFile } } });
    await expect(signAndSubmitSet(api, context(), { setId: SET_ID, machineRef: 'self', picked: E, toDecline: [], lifetime: { mode: 'hints' } }, 'not the passphrase', NOW)).rejects.toThrow();
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
  }, 60_000);

  it('with nothing left to decline no resolve is sent at all', async () => {
    const api = stubApi({ get: { '/admin-key': { file: keyFile } } });
    const out = await signAndSubmitSet(api, context(), { setId: SET_ID, machineRef: 'self', picked: [E[0] as AllowSetEntry], toDecline: [], lifetime: { mode: 'hints' } }, PASSPHRASE, NOW);
    adminKeyHolder.reset();
    expect(out.mark).toEqual({ status: 'none' });
    expect(api.sent.some((s) => s.path === '/allow-sets/resolve')).toBe(false);
  }, 60_000);
});

describe('resolveSet and markDeclined (restricting: no signature, only the PIN)', () => {
  it('Deny asks the PIN first, posts the id (and the machine for another one) with the reason, and nothing else', async () => {
    const api = stubApi({ post: { '/allow-sets/resolve': { ok: true, id: SET_ID, name: 'task remote', state: 'denied', declined: [] } } });
    let pins = 0;
    api.elevate = async () => {
      pins += 1;
    };
    const answer = await resolveSet(api, { id: SET_ID, machineRef: PEER, deny: true, reason: 'not this tool' });
    expect(pins).toBe(1);
    expect(api.sent).toEqual([{ method: 'POST', path: '/allow-sets/resolve', body: { id: SET_ID, machine: PEER, deny: true, reason: 'not this tool' } }]);
    expect(answer.state).toBe('denied');
  });

  it('this machine sends no "machine" field', async () => {
    const api = stubApi({ post: { '/allow-sets/resolve': { ok: true, id: SET_ID, name: 'x', state: 'denied', declined: [] } } });
    await resolveSet(api, { id: SET_ID, machineRef: 'self', deny: true });
    expect(api.sent[0]?.body).toEqual({ id: SET_ID, deny: true });
  });

  it('an answer that is not an acknowledgement is refused with the fix, never read as success', async () => {
    const api = stubApi({ post: { '/allow-sets/resolve': { nope: 1 } } });
    await expect(resolveSet(api, { id: SET_ID, machineRef: 'self', deny: true })).rejects.toThrow(/unexpected answer.*update the machine module/s);
  });

  it('markDeclined turns a failure into an outcome that names the cause (the policy was signed before)', async () => {
    const api = stubApi({ post: { '/allow-sets/resolve': new Error('this machine is not one of its notice recipients') } });
    const out = await markDeclined(api, { id: SET_ID, machineRef: PEER, declined: [3] });
    expect(out).toMatchObject({ status: 'failed' });
    expect((out as { message: string }).message).toMatch(/notice recipients/);
    expect((out as { message: string }).message).toMatch(/policy is signed/);
  });
});

describe('a set inside a batch Allow (the unified table of the Requests page)', () => {
  const set = { id: SET_ID, name: 'task remote', peer: PEER, peerText: 'laptop', digest: 'abc', secondsLeft: 100, machine: { uuid: SELF, name: 'desktop' }, lookNote: '', entries: [] as AllowSetEntry[] };

  it('the default ticks are the entries the page proposes: new ones only (already allowed, a different shell, a renewal, declined and refused are not)', () => {
    const entries = [entry(1, 'a'), entry(2, 'b', { status: 'renew', selected: false }), entry(3, 'c', { status: 'different', selected: false }), entry(4, 'd', { status: 'already-allowed', pickable: false, selected: false }), entry(5, 'e', { status: 'declined', pickable: false, selected: false })];
    expect([...defaultTicks({ ...set, entries })]).toEqual([1]);
  });

  it('an entry is a row of the batch: its text, its shell, typed when it is a template, its stdin rule, the machine that holds the set', () => {
    const typed = entry(2, 'flow show <flowId:name> --json');
    const row = entryAsBatchRow({ ...set, entries: [typed] }, typed);
    expect(row).toMatchObject({ id: `${SET_ID}#2`, machine: { uuid: SELF }, shell: 'sh', command: 'flow show <flowId:name> --json', typed: true });
    const withStdin = entryAsBatchRow(set, E[2] as AllowSetEntry);
    expect(withStdin.input).toEqual((E[2] as AllowSetEntry).stdin);
    expect(entryAsBatchRow(set, entry(1, 'flow status')).typed).toBeUndefined();
  });
});


describe('MACH-174 D2: a set for ANOTHER machine is built on the base read from it, after the unlock and before the policy is signed', () => {
  const peerBase = (version: number, defaults: PolicyBody['defaults'] = []): SignedPolicy =>
    coreSignPolicy({ v: 1, target: PEER, version, baseVersion: version - 1, adminKeyId: ADMIN_KEY_ID, issuedAt: NOW - 60, notBefore: NOW - 60, notAfter: NOW + 86400, defaults, peers: {} }, admin.privateKeyPkcs8);
  const other = (over: Partial<AllowContext> = {}) => context({ target: { uuid: PEER, name: 'laptop' }, toSelf: false, delivery: 'install', source: 'the last one signed here', noticeRecipients: { selfUuid: SELF, current: null }, ...over });
  const input = { setId: SET_ID, machineRef: PEER, picked: [E[0] as AllowSetEntry], toDecline: [] as number[], lifetime: { mode: 'hints' } as const };

  it('reads first (key file, read, policy), builds on the version it read, and carries the note to the result', async () => {
    const read = { ok: true, read: true, target: { uuid: PEER, name: 'laptop' }, version: 6, highestSeen: 6, current: peerBase(6), notes: ['the copy held here (version 2) was replaced by the one read (version 6)'], cache: { change: 'replaced' } };
    const api = stubApi({ get: { '/admin-key': { file: keyFile } }, post: { '/policy-read': read, '/allow': { ok: true, target: { uuid: PEER, name: 'laptop' }, version: 7, delivery: 'direct' } } });
    const out = await signAndSubmitSet(api, other({ current: peerBase(2) }), input, PASSPHRASE, NOW);
    adminKeyHolder.reset();
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /admin-key', 'POST /policy-read', 'POST /allow']);
    expect((api.sent[2]?.body as { policy: SignedPolicy }).policy.body).toMatchObject({ version: 7, baseVersion: 6 });
    expect(out.result.readNotes).toEqual(['the copy held here (version 2) was replaced by the one read (version 6)']);
  }, 60_000);

  it('an unreachable target: the choice is the error, nothing is posted to /allow, and the passphrase did not leave', async () => {
    const unreachable = { ok: true, read: false, target: { uuid: PEER, name: 'laptop' }, reason: 'unreachable', message: 'laptop cannot be reached', fix: 'start laptop and reload', notes: [], copy: { version: 2, current: peerBase(2) } };
    const api = stubApi({ get: { '/admin-key': { file: keyFile } }, post: { '/policy-read': unreachable } });
    const error = await signAndSubmitSet(api, other({ current: peerBase(2) }), input, PASSPHRASE, NOW).catch((e: unknown) => e);
    adminKeyHolder.reset();
    expect(error).toMatchObject({ name: 'ReadUnavailableError', canSignOnCopy: true });
    expect(api.sent.filter((s) => s.method === 'POST').map((s) => s.path)).toEqual(['/policy-read']);
    expect(JSON.stringify(api.sent)).not.toContain(PASSPHRASE);
  }, 60_000);
});

describe('signAndSubmitSet with the signer extension (signOnlyWithExtension ON)', () => {
  resetExtensionRouteAfterEach();

  it('the ticked entries are ONE policy: one popup click, the key file is never read, the mark still follows the post', async () => {
    const fake = await extensionFor(admin);
    const api = stubApi({ post: { '/allow-sets/resolve': { ok: true, id: SET_ID, name: 'task remote', state: 'partial', declined: [4] } } });
    await signAndSubmitSet(api, context(), { setId: SET_ID, machineRef: 'self', picked: E, toDecline: [4], lifetime: { mode: 'hints' } }, null, NOW);
    expect(fake.shown).toHaveLength(1);
    expect(fake.received.flatMap((m) => (m as { items?: Array<{ kind: string; domain?: string }> }).items ?? []).filter((i) => i.kind === 'sign').map((i) => i.domain)).toEqual(['machine/policy/v1']);
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /allow', 'POST /allow-sets/resolve']);
    assertNoPassphraseSent(fake);
  });
});

describe('a message to an actor (MACH-331)', () => {
  const ACTORS = [{ name: 'task', command: ['/usr/bin/task'] }];
  const withActors = (): SignedPolicy =>
    coreSignPolicy({ v: 1, target: SELF, version: 3, baseVersion: 2, adminKeyId: ADMIN_KEY_ID, issuedAt: NOW - 60, notBefore: NOW - 60, notAfter: NOW + 86400, defaults: [], peers: {}, actors: ACTORS }, admin.privateKeyPkcs8);
  const message = entry(1, 'task sync', { for: 'permanent', actor: 'task' });
  const set = { id: SET_ID, name: 'task remote', peer: PEER, peerText: 'laptop', digest: 'abc', secondsLeft: 100, machine: { uuid: SELF, name: 'desktop' }, lookNote: '', entries: [message] };

  it('the set is signed with the actor on the entry and keeps the signed definitions', async () => {
    const prepared = await prepareSetAllow(context({ current: withActors() }), [message], { mode: 'hints' }, NOW);
    expect(prepared.added).toEqual([{ shell: 'sh', command: 'task sync', actor: 'task' }]);
    expect(prepared.body.actors).toEqual(ACTORS);
  });

  it('through the batch dialog: the row, the group and the signed body carry the actor', async () => {
    const row = entryAsBatchRow(set, message);
    expect(row.actor).toBe('task');
    const groups = groupSelection([row, { ...row, id: 'other', actor: undefined }]);
    // The same text as a command is another entry: it is never merged with the message (the signature then refuses the pair loudly).
    expect(groups[0]?.entries.map((e) => e.actor)).toEqual(['task', undefined]);
    const [only] = groupSelection([row]);
    const [built] = await prepareBatch([{ context: context({ current: withActors() }), entries: only?.entries ?? [] }], {}, NOW);
    expect(built?.body?.defaults).toEqual([{ shell: 'sh', command: 'task sync', actor: 'task' }]);
    expect(built?.body?.actors).toEqual(ACTORS);
  });
});

describe('partlyAllowed: the life word of a set some of whose entries are already in force', () => {
  it('counts the entries already allowed out of all of them', () => {
    expect(partlyAllowed([entry(1, 'a', { status: 'already-allowed' }), entry(2, 'b', { status: 'new' }), entry(3, 'c', { status: 'renew' })])).toEqual({ done: 1, of: 3 });
  });
  it('none allowed, or everything allowed: not partly (the plain Waiting word, or the row is gone)', () => {
    expect(partlyAllowed([entry(1, 'a'), entry(2, 'b')])).toBeUndefined();
    expect(partlyAllowed([entry(1, 'a', { status: 'already-allowed' })])).toBeUndefined();
  });
});
