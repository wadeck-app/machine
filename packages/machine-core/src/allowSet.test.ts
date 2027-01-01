import { describe, expect, it } from 'vitest';
import { authorize, type PolicyBody, type PolicyEntry } from './policy.js';
import { generateSigningKeyPair } from './keys.js';
import { parseManifest, type Manifest } from './manifest.js';
import {
  ALLOW_SET_DOMAIN,
  ALLOW_SET_TTL,
  MAX_ALLOW_SET_NOTICE_BYTES,
  MAX_PENDING_SETS,
  MAX_PENDING_SETS_PER_PEER,
  MAX_STORED_SETS,
  allowSetDigest,
  buildAllowSetAck,
  buildAllowSetNotice,
  decideAllowSetRequest,
  decideAllowSetWithdraw,
  manifestToWire,
  newAllowSetRequest,
  newAllowSetWithdraw,
  openSetViews,
  parseAllowSetAck,
  parseAllowSetNotice,
  parseAllowSetsData,
  parseSetWhy,
  parseTtl,
  shortDigest,
  signAllowSetRequest,
  signAllowSetWithdraw,
  verifyAllowSetRequest,
  verifyAllowSetWithdraw,
  type AllowSetsData,
  type EntryContext,
} from './allowSet.js';

// allow-set-request.md, slice 1 (the caller to target path): digest, the three frames, the store logic and the pure decision. A set grants NOTHING: the policy
// is only READ here, to say which entries are already allowed; nothing in this file adds a right.

const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER_A = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER_B = '4b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;

const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'flow-status', shell: 'sh', text: 'flow status', ...over });
const manifestJson = (entries: unknown[], over: Record<string, unknown> = {}): string => JSON.stringify({ v: 1, name: 'task remote', entries, ...over });
function manifestOf(entries: unknown[] = [entry(), entry({ id: 'flow-show', text: 'flow show <flowId:name> --json' })], over: Record<string, unknown> = {}): Manifest {
  const r = parseManifest(manifestJson(entries, over), 'sh');
  if (!r.ok) {
    throw new Error(`test manifest invalid: ${r.errors.map((problem) => problem.message).join(' | ')}`);
  }
  return r.manifest;
}

const policyOf = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: SELF, version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 100_000, defaults, peers: {}, ...over });
const ctxOf = (policy: PolicyBody | undefined = undefined, over: Partial<EntryContext> = {}): EntryContext => ({ policy, peer: PEER_A, now: NOW, usage: () => 0, ...over });
const empty = (): AllowSetsData => ({ v: 1, sets: [] });
let counter = 0;
const newId = (): string => `0a4e28ba-2fa1-4d3b-a3f4-${String(++counter).padStart(12, '0')}`;

function submit(data: AllowSetsData, over: { peer?: string; manifest?: Manifest; ttl?: number; mode?: 'submit' | 'status'; ctx?: EntryContext; now?: number; why?: string } = {}) {
  const peer = over.peer ?? PEER_A;
  return decideAllowSetRequest({
    data,
    peer: { id: peer, name: peer === PEER_A ? 'caller-a' : 'caller-b' },
    mode: over.mode ?? 'submit',
    ttl: over.ttl ?? ALLOW_SET_TTL.defaultSeconds,
    manifest: over.manifest ?? manifestOf(),
    ...(over.why !== undefined ? { why: over.why } : {}),
    ctx: { ...(over.ctx ?? ctxOf()), peer, now: over.now ?? NOW },
    newId,
  });
}

describe('allowSetDigest', () => {
  it('is 64 hex characters and shown short as 12', () => {
    const d = allowSetDigest(manifestOf());
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(shortDigest(d)).toBe(d.slice(0, 12));
  });

  it('is the same for two manifests that differ only by display data (name, tool, ids, why)', () => {
    const a = manifestOf([entry({ id: 'one', why: 'because' }), entry({ id: 'two', text: 'flow list' })], { name: 'task remote', tool: 'task 1' });
    const b = manifestOf([entry({ id: 'x-1', why: 'something else' }), entry({ id: 'x-2', text: 'flow list' })], { name: 'another name' });
    expect(allowSetDigest(a)).toBe(allowSetDigest(b));
  });

  it('does not depend on the order of the entries or of the keys', () => {
    const a = manifestOf([entry(), entry({ id: 'two', text: 'flow list' })]);
    const b = manifestOf([entry({ id: 'two', text: 'flow list' }), entry()]);
    expect(allowSetDigest(a)).toBe(allowSetDigest(b));
  });

  it('changes with the text, the shell after resolution, and the lifetime or stdin hints', () => {
    const base = allowSetDigest(manifestOf([entry()]));
    expect(allowSetDigest(manifestOf([entry({ text: 'flow list' })]))).not.toBe(base);
    expect(allowSetDigest(manifestOf([entry({ shell: 'bash' })]))).not.toBe(base);
    expect(allowSetDigest(manifestOf([entry({ times: 5 })]))).not.toBe(base);
    expect(allowSetDigest(manifestOf([entry({ for: '30d' })]))).not.toBe(base);
    expect(allowSetDigest(manifestOf([entry({ stdin: { format: 'text', chars: ['letters'], max: '4k' } })]))).not.toBe(base);
  });

  it('resolves the default shell BEFORE hashing: an entry without a shell equals the same entry with it', () => {
    const without = parseManifest(manifestJson([{ id: 'a', text: 'flow status' }]), 'sh');
    const withShell = parseManifest(manifestJson([{ id: 'a', shell: 'sh', text: 'flow status' }]), 'sh');
    const other = parseManifest(manifestJson([{ id: 'a', text: 'flow status' }]), 'bash');
    if (!without.ok || !withShell.ok || !other.ok) {
      throw new Error('invalid');
    }
    expect(allowSetDigest(without.manifest)).toBe(allowSetDigest(withShell.manifest));
    expect(allowSetDigest(other.manifest)).not.toBe(allowSetDigest(without.manifest));
  });
});

