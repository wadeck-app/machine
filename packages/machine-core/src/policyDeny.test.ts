import { describe, expect, it } from 'vitest';
import { buildDocument, MAX_DOCUMENT_BYTES, documentId } from './document.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import {
  MAX_DENY_ENTRIES,
  MAX_DENY_REASON,
  POLICY_MAX_VERSION,
  applyPolicy,
  assertPolicyBody,
  authorize,
  matchDeny,
  policyBodyVersion,
  signPolicy,
  type DenyEntry,
  type PolicyBody,
  type PolicyEntry,
} from './policy.js';
import { nextDenyBody, nextPolicyBody, nextPolicyBodyMany, nextPolicyBodyRemoveMany, nextPolicyBodyRenewMany } from './policyEdit.js';
import { checkPolicySize, sealedSizeEstimate, SIZE_WARNING_PERCENT } from './policyBudget.js';

// Deny list (deny-list.md, decision 128, T-80), stage 1: the signed body v4, its strict reading, the matcher, the editors, the size helpers.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY, now: NOW };

const exact = (shell: PolicyEntry['shell'], command: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell, command, ...(limits ? { limits } : {}) });
const typed = (shell: PolicyEntry['shell'], template: string): PolicyEntry => ({ shell, template });
const blockExact = (shell: DenyEntry['shell'], command: string, reason?: string): DenyEntry => ({ shell, command, ...(reason === undefined ? {} : { reason }) });
const blockTyped = (shell: DenyEntry['shell'], template: string, reason?: string): DenyEntry => ({ shell, template, ...(reason === undefined ? {} : { reason }) });

const body = (defaults: PolicyEntry[], deny: DenyEntry[] | undefined, over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: deny === undefined || deny.length === 0 ? 1 : 4,
  target: TARGET,
  version: 3,
  baseVersion: 2,
  adminKeyId: KEY,
  issuedAt: NOW,
  notBefore: NOW - 60,
  notAfter: NOW + 3600,
  defaults,
  peers: {},
  ...(deny === undefined ? {} : { deny }),
  ...over,
});

const ask = (b: PolicyBody, shell: PolicyEntry['shell'], command: string, peer = PEER, usage: (k: string) => number = () => 0, mode: 'admin' | 'local' = 'admin') =>
  authorize(b, peer, { shell, command }, NOW, usage, mode, 'box', 'posix');