describe('manifestToWire', () => {
  it('round-trips through the strict parser: same entries, same digest, every shell explicit', () => {
    const m = manifestOf([entry({ times: 50, why: 'list', stdin: { format: 'json', chars: ['letters', 'digits', 'space', 'punct'], max: '64k' } }), entry({ id: 'two', text: 'flow list', for: '30d' })], { tool: 'task 2026.12.1' });
    const again = parseManifest(JSON.stringify(manifestToWire(m)), 'ps');
    if (!again.ok) {
      throw new Error(again.errors.map((problem) => problem.message).join('|'));
    }
    expect(again.manifest.entries.map((e) => [e.shell, e.shellFrom, e.text, e.times, e.for, e.stdin])).toEqual(m.entries.map((e) => [e.shell, 'entry', e.text, e.times, e.for, e.stdin]));
    expect(allowSetDigest(again.manifest)).toBe(allowSetDigest(m));
  });
});

describe('parseTtl and parseSetWhy', () => {
  it('defaults to 24 h and accepts 10m to 7d', () => {
    expect(ALLOW_SET_TTL.defaultSeconds).toBe(86_400);
    expect(parseTtl('10m')).toEqual({ ok: true, seconds: 600 });
    expect(parseTtl('7d')).toEqual({ ok: true, seconds: 604_800 });
    expect(parseTtl('36h')).toEqual({ ok: true, seconds: 129_600 });
  });
  it.each(['9m', '8d', '600', '10', 'abc', '1w', '0d', ''])('refuses %j with the range in the message', (text) => {
    const r = parseTtl(text);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/10m to 7d/);
    }
  });
  it('why: printable ASCII, 1 to 200', () => {
    expect(parseSetWhy('needed by the flow tool').ok).toBe(true);
    expect(parseSetWhy('').ok).toBe(false);
    expect(parseSetWhy('x'.repeat(201)).ok).toBe(false);
    expect(parseSetWhy('bad\u0007bell').ok).toBe(false);
    expect(parseSetWhy('café').ok).toBe(false);
  });
});

describe('allow-set-request frame', () => {
  const caller = generateSigningKeyPair();
  const make = (over: Record<string, unknown> = {}) => {
    const body = { ...newAllowSetRequest({ source: PEER_A, target: SELF, mode: 'submit', ttl: 3600, manifest: manifestOf(), now: NOW }), ...over };
    return signAllowSetRequest(body as never, caller.privateKeyPkcs8);
  };
  const ctx = { sourcePublicKey: caller.publicKey, selfUuid: SELF, now: NOW };

  it('verifies a signed request and returns the manifest re-parsed by the target', () => {
    const r = verifyAllowSetRequest(make(), ctx);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.entries).toHaveLength(2);
      expect(r.body.mode).toBe('submit');
      expect(r.digest).toBe(allowSetDigest(manifestOf()));
    }
  });

  it('signs under its own domain, not the one of a run request', () => {
    expect(ALLOW_SET_DOMAIN).toBe('machine/allow-set/v1');
  });

  it('refuses a request signed by another key', () => {
    const other = generateSigningKeyPair();
    const r = verifyAllowSetRequest(make(), { ...ctx, sourcePublicKey: other.publicKey });
    expect(r).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses a manifest edited after the signature', () => {
    const signed = make();
    const edited = JSON.parse(JSON.stringify(signed));
    edited.body.manifest.entries[0].text = 'rm -rf /';
    expect(verifyAllowSetRequest(edited, ctx)).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses another target, an expired request, a future one, a life above 60 s', () => {
    expect(verifyAllowSetRequest(make({ target: PEER_B }), ctx)).toMatchObject({ ok: false, reason: 'wrong-target' });
    expect(verifyAllowSetRequest(make(), { ...ctx, now: NOW + 500 })).toMatchObject({ ok: false, reason: 'expired' });
    expect(verifyAllowSetRequest(make(), { ...ctx, now: NOW - 500 })).toMatchObject({ ok: false, reason: 'not-yet-valid' });
    expect(verifyAllowSetRequest(make({ expiresAt: NOW + 120 }), ctx)).toMatchObject({ ok: false, reason: 'lifetime-too-long' });
  });

  it('is strict: an unknown key, a missing key or a bad type is malformed', () => {
    expect(verifyAllowSetRequest(make({ extra: 1 }), ctx)).toMatchObject({ ok: false, reason: 'malformed' });
    const noMode = make();
    const { mode: _mode, ...bodyWithoutMode } = noMode.body;
    expect(verifyAllowSetRequest({ ...noMode, body: bodyWithoutMode }, ctx)).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyAllowSetRequest(make({ mode: 'run' }), ctx)).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyAllowSetRequest(make({ source: 'nope' }), ctx)).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyAllowSetRequest('x', ctx)).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyAllowSetRequest(null, ctx)).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('refuses a ttl outside 10 min to 7 days and a bad why, with the fix', () => {
    const low = verifyAllowSetRequest(make({ ttl: 599 }), ctx);
    expect(low).toMatchObject({ ok: false, reason: 'bad-ttl' });
    expect(verifyAllowSetRequest(make({ ttl: 604_801 }), ctx)).toMatchObject({ ok: false, reason: 'bad-ttl' });
    expect(verifyAllowSetRequest(make({ why: 'a\u0001b' }), ctx)).toMatchObject({ ok: false, reason: 'bad-why' });
    expect(verifyAllowSetRequest(make({ why: 'ok reason' }), ctx).ok).toBe(true);
  });

  it('re-validates the manifest with the strict parser: the entry id, the field and the fix are named, a free-text type is refused', () => {
    const bad = make({ manifest: { v: 1, name: 'x', entries: [{ id: 'one', shell: 'sh', text: 'flow show <x:text>' }] } });
    const r = verifyAllowSetRequest(bad, ctx);
    expect(r).toMatchObject({ ok: false, reason: 'bad-manifest' });
    if (!r.ok) {
      expect(r.message).toMatch(/one/);
    }
  });

  it('refuses a manifest whose entry has no shell: the target never applies a default of its own', () => {
    const r = verifyAllowSetRequest(make({ manifest: { v: 1, name: 'x', entries: [{ id: 'one', text: 'flow status' }] } }), ctx);
    expect(r).toMatchObject({ ok: false, reason: 'bad-manifest' });
    if (!r.ok) {
      expect(r.message).toMatch(/shell/);
    }
  });

  it('refuses an oversize manifest: 51 entries, a text of 513 characters, or a document above 64 KiB', () => {
    const many = { v: 1, name: 'x', entries: Array.from({ length: 51 }, (_, i) => ({ id: `e-${i}`, shell: 'sh', text: `flow ${i}` })) };
    expect(verifyAllowSetRequest(make({ manifest: many }), ctx)).toMatchObject({ ok: false, reason: 'bad-manifest' });
    const long = { v: 1, name: 'x', entries: [{ id: 'a', shell: 'sh', text: `flow ${'a'.repeat(508)}` }] };
    expect(verifyAllowSetRequest(make({ manifest: long }), ctx)).toMatchObject({ ok: false, reason: 'bad-manifest' });
    // keys that no manifest has make the document big: refused for being unrecognized, never stored
    const wide = { v: 1, name: 'x', entries: [{ id: 'a', shell: 'sh', text: 'flow status' }], junk: 'j'.repeat(70 * 1024) };
    expect(verifyAllowSetRequest(make({ manifest: wide }), ctx)).toMatchObject({ ok: false, reason: 'bad-manifest' });
  });
});

describe('allow-set-withdraw frame', () => {
  const caller = generateSigningKeyPair();
  const ctx = { sourcePublicKey: caller.publicKey, selfUuid: SELF, now: NOW };
  const SET = '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab';
  const make = (over: Record<string, unknown> = {}) => signAllowSetWithdraw({ ...newAllowSetWithdraw({ source: PEER_A, target: SELF, setId: SET, now: NOW }), ...over } as never, caller.privateKeyPkcs8);

  it('verifies, and carries the set id', () => {
    const r = verifyAllowSetWithdraw(make(), ctx);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body.setId).toBe(SET);
    }
  });
  it('refuses a bad signature, another target, an unknown key, a set id that is not a uuid or an 8 hex prefix', () => {
    expect(verifyAllowSetWithdraw(make(), { ...ctx, sourcePublicKey: generateSigningKeyPair().publicKey })).toMatchObject({ ok: false, reason: 'bad-signature' });
    expect(verifyAllowSetWithdraw(make({ target: PEER_B }), ctx)).toMatchObject({ ok: false, reason: 'wrong-target' });
    expect(verifyAllowSetWithdraw(make({ extra: 1 }), ctx)).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyAllowSetWithdraw(make({ setId: 'rm -rf' }), ctx)).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyAllowSetWithdraw(make({ setId: '0a4e28ba' }), ctx).ok).toBe(true);
  });
  it('a signed allow-set-request is not a valid withdraw (domain separation)', () => {
    const req = signAllowSetRequest(newAllowSetRequest({ source: PEER_A, target: SELF, mode: 'submit', ttl: 3600, manifest: manifestOf(), now: NOW }), caller.privateKeyPkcs8);
    expect(verifyAllowSetWithdraw(req, ctx).ok).toBe(false);
    expect(verifyAllowSetRequest(make(), ctx).ok).toBe(false);
  });
});