describe('deny: the format of the body (DL-3, DL-4, DL-5, DL-13, section 2)', () => {
  it('constants: 50 entries, reason of 120 characters, this build reads up to version 7', () => {
    expect(MAX_DENY_ENTRIES).toBe(50);
    expect(MAX_DENY_REASON).toBe(120);
    expect(POLICY_MAX_VERSION).toBe(7);
  });

  it('reads a v4 body with exact and typed deny entries, with and without a reason', () => {
    const b = body([exact('sh', 'uptime')], [blockExact('sh', 'rm -rf /tmp/x', 'never'), blockTyped('sh', 'kill <pid:int(1,99999)>'), blockExact('bash', 'reboot')]);
    expect(() => assertPolicyBody(b)).not.toThrow();
  });

  it('policyBodyVersion: 4 iff deny is non-empty, else the lowest of 1 to 3 as before', () => {
    expect(policyBodyVersion([[exact('sh', 'a')]], [blockExact('sh', 'b')])).toBe(4);
    expect(policyBodyVersion([[exact('sh', 'a')]], [])).toBe(1);
    expect(policyBodyVersion([[exact('sh', 'a')]], undefined)).toBe(1);
    expect(policyBodyVersion([[typed('sh', 'ls <n:int(1,5)>')]], [])).toBe(2);
    expect(policyBodyVersion([[exact('sh', 'a')]])).toBe(1);
  });

  it('an older reader (readsUpTo 3, this build before the deny list) refuses a deny body: fail closed on the document', () => {
    const b = body([exact('sh', 'uptime')], [blockExact('sh', 'reboot')]);
    expect(() => assertPolicyBody(b, { readsUpTo: 3 })).toThrow(/unknown field "deny"/);
    expect(() => assertPolicyBody(body([exact('sh', 'uptime')], undefined), { readsUpTo: 3 })).not.toThrow();
  });

  it('a reader that knows the field but not version 4 says to update', () => {
    const b = body([exact('sh', 'uptime')], [blockExact('sh', 'reboot')]);
    expect(() => assertPolicyBody(b, { readsUpTo: 3 })).toThrow();
    // v 5 is refused with the update hint
    expect(() => assertPolicyBody({ ...b, v: 8 })).toThrow(/unsupported version 8.*machine cli update/);
  });

  it('applyPolicy of this build accepts a signed deny document (the refusal by an old reader is the assertPolicyBody test above)', () => {
    const admin = generateSigningKeyPair();
    const b = body([exact('sh', 'uptime')], [blockExact('sh', 'reboot')], { adminKeyId: keyId(admin.publicKey), baseVersion: 0, version: 1 });
    const signed = signPolicy(b, admin.privateKeyPkcs8);
    expect(applyPolicy({ version: 0, highestSeen: 0 }, signed, { adminPublicKey: admin.publicKey, now: NOW, targetUuid: TARGET })).toMatchObject({ ok: true });
  });

  it('refuses 51 entries, naming the limit and the fix', () => {
    const many = Array.from({ length: 51 }, (_, i) => blockExact('sh', `cmd ${i}`));
    expect(() => assertPolicyBody(body([], many))).toThrow(/deny.*51.*50.*remove/s);
    const fifty = Array.from({ length: 50 }, (_, i) => blockExact('sh', `cmd ${i}`));
    expect(() => assertPolicyBody(body([], fifty))).not.toThrow();
  });

  it('refuses a duplicate (same shell and canonical text, a typed label does not make it different)', () => {
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'reboot'), blockExact('sh', 'reboot', 'again')]))).toThrow(/duplicate entry in deny/);
    expect(() => assertPolicyBody(body([], [blockTyped('sh', 'kill <a:int(1,9)>'), blockTyped('sh', 'kill <b:int(1,9)>')]))).toThrow(/duplicate entry in deny/);
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'reboot'), blockExact('bash', 'reboot')]))).not.toThrow();
  });

  it('reason: 120 characters pass, 121 are refused, non-ASCII, empty, control and non-string are refused', () => {
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'reboot', 'a'.repeat(120))]))).not.toThrow();
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'reboot', 'a'.repeat(121))]))).toThrow(/reason.*121.*120/);
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'reboot', 'café')]))).toThrow(/reason.*printable ASCII/);
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'reboot', '')]))).toThrow(/reason.*empty|reason.*1 to 120/);
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'reboot', 'a\nb')]))).toThrow(/reason.*printable ASCII/);
    expect(() => assertPolicyBody(body([], [{ shell: 'sh', command: 'reboot', reason: 5 } as unknown as DenyEntry]))).toThrow(/reason.*string/);
  });

  it('refuses limits and input on a deny entry: a clock must not widen, a payload is never read (DL-4, DL-5)', () => {
    expect(() => assertPolicyBody(body([], [{ shell: 'sh', command: 'reboot', limits: { maxCalls: 1 } } as unknown as DenyEntry]))).toThrow(/limits.*deny.*(never expires|no limits)/s);
    expect(() => assertPolicyBody(body([], [{ shell: 'sh', command: 'reboot', input: { format: 'json', maxBytes: 1, chars: ['letters'] } } as unknown as DenyEntry]))).toThrow(/input.*deny/s);
  });

  it('refuses an unknown key, a bad shell, both or none of command and template, an exact text with a placeholder, an unparsable template', () => {
    expect(() => assertPolicyBody(body([], [{ shell: 'sh', command: 'reboot', extra: 1 } as unknown as DenyEntry]))).toThrow(/unknown field "extra".*deny/s);
    expect(() => assertPolicyBody(body([], [{ shell: 'zsh', command: 'reboot' } as unknown as DenyEntry]))).toThrow(/shell must be one of/);
    expect(() => assertPolicyBody(body([], [{ shell: 'sh', command: 'a', template: 'b' } as unknown as DenyEntry]))).toThrow(/exactly one of command/);
    expect(() => assertPolicyBody(body([], [{ shell: 'sh' } as unknown as DenyEntry]))).toThrow(/exactly one of command/);
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'ls <n:int(1,5)>')]))).toThrow(/placeholder/);
    expect(() => assertPolicyBody(body([], [blockTyped('sh', 'ls <n:nope>')]))).toThrow(/template/);
    expect(() => assertPolicyBody(body([], [blockExact('sh', 'café')]))).toThrow(/printable ASCII/);
    expect(() => assertPolicyBody(body([], [null as unknown as DenyEntry]))).toThrow(/deny must be/s);
  });

  it('refuses deny that is not a list, an empty list (omit it), and deny in a body of version below 4, each with its fix', () => {
    expect(() => assertPolicyBody({ ...body([], undefined), deny: {} })).toThrow(/deny must be a list/);
    expect(() => assertPolicyBody(body([], [], { v: 4, deny: [] }))).toThrow(/deny.*omit/);
    expect(() => assertPolicyBody(body([exact('sh', 'a')], [blockExact('sh', 'reboot')], { v: 3 }))).toThrow(/deny.*version 3.*version 4/s);
    expect(() => assertPolicyBody({ ...body([], undefined), deny: undefined })).toThrow(/deny.*omitted, not undefined/);
  });

  it('refuses a version 4 body without any deny entry: the canonical form is the lowest version', () => {
    expect(() => assertPolicyBody(body([exact('sh', 'a')], undefined, { v: 4 }))).toThrow(/version 4.*deny/s);
  });

  it('a version 1 or 2 or 3 body without deny still reads (nothing changes for a network that never blocks)', () => {
    expect(() => assertPolicyBody(body([exact('sh', 'a')], undefined, { v: 1 }))).not.toThrow();
    expect(() => assertPolicyBody(body([typed('sh', 'ls <n:int(1,5)>')], undefined, { v: 2 }))).not.toThrow();
  });

  it('a v4 body keeps every other feature of v1 to v3 (typed, input, renewals)', () => {
    const b = body([typed('sh', 'ls <n:int(1,5)>'), { shell: 'sh', command: 'cat', input: { format: 'json', maxBytes: 100, chars: ['letters', 'digits', 'space', 'json'] } } as PolicyEntry], [blockExact('sh', 'reboot')]);
    expect(() => assertPolicyBody(b)).not.toThrow();
  });
});