describe('allow-set-ack and allow-set-notice frames', () => {
  const ack = { id: '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab', digest: 'a'.repeat(64), setId: SELF, state: 'open' as const, created: true, expiresAt: NOW + 10, name: 'task remote', entries: [{ index: 1, state: 'waiting' as const }, { index: 2, state: 'allowed' as const, note: 'ok' }] };

  it('builds and parses an ack', () => {
    const frame = buildAllowSetAck(ack);
    expect(frame.type).toBe('allow-set-ack');
    expect(parseAllowSetAck(frame)).toEqual({ ok: true, ack: frame });
  });
  it('refuses an ack with an unknown field, a bad state, a bad digest, too many entries, or a control character', () => {
    const frame = buildAllowSetAck(ack);
    expect(parseAllowSetAck({ ...frame, extra: 1 }).ok).toBe(false);
    expect(parseAllowSetAck({ ...frame, state: 'granted-ish' }).ok).toBe(false);
    expect(parseAllowSetAck({ ...frame, digest: 'zz' }).ok).toBe(false);
    expect(parseAllowSetAck({ ...frame, entries: Array.from({ length: 51 }, (_, i) => ({ index: i + 1, state: 'waiting' })) }).ok).toBe(false);
    expect(parseAllowSetAck({ ...frame, name: 'bad\u001b[31mred' }).ok).toBe(false);
    expect(parseAllowSetAck({ ...frame, entries: [{ index: 1, state: 'waiting', note: 'x'.repeat(301) }] }).ok).toBe(false);
    expect(parseAllowSetAck(null).ok).toBe(false);
  });
  it('notice: summary only, strict, bounded to 4 KiB', () => {
    const notice = buildAllowSetNotice({ id: SELF, digest: 'b'.repeat(64), name: 'task remote', count: 3, peer: PEER_A, peerName: 'caller-a', deadline: NOW + 100, now: NOW });
    expect(Object.keys(notice).sort()).toEqual(['count', 'deadline', 'digest', 'id', 'name', 'peer', 'peerName', 'ts', 'type']);
    expect(parseAllowSetNotice(notice).ok).toBe(true);
    expect(parseAllowSetNotice({ ...notice, entries: [] }).ok).toBe(false);
    expect(parseAllowSetNotice({ ...notice, count: 0 }).ok).toBe(false);
    expect(parseAllowSetNotice({ ...notice, name: 'x'.repeat(MAX_ALLOW_SET_NOTICE_BYTES) }).ok).toBe(false);
  });
});

describe('decideAllowSetRequest: the store logic', () => {
  it('stores a new set: every entry waiting, an id from the target, the ttl as the deadline', () => {
    const r = submit(empty(), { ttl: 3600 });
    expect(r.kind).toBe('ack');
    if (r.kind !== 'ack') {
      return;
    }
    expect(r.created).toBe(true);
    expect(r.ack).toMatchObject({ state: 'open', created: true, expiresAt: NOW + 3600, name: 'task remote' });
    expect(r.ack.entries).toEqual([{ index: 1, state: 'waiting' }, { index: 2, state: 'waiting' }]);
    expect(r.data.sets).toHaveLength(1);
    expect(r.data.sets[0]).toMatchObject({ peer: PEER_A, peerName: 'caller-a', digest: allowSetDigest(manifestOf()), expiresAt: NOW + 3600 });
  });

  it('is idempotent by (peer, digest): the same manifest again returns the open set and stores nothing new', () => {
    const first = submit(empty());
    if (first.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const again = submit(first.data, { manifest: manifestOf([entry({ id: 'other-id' }), entry({ id: 'x', text: 'flow show <flowId:name> --json' })], { name: 'renamed' }) });
    if (again.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(again.created).toBe(false);
    expect(again.ack.created).toBe(false);
    expect(again.ack.setId).toBe(first.ack.setId);
    expect(again.data.sets).toHaveLength(1);
  });

  it('a replay of the same frame after the first is the same set (no duplicate)', () => {
    let data = empty();
    for (let i = 0; i < 5; i++) {
      const r = submit(data);
      if (r.kind !== 'ack') {
        throw new Error('expected ack');
      }
      data = r.data;
    }
    expect(data.sets).toHaveLength(1);
  });

  it('the same manifest from ANOTHER peer is another set; each peer sees only its own', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const b = submit(a.data, { peer: PEER_B });
    if (b.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(b.created).toBe(true);
    expect(b.ack.setId).not.toBe(a.ack.setId);
    expect(b.data.sets).toHaveLength(2);
  });

  it('--status creates nothing and answers the open set', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const s = submit(a.data, { mode: 'status' });
    if (s.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(s.created).toBe(false);
    expect(s.ack.setId).toBe(a.ack.setId);
    expect(s.data).toEqual(a.data);
  });

  it('--status of a set nobody sent is refused unknown-set, naming the fix; another peer\'s set is not visible', () => {
    const none = submit(empty(), { mode: 'status' });
    expect(none).toMatchObject({ kind: 'refused', reason: 'unknown-set' });
    if (none.kind === 'refused') {
      expect(none.message).toMatch(/batch-allow/);
    }
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const spy = submit(a.data, { peer: PEER_B, mode: 'status' });
    expect(spy).toMatchObject({ kind: 'refused', reason: 'unknown-set' });
  });

  it('states come from the CURRENT policy: an entry in force is already-allowed, the other waits', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }]);
    const r = submit(empty(), { ctx: ctxOf(policy) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.ack.entries.map((e) => e.state)).toEqual(['already-allowed', 'waiting']);
    expect(r.ack.state).toBe('partial');
  });

  it('a typed entry is already-allowed only by the same template text; another shell does not count', () => {
    const typed = policyOf([{ shell: 'sh', template: 'flow show <flowId:name> --json' }, { shell: 'bash', command: 'flow status' }]);
    const r = submit(empty(), { ctx: ctxOf(typed) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.ack.entries.map((e) => e.state)).toEqual(['different', 'already-allowed']);
  });

  it('uses the list that applies to the caller: its own list replaces the defaults', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }], { peers: { [PEER_A]: [{ shell: 'sh', command: 'something else' }] } });
    const r = submit(empty(), { ctx: ctxOf(policy) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.ack.entries.map((e) => e.state)).toEqual(['waiting', 'waiting']);
  });

  it('an entry that exists but expired or ran out is renew-needed (slice 2), with the note that the admin renews it', () => {
    const expired = policyOf([{ shell: 'sh', command: 'flow status', limits: { expiresAt: NOW - 1 } }]);
    const used = policyOf([{ shell: 'sh', command: 'flow status', limits: { maxCalls: 2 } }]);
    const a = submit(empty(), { ctx: ctxOf(expired) });
    const b = submit(empty(), { ctx: ctxOf(used, { usage: () => 2 }) });
    if (a.kind !== 'ack' || b.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(a.ack.entries[0]).toMatchObject({ state: 'renew-needed', note: expect.stringMatching(/expired/) });
    expect(b.ack.entries[0]).toMatchObject({ state: 'renew-needed', note: expect.stringMatching(/limit|used up|exhausted/) });
  });

  it('an exact entry blocked by the deny list is refused, with the cause', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }], { v: 4, deny: [{ shell: 'sh', command: 'flow status' }] });
    const r = submit(empty(), { ctx: ctxOf(policy) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.ack.entries[0]).toMatchObject({ state: 'refused', note: expect.stringMatching(/deny list/) });
  });

  it('when every entry is already allowed nothing is stored and the answer says granted', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }, { shell: 'sh', template: 'flow show <flowId:name> --json' }]);
    const r = submit(empty(), { ctx: ctxOf(policy) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.created).toBe(false);
    expect(r.ack.state).toBe('granted');
    expect(r.ack.setId).toBeUndefined();
    expect(r.data.sets).toHaveLength(0);
  });

  it('the set is open until it expires: after the ttl the state is expired, waiting entries read expired, nothing is granted', () => {
    const a = submit(empty(), { ttl: 600 });
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const later = submit(a.data, { mode: 'status', now: NOW + 601 });
    if (later.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(later.ack.state).toBe('expired');
    expect(later.ack.entries.map((e) => e.state)).toEqual(['expired', 'expired']);
    expect(later.expired).toHaveLength(1);
  });

  it('a submit after the expiry starts a NEW set (some entries are not allowed)', () => {
    const a = submit(empty(), { ttl: 600 });
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const later = submit(a.data, { now: NOW + 601 });
    if (later.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(later.created).toBe(true);
    expect(later.ack.setId).not.toBe(a.ack.setId);
  });

  it('limits: 3 open sets per peer and 10 per machine, with the fix; a refused submit changes nothing', () => {
    let data = empty();
    for (let i = 0; i < MAX_PENDING_SETS_PER_PEER; i++) {
      const r = submit(data, { manifest: manifestOf([entry({ text: `flow status ${i}` })]) });
      if (r.kind !== 'ack') {
        throw new Error('expected ack');
      }
      data = r.data;
    }
    const over = submit(data, { manifest: manifestOf([entry({ text: 'flow status 99' })]) });
    expect(over).toMatchObject({ kind: 'refused', reason: 'allow-set-limit-peer' });
    if (over.kind === 'refused') {
      expect(over.message).toMatch(/--withdraw/);
    }
    expect(data.sets).toHaveLength(MAX_PENDING_SETS_PER_PEER);
    // other peers fill the machine
    const peers = Array.from({ length: 10 }, (_, i) => `5b4e28ba-2fa1-4d3b-a3f4-${String(i).padStart(12, '0')}`);
    let machine = empty();
    for (const [i, p] of peers.entries()) {
      if (i >= MAX_PENDING_SETS) {
        break;
      }
      const r = submit(machine, { peer: p, manifest: manifestOf([entry({ text: `flow ${i}` })]) });
      if (r.kind !== 'ack') {
        throw new Error(`expected ack ${i}`);
      }
      machine = r.data;
    }
    const full = submit(machine, { peer: PEER_B, manifest: manifestOf([entry({ text: 'flow other' })]) });
    expect(full).toMatchObject({ kind: 'refused', reason: 'allow-set-limit-machine' });
  });

  it('the store is bounded to 50 sets: closed sets make room, oldest first', () => {
    const closed = Array.from({ length: MAX_STORED_SETS }, (_, i) => ({
      id: `7a4e28ba-2fa1-4d3b-a3f4-${String(i).padStart(12, '0')}`,
      peer: PEER_B,
      peerName: 'caller-b',
      digest: String(i).padStart(64, '0'),
      name: 'old',
      createdAt: NOW - 1000 + i,
      expiresAt: NOW - 500,
      manifest: manifestToWire(manifestOf()),
      closed: { state: 'withdrawn' as const, at: NOW - 400 },
    }));
    const r = submit({ v: 1, sets: closed });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.data.sets.length).toBeLessThanOrEqual(MAX_STORED_SETS);
    expect(r.data.sets.some((s) => s.peer === PEER_A)).toBe(true);
    expect(r.data.sets.some((s) => s.id === closed[0]?.id)).toBe(false);
  });

  it('a set grants nothing: the policy is not modified and authorize still refuses every command of the set', () => {
    const policy = policyOf([{ shell: 'sh', command: 'unrelated' }]);
    const before = JSON.stringify(policy);
    const r = submit(empty(), { ctx: ctxOf(policy) });
    expect(r.kind).toBe('ack');
    expect(JSON.stringify(policy)).toBe(before);
    for (const command of ['flow status', 'flow show abc --json']) {
      const d = authorize(policy, PEER_A, { shell: 'sh', command }, NOW, () => 0);
      expect(d).toMatchObject({ allowed: false, reason: 'not-listed' });
    }
  });

  it('display strings stay data: a name with shell syntax is carried as is in the store, never interpreted', () => {
    const r = submit(empty(), { manifest: manifestOf([entry({ id: 'a', why: '$(touch /tmp/x); `id`' })], { name: 'x; rm -rf ~' }) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.data.sets[0]?.name).toBe('x; rm -rf ~');
  });
});