describe('deny: matching (DL-6, section 1, step 2 before step 3)', () => {
  it('matchDeny returns the first matching entry with its 1-based index; none when nothing matches', () => {
    const b = body([], [blockExact('sh', 'a'), blockExact('sh', 'reboot', 'no'), blockTyped('sh', 'kill <p:int(1,9)>')]);
    expect(matchDeny(b, { shell: 'sh', command: 'reboot' }, 'posix')).toEqual({ index: 2, entry: blockExact('sh', 'reboot', 'no') });
    expect(matchDeny(b, { shell: 'sh', command: 'kill 5' }, 'posix')?.index).toBe(3);
    expect(matchDeny(b, { shell: 'sh', command: 'kill 50' }, 'posix')).toBeUndefined();
    expect(matchDeny(b, { shell: 'sh', command: 'rebootx' }, 'posix')).toBeUndefined();
    expect(matchDeny(body([], undefined), { shell: 'sh', command: 'reboot' }, 'posix')).toBeUndefined();
  });

  it('a deny of shell sh does not block bash', () => {
    const b = body([exact('bash', 'reboot')], [blockExact('sh', 'reboot')]);
    expect(matchDeny(b, { shell: 'bash', command: 'reboot' }, 'posix')).toBeUndefined();
    expect(ask(b, 'bash', 'reboot').allowed).toBe(true);
  });

  it('a deny beats a matching exact allow, a typed allow and an unlimited allow; no counter is read', () => {
    const b = body([exact('sh', 'reboot'), typed('sh', 'kill <p:int(1,99)>'), exact('sh', 'halt', { maxCalls: 5 })], [blockExact('sh', 'reboot', 'maintenance'), blockExact('sh', 'kill 7'), blockExact('sh', 'halt')]);
    let reads = 0;
    const usage = (): number => {
      reads += 1;
      return 0;
    };
    for (const cmd of ['reboot', 'kill 7', 'halt']) {
      const d = ask(b, 'sh', cmd, PEER, usage);
      expect(d).toMatchObject({ allowed: false, reason: 'deny-listed' });
    }
    expect(reads).toBe(0);
    // an allow that is not denied still works
    expect(ask(b, 'sh', 'kill 8').allowed).toBe(true);
  });

  it('a deny beats an allow of the own list of a peer: an own list does not escape the machine-wide deny', () => {
    const b = body([exact('sh', 'uptime')], [blockExact('sh', 'reboot')], { peers: { [PEER]: [exact('sh', 'reboot'), exact('sh', 'uptime')] } });
    expect(ask(b, 'sh', 'reboot', PEER)).toMatchObject({ allowed: false, reason: 'deny-listed' });
    expect(ask(b, 'sh', 'reboot', '33333333-3333-4333-8333-333333333333')).toMatchObject({ allowed: false, reason: 'deny-listed' });
    expect(ask(b, 'sh', 'uptime', PEER).allowed).toBe(true);
  });

  it('a deny refuses even a command that no allow entry lists (it is not not-listed): never held', () => {
    const b = body([], [blockExact('sh', 'reboot')]);
    expect(ask(b, 'sh', 'reboot')).toMatchObject({ allowed: false, reason: 'deny-listed' });
  });

  it('an invalid request is still invalid-request (step 1 before step 2)', () => {
    const b = body([], [blockExact('sh', 'reboot')]);
    expect(ask(b, 'sh', '')).toMatchObject({ allowed: false, reason: 'invalid-request' });
    expect(ask(b, 'sh', 'café')).toMatchObject({ allowed: false, reason: 'invalid-request' });
  });

  it('the first matching entry is reported when several match (exact, then typed)', () => {
    const b = body([], [blockTyped('sh', 'kill <p:int(1,99)>', 'typed'), blockExact('sh', 'kill 7', 'exact')]);
    const d = ask(b, 'sh', 'kill 7');
    expect(d).toMatchObject({ allowed: false, reason: 'deny-listed', deny: { index: 1, entry: 'kill <p:int(1,99)>', typed: true, reason: 'typed' } });
  });

  it('typed deny: matches by the whitelist; a value outside the whitelist is NOT blocked (documented), and a narrower type leaves values uncovered', () => {
    const b = body([typed('sh', 'kill <p:int(1,99999)>')], [blockTyped('sh', 'kill <p:int(1,10)>')]);
    expect(ask(b, 'sh', 'kill 5')).toMatchObject({ allowed: false, reason: 'deny-listed' });
    // outside the deny whitelist: the allow still decides
    expect(ask(b, 'sh', 'kill 11').allowed).toBe(true);
  });

  it('the message names the entry as signed, the reason, the shell and the command, and the fix of the mode (DL-12)', () => {
    const b = body([exact('sh', 'reboot')], [blockExact('sh', 'reboot', 'maintenance window')]);
    const admin = ask(b, 'sh', 'reboot', PEER, () => 0, 'admin');
    expect(admin).toMatchObject({ allowed: false, reason: 'deny-listed', deny: { index: 1, entry: 'reboot', typed: false, reason: 'maintenance window' } });
    if (admin.allowed || admin.reason !== 'deny-listed') {
      throw new Error('expected deny-listed');
    }
    expect(admin.message).toContain('sh "reboot"');
    expect(admin.message).toContain('deny list');
    expect(admin.message).toContain('entry: reboot');
    expect(admin.message).toContain('reason: maintenance window');
    expect(admin.message).toMatch(/admin/);
    expect(admin.message).toMatch(/remove the block/i);
    const local = ask(b, 'sh', 'reboot', PEER, () => 0, 'local');
    if (local.allowed || local.reason !== 'deny-listed') {
      throw new Error('expected deny-listed');
    }
    expect(local.message).toMatch(/machine policy block/);
    expect(local.message).not.toMatch(/machine admin block/);
  });

  it('without a reason the message has no reason part', () => {
    const d = ask(body([], [blockExact('sh', 'reboot')]), 'sh', 'reboot');
    if (d.allowed || d.reason !== 'deny-listed') {
      throw new Error('expected deny-listed');
    }
    expect(d.message).not.toMatch(/reason:/);
    expect(d.deny.reason).toBeUndefined();
  });
});