describe('decideAllowSetWithdraw', () => {
  it('the caller withdraws its own set: closed, entries withdrawn, restricting only', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const w = decideAllowSetWithdraw({ data: a.data, peer: PEER_A, setId: a.ack.setId as string, ctx: ctxOf(undefined), requestId: SELF });
    if (w.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(w.ack.state).toBe('withdrawn');
    expect(w.ack.entries.map((e) => e.state)).toEqual(['withdrawn', 'withdrawn']);
    expect(w.changed).toBe(true);
    expect(w.data.sets[0]?.closed?.state).toBe('withdrawn');
  });

  it('works with the 8 character prefix of the id', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const w = decideAllowSetWithdraw({ data: a.data, peer: PEER_A, setId: (a.ack.setId as string).slice(0, 8), ctx: ctxOf(undefined), requestId: SELF });
    expect(w.kind).toBe('ack');
  });

  it('another peer cannot withdraw it: the answer is the same as for an id that does not exist, and the set is untouched', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const theirs = decideAllowSetWithdraw({ data: a.data, peer: PEER_B, setId: a.ack.setId as string, ctx: ctxOf(undefined), requestId: SELF });
    const missing = decideAllowSetWithdraw({ data: a.data, peer: PEER_B, setId: '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab', ctx: ctxOf(undefined), requestId: SELF });
    expect(theirs).toMatchObject({ kind: 'refused', reason: 'unknown-set' });
    expect(missing).toMatchObject({ kind: 'refused', reason: 'unknown-set' });
    if (theirs.kind === 'refused' && missing.kind === 'refused') {
      expect(theirs.message.replace(/[0-9a-f-]{36}/, 'ID')).toBe(missing.message.replace(/[0-9a-f-]{36}/, 'ID'));
    }
    expect(a.data.sets[0]?.closed).toBeUndefined();
  });

  it('a withdraw is idempotent: the second one answers withdrawn and changes nothing', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const w1 = decideAllowSetWithdraw({ data: a.data, peer: PEER_A, setId: a.ack.setId as string, ctx: ctxOf(undefined), requestId: SELF });
    if (w1.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const w2 = decideAllowSetWithdraw({ data: w1.data, peer: PEER_A, setId: a.ack.setId as string, ctx: ctxOf(undefined), requestId: SELF });
    if (w2.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(w2.ack.state).toBe('withdrawn');
    expect(w2.changed).toBe(false);
    expect(w2.data).toEqual(w1.data);
  });

  it('withdrawing does not take back an entry the admin already allowed (it stays allowed)', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }]);
    const w = decideAllowSetWithdraw({ data: a.data, peer: PEER_A, setId: a.ack.setId as string, ctx: ctxOf(policy), requestId: SELF });
    if (w.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(w.ack.entries.map((e) => e.state)).toEqual(['allowed', 'withdrawn']);
  });

  it('a new submit after a withdraw starts a new set', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const w = decideAllowSetWithdraw({ data: a.data, peer: PEER_A, setId: a.ack.setId as string, ctx: ctxOf(undefined), requestId: SELF });
    if (w.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const again = submit(w.data);
    if (again.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(again.created).toBe(true);
  });
});

describe('parseAllowSetsData (the file)', () => {
  it('round-trips what the decision produced', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(parseAllowSetsData(JSON.parse(JSON.stringify(a.data)))).toEqual(a.data);
  });
  it('refuses a damaged file loudly: wrong shape, a digest that does not match the manifest, too many sets', () => {
    const a = submit(empty());
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(() => parseAllowSetsData({ v: 2, sets: [] })).toThrow(/allow-sets\.json/);
    expect(() => parseAllowSetsData(null)).toThrow(/allow-sets\.json/);
    const forged = JSON.parse(JSON.stringify(a.data));
    forged.sets[0].digest = 'f'.repeat(64);
    expect(() => parseAllowSetsData(forged)).toThrow(/digest/);
    const many = { v: 1, sets: Array.from({ length: MAX_STORED_SETS + 1 }, () => a.data.sets[0]) };
    expect(() => parseAllowSetsData(many)).toThrow(/at most/);
    const extra = JSON.parse(JSON.stringify(a.data));
    extra.sets[0].admin = true;
    expect(() => parseAllowSetsData(extra)).toThrow(/unknown/);
  });
});

// Target-side states computed from the CURRENT policy through `authorize` (typed templates included): already-allowed, different, renew-needed, waiting.
describe('entry states of the target (already-allowed, different, renew-needed, waiting)', () => {
  const stdinOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ format: 'json', chars: ['letters', 'digits', 'space', 'punct'], max: '64k', ...over });
  const inputOf = (stdin: Record<string, unknown>) => {
    const declared = manifestOf([entry({ stdin })]).entries[0]?.stdin;
    if (declared === undefined) {
      throw new Error('test stdin invalid');
    }
    return declared;
  };
  const JSON64 = inputOf(stdinOf());
  const TEXT8 = inputOf(stdinOf({ format: 'text', chars: ['letters'], max: '8k' }));
  const TYPED = 'flow show <flowId:name> --json';
  const stateOf = (entries: unknown[], policy: PolicyBody | undefined, over: Partial<EntryContext> = {}) => {
    const r = submit(empty(), { manifest: manifestOf(entries), ctx: ctxOf(policy, over) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    return r.ack.entries[0];
  };

  const table: Array<{ name: string; manifest: Record<string, unknown>; policy: PolicyEntry[]; state: string; note?: RegExp }> = [
    { name: 'the exact entry is in force', manifest: entry(), policy: [{ shell: 'sh', command: 'flow status' }], state: 'already-allowed' },
    { name: 'a typed entry of the policy covers the exact text', manifest: entry({ text: 'flow show abc --json' }), policy: [{ shell: 'sh', template: TYPED }], state: 'already-allowed' },
    { name: 'the same template is in force', manifest: entry({ text: TYPED }), policy: [{ shell: 'sh', template: TYPED }], state: 'already-allowed' },
    // MACH-372: labels name nothing, the signer skips such a duplicate: the state says the same.
    { name: 'the same template with other labels is in force', manifest: entry({ text: 'flow show <e:name> --json' }), policy: [{ shell: 'sh', template: TYPED }], state: 'already-allowed' },
    { name: 'the same words with another type wait', manifest: entry({ text: 'flow show <flowId:name(dot)> --json' }), policy: [{ shell: 'sh', template: TYPED }], state: 'waiting' },
    { name: 'a template that is not in the policy waits',manifest: entry({ text: TYPED }), policy: [{ shell: 'sh', template: 'flow show <flowId:name> --yaml' }], state: 'waiting' },
    { name: 'a typed entry that does not accept the value does not cover the exact text', manifest: entry({ text: 'flow show a/b --json' }), policy: [{ shell: 'sh', template: TYPED }], state: 'waiting' },
    { name: 'a typed entry of another shell does not cover it', manifest: entry({ text: 'flow show abc --json' }), policy: [{ shell: 'bash', template: TYPED }], state: 'waiting' },
    { name: 'an exact entry of another shell is different, naming the shell', manifest: entry(), policy: [{ shell: 'bash', command: 'flow status' }], state: 'different', note: /bash/ },
    { name: 'the same input rule is compatible', manifest: entry({ stdin: stdinOf() }), policy: [{ shell: 'sh', command: 'flow status', input: JSON64 }], state: 'already-allowed' },
    { name: 'a policy entry with another input rule is different, saying what differs', manifest: entry({ stdin: stdinOf() }), policy: [{ shell: 'sh', command: 'flow status', input: TEXT8 }], state: 'different', note: /stdin: text, letters, up to 8 KiB.*stdin: json/ },
    { name: 'a policy entry with no input while the manifest declares one is different', manifest: entry({ stdin: stdinOf() }), policy: [{ shell: 'sh', command: 'flow status' }], state: 'different', note: /no stdin.*stdin: json/ },
    { name: 'a policy entry that accepts input while the manifest declares none is different', manifest: entry(), policy: [{ shell: 'sh', command: 'flow status', input: JSON64 }], state: 'different', note: /stdin: json.*no stdin/ },
    { name: 'a typed entry covering the text with another input rule is different', manifest: entry({ text: 'flow show abc --json', stdin: stdinOf() }), policy: [{ shell: 'sh', template: TYPED, input: TEXT8 }], state: 'different', note: /stdin: text/ },
    { name: 'an expired entry needs a renewal', manifest: entry(), policy: [{ shell: 'sh', command: 'flow status', limits: { expiresAt: NOW - 1 } }], state: 'renew-needed', note: /expired/ },
    { name: 'a typed entry that expired needs a renewal for the exact text it covers', manifest: entry({ text: 'flow show abc --json' }), policy: [{ shell: 'sh', template: TYPED, limits: { expiresAt: NOW - 1 } }], state: 'renew-needed', note: /expired/ },
    { name: 'an entry that is not yet expired is in force', manifest: entry(), policy: [{ shell: 'sh', command: 'flow status', limits: { expiresAt: NOW + 5 } }], state: 'already-allowed' },
    { name: 'a live typed entry wins over an expired exact one', manifest: entry({ text: 'flow show abc --json' }), policy: [{ shell: 'sh', command: 'flow show abc --json', limits: { expiresAt: NOW - 1 } }, { shell: 'sh', template: TYPED }], state: 'already-allowed' },
    { name: 'nothing in the policy: waiting', manifest: entry(), policy: [], state: 'waiting' },
  ];
  for (const row of table) {
    it(row.name, () => {
      const result = stateOf([row.manifest], policyOf(row.policy));
      expect(result).toMatchObject({ index: 1, state: row.state });
      if (row.note !== undefined) {
        expect(result?.note).toMatch(row.note);
      } else {
        expect(result?.note).toBeUndefined();
      }
    });
  }

  it('an entry that ran out of calls needs a renewal, also through a typed entry (the counter is read from the usage of the caller)', () => {
    const exact = stateOf([entry()], policyOf([{ shell: 'sh', command: 'flow status', limits: { maxCalls: 2 } }]), { usage: () => 2 });
    const typed = stateOf([entry({ text: 'flow show abc --json' })], policyOf([{ shell: 'sh', template: TYPED, limits: { maxCalls: 2 } }]), { usage: () => 2 });
    const left = stateOf([entry()], policyOf([{ shell: 'sh', command: 'flow status', limits: { maxCalls: 2 } }]), { usage: () => 1 });
    expect(exact).toMatchObject({ state: 'renew-needed', note: expect.stringMatching(/limit of 2/) });
    expect(typed).toMatchObject({ state: 'renew-needed', note: expect.stringMatching(/limit of 2/) });
    expect(left?.state).toBe('already-allowed');
  });

  it('the entry list of the caller replaces the default list for the states too', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }], { peers: { [PEER_A]: [{ shell: 'sh', template: TYPED }] } });
    const r = submit(empty(), { manifest: manifestOf([entry(), entry({ id: 'show', text: 'flow show abc --json' })]), ctx: ctxOf(policy) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.ack.entries.map((e) => e.state)).toEqual(['waiting', 'already-allowed']);
  });

  it('a mix: the set is stored, the states are per entry and the already-allowed ones keep that state on every later read', () => {
    const policy = policyOf([{ shell: 'sh', template: TYPED }]);
    const manifest = manifestOf([entry({ id: 'a', text: 'flow show abc --json' }), entry({ id: 'b', text: 'flow status' })]);
    const created = submit(empty(), { manifest, ctx: ctxOf(policy) });
    if (created.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(created.created).toBe(true);
    expect(created.ack.entries.map((e) => e.state)).toEqual(['already-allowed', 'waiting']);
    expect(created.ack.state).toBe('partial');
    const status = submit(created.data, { manifest, mode: 'status', ctx: ctxOf(policy) });
    if (status.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(status.ack.entries.map((e) => e.state)).toEqual(['already-allowed', 'waiting']);
    // The owner signs the second one later: that one is `allowed` (granted by a signature after the set), the first stays `already-allowed`.
    const later = policyOf([{ shell: 'sh', template: TYPED }, { shell: 'sh', command: 'flow status' }]);
    const after = submit(created.data, { manifest, mode: 'status', ctx: ctxOf(later) });
    if (after.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(after.ack.entries.map((e) => e.state)).toEqual(['already-allowed', 'allowed']);
    expect(after.ack.state).toBe('granted');
  });

  it('the states follow the CURRENT policy: an already-allowed entry that later expires reads renew-needed', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status', limits: { expiresAt: NOW + 10 } }]);
    const manifest = manifestOf([entry(), entry({ id: 'b', text: 'flow list' })]);
    const created = submit(empty(), { manifest, ctx: ctxOf(policy) });
    if (created.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const later = submit(created.data, { manifest, mode: 'status', now: NOW + 11, ctx: ctxOf(policy) });
    if (later.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(later.ack.entries.map((e) => e.state)).toEqual(['renew-needed', 'waiting']);
  });

  it('every entry already allowed: decided, nothing stored, state granted, every entry already-allowed (also on --status)', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }, { shell: 'sh', template: TYPED }]);
    const manifest = manifestOf([entry(), entry({ id: 'b', text: 'flow show abc --json' })]);
    for (const mode of ['submit', 'status'] as const) {
      const r = submit(empty(), { manifest, mode, ctx: ctxOf(policy) });
      if (r.kind !== 'ack') {
        throw new Error('expected ack');
      }
      expect(r.ack.state).toBe('granted');
      expect(r.ack.setId).toBeUndefined();
      expect(r.ack.entries.map((e) => e.state)).toEqual(['already-allowed', 'already-allowed']);
      expect(r.data.sets).toHaveLength(0);
    }
  });

  it('an entry with another input rule is not "already allowed": the set is stored and waits for the owner', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status', input: TEXT8 }]);
    const r = submit(empty(), { manifest: manifestOf([entry({ stdin: stdinOf() })]), ctx: ctxOf(policy) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.created).toBe(true);
    expect(r.ack.state).toBe('open');
  });

  it('the file keeps which entries were already allowed, strictly: out of range or unsorted is refused', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }]);
    const created = submit(empty(), { ctx: ctxOf(policy) });
    if (created.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(created.data.sets[0]?.already).toEqual([1]);
    expect(parseAllowSetsData(JSON.parse(JSON.stringify(created.data)))).toEqual(created.data);
    const bad = JSON.parse(JSON.stringify(created.data));
    bad.sets[0].already = [3];
    expect(() => parseAllowSetsData(bad)).toThrow(/already/);
  });

  it('a set whose last entry is signed under other labels (also through a command alias) leaves the waiting list', () => {
    const aliases = [{ name: 'flow', text: '/usr/bin/flow' }];
    const manifest = manifestOf([entry({ text: '<@flow> show <e:name(dot)> --json' }), entry({ id: 'b', text: '<@flow> cancel <e:name(dot)>' })], { aliases });
    const before = policyOf([{ shell: 'sh', template: '<@flow> show <f:name(dot)> --json' }], { v: 6, aliases });
    const created = submit(empty(), { manifest, ctx: ctxOf(before) });
    if (created.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(created.ack.entries.map((e) => e.state)).toEqual(['already-allowed', 'waiting']);
    const after = { ...before, defaults: [...before.defaults, { shell: 'sh' as const, template: '/usr/bin/flow cancel <id:name(dot)>' }] };
    expect(openSetViews(created.data, ctxOf(before), 10).total).toBe(1);
    expect(openSetViews(created.data, ctxOf(after), 10)).toEqual({ total: 0, views: [] });
  });

  it('a set grants nothing: the policy is never modified by the computation of the states', () => {
    const policy = policyOf([{ shell: 'sh', template: TYPED }]);
    const before = JSON.stringify(policy);
    submit(empty(), { manifest: manifestOf([entry({ text: 'flow show abc --json' }), entry({ id: 'b', text: 'flow list' })]), ctx: ctxOf(policy) });
    expect(JSON.stringify(policy)).toBe(before);
  });
});