describe('deny: signing an allow of a denied command is refused (DL-7)', () => {
  const current = (): PolicyBody => body([exact('sh', 'uptime')], [blockExact('sh', 'reboot', 'maintenance'), blockTyped('sh', 'kill <p:int(1,10)>')]);

  it('an exact allow of an exact deny: refused naming the entry number, the text and the reason', () => {
    expect(() => nextPolicyBody(current(), ctx, { kind: 'allow', entry: exact('sh', 'reboot') })).toThrow(/sh "reboot" is blocked.*deny entry #1.*maintenance.*remove the block first/s);
  });

  it('an exact allow matched by a typed deny is refused', () => {
    expect(() => nextPolicyBody(current(), ctx, { kind: 'allow', entry: exact('sh', 'kill 3') })).toThrow(/deny entry #2/);
  });

  it('a typed allow whose accepted examples hit a deny is refused (a sample, not a proof)', () => {
    expect(() => nextPolicyBody(current(), ctx, { kind: 'allow', entry: typed('sh', 'kill <p:int(1,10)>') })).toThrow(/deny entry #2/);
  });

  it('an allow for a peer, a renewal and the batch allow are refused too', () => {
    expect(() => nextPolicyBody(current(), ctx, { kind: 'allow', entry: exact('sh', 'reboot'), peer: PEER })).toThrow(/deny entry #1/);
    expect(() => nextPolicyBody(current(), ctx, { kind: 'allow', entry: exact('sh', 'reboot'), renew: true })).toThrow(/deny entry #1/);
    expect(() => nextPolicyBodyMany(current(), ctx, [exact('sh', 'df'), exact('sh', 'reboot')])).toThrow(/deny entry #1/);
  });

  it('the same text under another shell is allowed (the deny is per shell)', () => {
    const r = nextPolicyBody(current(), ctx, { kind: 'allow', entry: exact('bash', 'reboot') });
    expect(r.changed).toBe(true);
  });

  it('an allow that is not denied is built and keeps the deny list', () => {
    const r = nextPolicyBody(current(), ctx, { kind: 'allow', entry: exact('sh', 'df') });
    expect(r.changed && r.body.deny).toEqual(current().deny);
  });

  it('renew-many of an entry that a deny now blocks is refused', () => {
    const b = body([exact('sh', 'reboot', { maxCalls: 1 })], [blockExact('sh', 'reboot')]);
    expect(() => nextPolicyBodyRenewMany(b, ctx, [{ index: 1, shell: 'sh', text: 'reboot' }], { maxCalls: 2 })).toThrow(/deny entry #1/);
  });
});

describe('deny: every body constructor keeps the deny list (DL-10)', () => {
  const deny = [blockExact('sh', 'reboot', 'r'), blockTyped('bash', 'kill <p:int(1,9)>')];
  const base = (): PolicyBody =>
    body([exact('sh', 'uptime'), exact('sh', 'df', { maxCalls: 1 }), exact('sh', 'free')], deny, {
      peers: { [PEER]: [exact('sh', 'uptime'), exact('sh', 'ps')] },
    });

  const edits: Array<[string, (b: PolicyBody) => PolicyBody]> = [
    ['allow default', (b) => (nextPolicyBody(b, ctx, { kind: 'allow', entry: exact('sh', 'date') }) as { body: PolicyBody }).body],
    ['allow typed (raises the version to at least the deny one)', (b) => (nextPolicyBody(b, ctx, { kind: 'allow', entry: typed('sh', 'ls <n:int(1,5)>') }) as { body: PolicyBody }).body],
    ['allow for a peer', (b) => (nextPolicyBody(b, ctx, { kind: 'allow', entry: exact('sh', 'date'), peer: PEER }) as { body: PolicyBody }).body],
    ['allow for a peer without own list', (b) => (nextPolicyBody(b, ctx, { kind: 'allow', entry: exact('sh', 'date'), peer: '44444444-4444-4444-8444-444444444444' }) as { body: PolicyBody }).body],
    ['renew (limits changed)', (b) => (nextPolicyBody(b, ctx, { kind: 'allow', entry: exact('sh', 'df', { maxCalls: 9 }), renew: true }) as { body: PolicyBody }).body],
    ['allow with new limits', (b) => (nextPolicyBody(b, ctx, { kind: 'allow', entry: exact('sh', 'df', { maxCalls: 3 }) }) as { body: PolicyBody }).body],
    ['remove by command', (b) => (nextPolicyBody(b, ctx, { kind: 'remove', command: 'uptime', shell: 'sh' }) as { body: PolicyBody }).body],
    ['remove by index', (b) => (nextPolicyBody(b, ctx, { kind: 'remove', index: 1 }) as { body: PolicyBody }).body],
    ['remove the last allow of a list', (b) => (nextPolicyBody(body([exact('sh', 'uptime')], deny), ctx, { kind: 'remove', index: 1 }) as { body: PolicyBody }).body],
    ['allow many', (b) => (nextPolicyBodyMany(b, ctx, [exact('sh', 'date'), exact('sh', 'who')]) as { body: PolicyBody }).body],
    ['remove many', (b) => nextPolicyBodyRemoveMany(b, ctx, [{ index: 1, shell: 'sh', text: 'uptime' }, { index: 1, shell: 'sh', text: 'uptime', peer: PEER }]).body],
    ['renew many', (b) => nextPolicyBodyRenewMany(b, ctx, [{ index: 2, shell: 'sh', text: 'df' }], { maxCalls: 4 }).body],
    ['renew many, permanent', (b) => nextPolicyBodyRenewMany(b, ctx, [{ index: 2, shell: 'sh', text: 'df' }], undefined).body],
  ];

  it.each(edits)('%s keeps deny and the result is a valid version 4 body', (_name, edit) => {
    const before = base();
    const snapshot = JSON.stringify(before);
    const after = edit(before);
    expect(after.deny).toEqual(deny);
    expect(after.v).toBe(4);
    expect(() => assertPolicyBody(after)).not.toThrow();
    // the input was not mutated, and the deny of the result is a copy
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(after.deny).not.toBe(before.deny);
  });

  it('a policy without deny stays without the field and at its lowest version after every edit', () => {
    const plain = body([exact('sh', 'uptime')], undefined);
    const r = nextPolicyBody(plain, ctx, { kind: 'allow', entry: exact('sh', 'df') });
    expect(r.changed && 'deny' in r.body).toBe(false);
    expect(r.changed && r.body.v).toBe(1);
  });
});

describe('deny: adding and removing a block (the signed edit of the deny list)', () => {
  const plain = (): PolicyBody => body([exact('sh', 'uptime'), exact('sh', 'reboot'), typed('sh', 'kill <p:int(1,99)>')], undefined);

  it('block: version + 1, v 4, the deny entry added last, the allow lists untouched', () => {
    const r = nextDenyBody(plain(), ctx, { kind: 'block', entry: blockExact('sh', 'shutdown', 'no') });
    expect(r.changed).toBe(true);
    if (!r.changed) {
      return;
    }
    expect(r.body).toMatchObject({ v: 4, version: 4, baseVersion: 3, deny: [blockExact('sh', 'shutdown', 'no')] });
    expect(r.body.defaults).toEqual(plain().defaults);
    expect(() => assertPolicyBody(r.body)).not.toThrow();
    expect(r.added).toEqual([blockExact('sh', 'shutdown', 'no')]);
  });

  it('block of what is already blocked changes nothing; a block with another reason is also a no-op duplicate', () => {
    const b = body([], [blockExact('sh', 'reboot')]);
    expect(nextDenyBody(b, ctx, { kind: 'block', entry: blockExact('sh', 'reboot', 'x') })).toEqual({ changed: false, reason: 'already-blocked' });
  });

  it('block reports the overlap (DL-8): allow entries it now blocks (exact by text, typed by accepted examples) and the same text allowed under another shell', () => {
    const b = body([exact('sh', 'reboot'), exact('bash', 'reboot'), typed('sh', 'kill <p:int(1,99)>'), exact('sh', 'uptime')], undefined, { peers: { [PEER]: [exact('sh', 'reboot')] } });
    const r = nextDenyBody(b, ctx, { kind: 'block', entry: blockExact('sh', 'reboot') });
    if (!r.changed) {
      throw new Error('expected a change');
    }
    expect(r.overlap.blockedAllows).toEqual([
      { list: 'defaults', index: 1, entry: exact('sh', 'reboot') },
      { list: PEER, index: 1, entry: exact('sh', 'reboot') },
    ]);
    expect(r.overlap.otherShells).toEqual(['bash']);
    const t = nextDenyBody(b, ctx, { kind: 'block', entry: blockTyped('sh', 'kill <p:int(1,10)>') });
    if (!t.changed) {
      throw new Error('expected a change');
    }
    // typed deny narrower than the typed allow: the allow is flagged by its accepted examples (a sample)
    expect(t.overlap.blockedAllows.map((o) => o.entry)).toEqual([typed('sh', 'kill <p:int(1,99)>')]);
  });

  it('block refuses an entry that is not signable (exact text with a placeholder shape, unparsable template), nothing built', () => {
    expect(() => nextDenyBody(plain(), ctx, { kind: 'block', entry: blockExact('sh', 'ls <n:int(1,5)>') })).toThrow();
    expect(() => nextDenyBody(plain(), ctx, { kind: 'block', entry: blockTyped('sh', 'ls <n:nope>') })).toThrow();
  });

  it('block refuses the 51st entry with the limit and the fix', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => blockExact('sh', `cmd ${i}`));
    expect(() => nextDenyBody(body([], fifty), ctx, { kind: 'block', entry: blockExact('sh', 'one more') })).toThrow(/50.*remove/s);
  });

  it('unblock by index and by text+shell; removing the last one returns to the lowest version and drops the field', () => {
    const b = body([exact('sh', 'uptime')], [blockExact('sh', 'reboot'), blockExact('sh', 'halt')]);
    const r1 = nextDenyBody(b, ctx, { kind: 'unblock', index: 1 });
    if (!r1.changed) {
      throw new Error('expected a change');
    }
    expect(r1.body.deny).toEqual([blockExact('sh', 'halt')]);
    expect(r1.body.v).toBe(4);
    expect(r1.removed).toEqual([blockExact('sh', 'reboot')]);
    const r2 = nextDenyBody(r1.body, ctx, { kind: 'unblock', command: 'halt', shell: 'sh' });
    if (!r2.changed) {
      throw new Error('expected a change');
    }
    expect('deny' in r2.body).toBe(false);
    expect(r2.body.v).toBe(1);
    expect(() => assertPolicyBody(r2.body)).not.toThrow();
  });

  it('unblock of an unknown index or text changes nothing and says why; an ambiguous text (two shells) lists the candidates', () => {
    const b = body([], [blockExact('sh', 'reboot'), blockExact('bash', 'reboot')]);
    expect(nextDenyBody(b, ctx, { kind: 'unblock', index: 9 })).toEqual({ changed: false, reason: 'bad-index' });
    expect(nextDenyBody(b, ctx, { kind: 'unblock', command: 'nothing' })).toEqual({ changed: false, reason: 'not-blocked' });
    expect(nextDenyBody(b, ctx, { kind: 'unblock', command: 'reboot' })).toMatchObject({ changed: false, reason: 'ambiguous' });
  });

  it('the policy of another target cannot be edited', () => {
    expect(() => nextDenyBody({ ...plain(), target: PEER }, ctx, { kind: 'block', entry: blockExact('sh', 'x') })).toThrow(/another machine/);
  });
});

describe('deny: size and budget helpers (DL-13, section 6)', () => {
  it('the estimate is never below the real sealed document and stays close to it (within 2 percent)', () => {
    const admin = generateSigningKeyPair();
    const recipient = generateSigningKeyPair();
    for (const count of [0, 3, 30]) {
      const deny = Array.from({ length: count }, (_, i) => blockExact('sh', `some command number ${i}`, 'because of a reason'));
      const b = body(
        Array.from({ length: 40 }, (_, i) => exact('sh', `echo allowed ${i}`)),
        deny.length === 0 ? undefined : deny,
        { adminKeyId: keyId(admin.publicKey) },
      );
      const signed = signPolicy(b, admin.privateKeyPkcs8);
      const doc = buildDocument({ kind: 'policy', to: TARGET, id: documentId(`p${count}`), issuedAt: NOW, expiresAt: NOW + 86_400, payload: signed as never, recipientIdentityPublicKey: recipient.publicKey }, admin.privateKeyPkcs8);
      const real = Buffer.byteLength(JSON.stringify(doc));
      const estimate = sealedSizeEstimate(b);
      expect(estimate).toBeGreaterThanOrEqual(real);
      expect(estimate).toBeLessThanOrEqual(Math.ceil(real * 1.02));
    }
  });

  it('checkPolicySize: below 80 percent no warning, the size line says KiB and percent', () => {
    const r = checkPolicySize(body([exact('sh', 'uptime')], undefined), 'box');
    expect(r.limit).toBe(MAX_DOCUMENT_BYTES);
    expect(r.warn).toBe(false);
    expect(r.over).toBe(false);
    expect(r.line).toMatch(/^policy size: \d+\.\d of 64 KiB sealed \(\d+ percent\)$/);
    expect(SIZE_WARNING_PERCENT).toBe(80);
  });

  it('checkPolicySize: from 80 percent a warning names the fixes; above the cap the message names the machine, the size, the limit and the fix', () => {
    const grow = (n: number) => body(Array.from({ length: n }, (_, i) => exact('sh', `echo allowed entry number ${String(i).padStart(4, '0')} ${'x'.repeat(400)}`)), undefined);
    let n = 10;
    while (checkPolicySize(grow(n), 'box').percent < 80) n += 5;
    const warned = checkPolicySize(grow(n), 'box');
    expect(warned.warn).toBe(true);
    expect(warned.over).toBe(false);
    expect(warned.warning).toMatch(/80 percent|remove allow entries/);
    expect(warned.warning).toMatch(/shorten|drop the reasons/);
    while (!checkPolicySize(grow(n), 'box').over) n += 5;
    const over = checkPolicySize(grow(n), 'box');
    expect(over.over).toBe(true);
    expect(over.error).toMatch(new RegExp(`the policy for box is ${over.bytes} bytes sealed, the limit is 65536: remove entries .* or drop the reasons of blocks`));
  });
});

describe('deny: property test of DL-10 over generated policies and edits (deterministic seed, no dependency)', () => {
  // mulberry32: the same sequence on every run, so a failure names a reproducible case.
  const prng = (seed: number): (() => number) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  it('every editor that succeeds returns the same deny list as the policy it started from, at version 4 and valid; each refusal is a named one', () => {
    const rand = prng(128);
    const pick = <U,>(list: readonly U[]): U => list[Math.floor(rand() * list.length)] as U;
    const shells = ['sh', 'bash'] as const;
    const texts = ['ls', 'pwd', 'df', 'x <a:int(1,5)>', 'x <a:int(1,6)>', 'y <n:name>', 'z <u:enum(p|q)>', 'x 3', 'y foo'];
    const limitsPool: Array<PolicyEntry['limits']> = [undefined, undefined, { maxCalls: 2 }, { expiresAt: NOW + 100 }];
    const allowOf = (): PolicyEntry => {
      const text = pick(texts);
      const limits = pick(limitsPool);
      return text.includes('<') ? { shell: pick(shells), template: text, ...(limits ? { limits } : {}) } : { shell: pick(shells), command: text, ...(limits ? { limits } : {}) };
    };
    const denyOf = (): DenyEntry => {
      const text = pick(texts);
      const reason = rand() < 0.5 ? { reason: 'because' } : {};
      return text.includes('<') ? { shell: pick(shells), template: text, ...reason } : { shell: pick(shells), command: text, ...reason };
    };
    const uniq = <U extends { shell: string; command?: string; template?: string }>(make: () => U, max: number): U[] => {
      const out: U[] = [];
      for (let n = Math.floor(rand() * max) + 1; n > 0; n--) {
        const e = make();
        if (!out.some((x) => x.shell === e.shell && (x.command ?? x.template) === (e.command ?? e.template))) {
          out.push(e);
        }
      }
      return out;
    };
    let succeeded = 0;
    let refusedByBlock = 0;
    for (let i = 0; i < 500; i++) {
      const defaults = uniq(allowOf, 5);
      const peers: Record<string, PolicyEntry[]> = rand() < 0.4 ? { [PEER]: uniq(allowOf, 4) } : {};
      const deny = uniq(denyOf, 4);
      const start: PolicyBody = { ...body(defaults, deny, { peers, version: 1 + Math.floor(rand() * 9) }), v: 4 };
      start.baseVersion = start.version - 1;
      try {
        assertPolicyBody(start);
      } catch {
        // A generated policy that is not valid is not a case of the property.
        continue;
      }
      const snapshot = JSON.stringify(start);
      const forPeer = rand() < 0.3 ? { peer: PEER } : {};
      const listOf = forPeer.peer !== undefined && start.peers[PEER] !== undefined ? (start.peers[PEER] as PolicyEntry[]) : defaults;
      const at = Math.floor(rand() * listOf.length);
      const ref = (): { index: number; shell: PolicyEntry['shell']; text: string; peer?: string } => {
        const e = listOf[at] as PolicyEntry;
        return { index: at + 1, shell: e.shell, text: (e.template ?? e.command) as string, ...(forPeer.peer !== undefined && start.peers[PEER] !== undefined ? { peer: PEER } : {}) };
      };
      const kind = Math.floor(rand() * 6);
      const edit = (): unknown => {
        switch (kind) {
          case 0:
            return nextPolicyBody(start, ctx, { kind: 'allow', entry: allowOf(), ...forPeer });
          case 1:
            return nextPolicyBody(start, ctx, { kind: 'allow', entry: allowOf(), renew: true, ...forPeer });
          case 2:
            return nextPolicyBody(start, ctx, { kind: 'remove', index: at + 1, ...forPeer });
          case 3:
            return nextPolicyBodyMany(start, ctx, [allowOf(), allowOf()]);
          case 4:
            return nextPolicyBodyRemoveMany(start, ctx, [ref()]);
          default:
            return nextPolicyBodyRenewMany(start, ctx, [ref()], rand() < 0.5 ? undefined : { maxCalls: 3 });
        }
      };
      let result: unknown;
      try {
        result = edit();
      } catch (e) {
        // A refusal must be a named one: a blocked allow, or an entry rule of the editors; never a crash that hides a dropped field.
        const message = (e as Error).message;
        if (/deny entry #/.test(message)) {
          refusedByBlock += 1;
        }
        expect(message, `case ${i}`).not.toMatch(/undefined|Cannot read/);
        expect(JSON.stringify(start)).toBe(snapshot);
        continue;
      }
      const next = (result as { changed?: boolean; body?: PolicyBody }).changed === false ? undefined : (result as { body: PolicyBody }).body;
      if (next === undefined) {
        continue;
      }
      succeeded += 1;
      expect(next.deny, `case ${i}: ${JSON.stringify({ start, kind })}`).toEqual(deny);
      expect(next.v).toBe(4);
      expect(() => assertPolicyBody(next)).not.toThrow();
      expect(next.deny).not.toBe(start.deny);
      expect(JSON.stringify(start)).toBe(snapshot);
    }
    // The generator is not vacuous: many edits succeed, and some allows hit a block.
    expect(succeeded).toBeGreaterThan(100);
    expect(refusedByBlock).toBeGreaterThan(3);
  });
});
