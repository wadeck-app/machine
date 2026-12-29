import { isRecord } from './isRecord.js';
import { describe, expect, it } from 'vitest';
import { authorize, type PolicyBody, type PolicyEntry } from './policy.js';
import { parseManifest, type Manifest } from './manifest.js';
import {
  MAX_PENDING_SETS_PER_PEER,
  buildAllowSetResolve,
  buildAllowSetResolveAck,
  decideAllowSetRequest,
  decideAllowSetResolve,
  openSetViews,
  parseAllowSetAck,
  parseAllowSetResolve,
  parseAllowSetResolveAck,
  parseAllowSetsData,
  type AllowSetDecision,
  type AllowSetResolveDecision,
  type AllowSetsData,
  type EntryContext,
} from './allowSet.js';

// allow-set-request.md, slice 2 (the admin side): the entry states `renew-needed`, `different` and `declined`, the frame `allow-set-resolve`, the Deny of a
// set and the view of the open sets that `requests-list` carries. A set and a resolve GRANT NOTHING: only an admin-signed policy adds an entry (hard rule 4).

const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER_A = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER_B = '4b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;

const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'flow-status', shell: 'sh', text: 'flow status', ...over });
function manifestOf(entries: unknown[] = [entry(), entry({ id: 'flow-list', text: 'flow list' }), entry({ id: 'flow-show', text: 'flow show <flowId:name> --json' })]): Manifest {
  const r = parseManifest(JSON.stringify({ v: 1, name: 'task remote', tool: 'task 1', entries }), 'sh');
  if (!r.ok) {
    throw new Error(`test manifest invalid: ${r.errors.map((problem) => problem.message).join(' | ')}`);
  }
  return r.manifest;
}
const policyOf = (defaults: PolicyEntry[]): PolicyBody => ({ v: 1, target: SELF, version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 100_000, defaults, peers: {} });
const ctxOf = (policy: PolicyBody | undefined = undefined, over: Partial<EntryContext> = {}): EntryContext => ({ policy, peer: PEER_A, now: NOW, usage: () => 0, ...over });
const empty = (): AllowSetsData => ({ v: 1, sets: [] });
let counter = 0;
const newId = (): string => `0a4e28ba-2fa1-4d3b-a3f4-${String(++counter).padStart(12, '0')}`;

function submit(data: AllowSetsData, over: { peer?: string; manifest?: Manifest; ctx?: EntryContext; now?: number; mode?: 'submit' | 'status' } = {}): Extract<AllowSetDecision, { kind: 'ack' }> {
  const peer = over.peer ?? PEER_A;
  const d = decideAllowSetRequest({ data, peer: { id: peer, name: peer === PEER_A ? 'caller-a' : 'caller-b' }, mode: over.mode ?? 'submit', ttl: 86_400, manifest: over.manifest ?? manifestOf(), ctx: { ...(over.ctx ?? ctxOf()), peer, now: over.now ?? NOW }, newId });
  if (d.kind !== 'ack') {
    throw new Error(`expected an ack, got ${d.reason}`);
  }
  return d;
}

function resolve(data: AllowSetsData, over: { setId?: string; declined?: number[]; deny?: boolean; reason?: string; ctx?: EntryContext; now?: number } = {}): AllowSetResolveDecision {
  return decideAllowSetResolve({ data, setId: over.setId ?? (data.sets[0]?.id as string), declined: over.declined ?? [], deny: over.deny ?? false, ...(over.reason !== undefined ? { reason: over.reason } : {}), ctx: { ...(over.ctx ?? ctxOf()), now: over.now ?? NOW } });
}

describe('entry states renew-needed and different', () => {
  it('an entry that expired or ran out is renew-needed, with the note that the admin renews it', () => {
    const expired = policyOf([{ shell: 'sh', command: 'flow status', limits: { expiresAt: NOW - 1 } }]);
    const used = policyOf([{ shell: 'sh', command: 'flow status', limits: { maxCalls: 2 } }]);
    const a = submit(empty(), { ctx: ctxOf(expired) });
    const b = submit(empty(), { ctx: ctxOf(used, { usage: () => 2 }) });
    expect(a.ack.entries[0]).toMatchObject({ state: 'renew-needed', note: expect.stringMatching(/expired/) });
    expect(b.ack.entries[0]).toMatchObject({ state: 'renew-needed', note: expect.stringMatching(/limit/) });
    expect(a.ack.state).toBe('open');
  });

  it('the same text allowed under ANOTHER shell is different: it names the shell, the set stays open, nothing is granted', () => {
    const policy = policyOf([{ shell: 'bash', command: 'flow status' }]);
    const r = submit(empty(), { ctx: ctxOf(policy) });
    expect(r.ack.entries[0]).toMatchObject({ state: 'different', note: expect.stringMatching(/bash/) });
    expect(r.ack.entries[0]?.note).toMatch(/sh/);
    expect(r.ack.state).toBe('open');
    expect(authorize(policy, PEER_A, { shell: 'sh', command: 'flow status' }, NOW, () => 0, 'admin', undefined, 'posix').allowed).toBe(false);
  });

  it('an entry in force wins over a leftover note: it is already-allowed', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status', limits: { expiresAt: NOW - 1 } }, { shell: 'sh', command: 'flow status' }]);
    expect(submit(empty(), { ctx: ctxOf(policy) }).ack.entries[0]?.state).toBe('already-allowed');
  });
});

describe('allow-set-resolve frame', () => {
  it('builds and parses: a prefix or a full id, declined indexes, a deny with a reason', () => {
    const frame = buildAllowSetResolve({ id: '0a4e28ba', declined: [3, 1, 3], deny: false });
    expect(frame).toEqual({ type: 'allow-set-resolve', id: '0a4e28ba', declined: [1, 3] });
    expect(parseAllowSetResolve(frame)).toEqual({ ok: true, resolve: { id: '0a4e28ba', declined: [1, 3], deny: false, reason: undefined } });
    const deny = buildAllowSetResolve({ id: '0a4e28ba-2fa1', deny: true, reason: '  not now  ' });
    expect(parseAllowSetResolve(deny)).toEqual({ ok: true, resolve: { id: '0a4e28ba-2fa1', declined: [], deny: true, reason: 'not now' } });
  });

  it('is strict: unknown field, bad id, bad index, a deny with declined entries, a reason without a deny, a bad reason', () => {
    const base = { type: 'allow-set-resolve', id: '0a4e28ba' };
    expect(parseAllowSetResolve({ ...base, extra: 1 }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, id: 'zz' }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, declined: [0] }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, declined: [51] }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, declined: 'x' }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, declined: Array.from({ length: 51 }, (_, i) => i + 1) }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, deny: true, declined: [1] }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, reason: 'because' }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, deny: true, reason: 'x'.repeat(2000) }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, deny: 'yes' }).ok).toBe(false);
    expect(parseAllowSetResolve({ ...base, declined: [], deny: false }).ok).toBe(true);
    expect(parseAllowSetResolve(null).ok).toBe(false);
  });

  it('the acknowledgement is strict too', () => {
    const ack = buildAllowSetResolveAck({ id: '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab', name: 'task remote', state: 'partial', declined: [2] });
    expect(parseAllowSetResolveAck(ack)).toEqual({ ok: true, ack });
    expect(parseAllowSetResolveAck({ ...ack, state: 'nope' }).ok).toBe(false);
    expect(parseAllowSetResolveAck({ ...ack, extra: 1 }).ok).toBe(false);
    expect(parseAllowSetResolveAck({ ...ack, name: 'bad\u001b[0m' }).ok).toBe(false);
  });
});

describe('decideAllowSetResolve', () => {
  it('declined entries read declined to the caller; the others keep waiting; the set stays open while one waits', () => {
    const stored = submit(empty());
    const r = resolve(stored.data, { declined: [2] });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.changed).toBe(true);
    const status = submit(r.data, { mode: 'status' });
    expect(status.ack.entries.map((e) => e.state)).toEqual(['waiting', 'declined', 'waiting']);
    expect(status.ack.state).toBe('open');
  });

  it('a set whose every entry is allowed or declined is settled: partial when some are allowed, denied when none', () => {
    const stored = submit(empty());
    const all = resolve(stored.data, { declined: [1, 2, 3] });
    if (all.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(submit(all.data, { mode: 'status' }).ack.state).toBe('denied');
    // The admin signed entries 1 and 3 (the policy is now in force), declined 2.
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }, { shell: 'sh', template: 'flow show <flowId:name> --json' }]);
    const some = resolve(stored.data, { declined: [2], ctx: ctxOf(policy) });
    if (some.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const status = submit(some.data, { mode: 'status', ctx: ctxOf(policy) });
    expect(status.ack.entries.map((e) => e.state)).toEqual(['allowed', 'declined', 'allowed']);
    expect(status.ack.state).toBe('partial');
  });

  it('an entry declined and later allowed by a signed policy reads allowed: the policy wins, a resolve never takes a right back', () => {
    const stored = submit(empty());
    const r = resolve(stored.data, { declined: [1] });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }]);
    expect(submit(r.data, { mode: 'status', ctx: ctxOf(policy) }).ack.entries[0]?.state).toBe('allowed');
  });

  it('a settled set no longer counts against the 3 open sets of a peer', () => {
    let data = empty();
    for (let i = 0; i < MAX_PENDING_SETS_PER_PEER; i++) {
      data = submit(data, { manifest: manifestOf([entry({ id: 'a', text: `flow n${i}` })]) }).data;
    }
    const blocked = decideAllowSetRequest({ data, peer: { id: PEER_A, name: 'caller-a' }, mode: 'submit', ttl: 86_400, manifest: manifestOf([entry({ id: 'a', text: 'flow other' })]), ctx: ctxOf(), newId });
    expect(blocked.kind).toBe('refused');
    const r = resolve(data, { setId: data.sets[0]?.id as string, declined: [1] });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const again = decideAllowSetRequest({ data: r.data, peer: { id: PEER_A, name: 'caller-a' }, mode: 'submit', ttl: 86_400, manifest: manifestOf([entry({ id: 'a', text: 'flow other' })]), ctx: ctxOf(), newId });
    expect(again.kind).toBe('ack');
  });

  it('a Deny closes the set with the reason: every entry not allowed reads declined, the caller reads the reason, an allowed entry stays allowed', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }]);
    const stored = submit(empty());
    const r = resolve(stored.data, { deny: true, reason: 'not on this machine', ctx: ctxOf(policy) });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(r.ack).toMatchObject({ type: 'allow-set-resolve-ack', state: 'denied' });
    expect(r.set?.closed).toMatchObject({ state: 'denied', reason: 'not on this machine' });
    const status = submit(r.data, { mode: 'status', ctx: ctxOf(policy) });
    expect(status.ack.state).toBe('denied');
    expect(status.ack.reason).toBe('not on this machine');
    expect(status.ack.entries.map((e) => e.state)).toEqual(['allowed', 'declined', 'declined']);
    expect(parseAllowSetAck(status.ack).ok).toBe(true);
  });

  it('a Deny without a reason is allowed; after it the same manifest starts a NEW set (the caller may ask again)', () => {
    const stored = submit(empty());
    const r = resolve(stored.data, { deny: true });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(submit(r.data, { mode: 'status' }).ack.reason).toBeUndefined();
    const again = submit(r.data);
    expect(again.created).toBe(true);
    expect(again.ack.setId).not.toBe(stored.ack.setId);
  });

  it('refuses with the cause and the fix: unknown set, ambiguous prefix, index out of range, a set that already ended', () => {
    const stored = submit(empty());
    const other = submit(stored.data, { peer: PEER_B });
    const unknown = resolve(other.data, { setId: 'deadbeef' });
    expect(unknown).toMatchObject({ kind: 'refused', reason: 'unknown-set' });
    const ambiguous = resolve(other.data, { setId: '0a4e28ba' });
    expect(ambiguous).toMatchObject({ kind: 'refused', reason: 'ambiguous' });
    const range = resolve(other.data, { setId: other.data.sets[0]?.id as string, declined: [9] });
    expect(range).toMatchObject({ kind: 'refused', reason: 'bad-entry' });
    expect(range.kind === 'refused' && range.message).toMatch(/3 entries/);
    const denied = resolve(stored.data, { deny: true });
    if (denied.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const late = resolve(denied.data, { declined: [1] });
    expect(late).toMatchObject({ kind: 'refused', reason: 'set-closed' });
    expect(late.kind === 'refused' && late.message).toMatch(/denied/);
  });

  it('declined marks add up and a repeated mark changes nothing', () => {
    const stored = submit(empty());
    const a = resolve(stored.data, { declined: [1] });
    if (a.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const b = resolve(a.data, { declined: [1, 3] });
    if (b.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(b.data.sets[0]?.declined).toEqual([1, 3]);
    const c = resolve(b.data, { declined: [3] });
    if (c.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(c.changed).toBe(false);
  });

  it('grants nothing: the policy is not an input that changes, and authorize still refuses every command of the set', () => {
    const stored = submit(empty());
    const r = resolve(stored.data, { declined: [2] });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const policy = policyOf([{ shell: 'sh', command: 'flow other' }]);
    for (const command of ['flow status', 'flow list']) {
      expect(authorize(policy, PEER_A, { shell: 'sh', command }, NOW, () => 0, 'admin', undefined, 'posix').allowed).toBe(false);
    }
  });
});

describe('the store file with declined and denied', () => {
  it('round-trips the decision, and refuses a bad declined list or a bad denied mark loudly', () => {
    const stored = submit(empty());
    const r = resolve(stored.data, { declined: [2] });
    if (r.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(parseAllowSetsData(JSON.parse(JSON.stringify(r.data)))).toEqual(r.data);
    const denied = resolve(stored.data, { deny: true, reason: 'no' });
    if (denied.kind !== 'ack') {
      throw new Error('expected ack');
    }
    expect(parseAllowSetsData(JSON.parse(JSON.stringify(denied.data)))).toEqual(denied.data);
    const raw = JSON.parse(JSON.stringify(r.data)) as { sets: Array<Record<string, unknown>> };
    const firstSet = (doc: typeof raw): Record<string, unknown> => {
      const set = doc.sets[0];
      if (set === undefined) {
        throw new Error('the stored data has no set');
      }
      return set;
    };
    for (const bad of [[0], [4], [2, 2], ['1'], [3, 1]]) {
      const copy = JSON.parse(JSON.stringify(raw)) as typeof raw;
      firstSet(copy)['declined'] = bad;
      expect(() => parseAllowSetsData(copy)).toThrow(/allow-sets\.json cannot be used.*declined/);
    }
    const copy = JSON.parse(JSON.stringify(denied.data)) as typeof raw;
    const closed = firstSet(copy)['closed'];
    if (!isRecord(closed)) {
      throw new Error('the denied set has no closed record');
    }
    closed['reason'] = 'x'.repeat(5000);
    expect(() => parseAllowSetsData(copy)).toThrow(/allow-sets\.json cannot be used/);
  });
});

describe('openSetViews: what requests-list carries to the admin', () => {
  it('lists only the sets still waiting for a decision: not closed, not expired, not settled; the entries are the stored manifest', () => {
    const a = submit(empty());
    const b = submit(a.data, { peer: PEER_B, manifest: manifestOf([entry({ id: 'only', text: 'flow only' })]) });
    const c = submit(b.data, { manifest: manifestOf([entry({ id: 'gone', text: 'flow gone' })]) });
    const settled = resolve(c.data, { setId: c.ack.setId as string, declined: [1] });
    if (settled.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const denied = resolve(settled.data, { setId: b.ack.setId as string, deny: true });
    if (denied.kind !== 'ack') {
      throw new Error('expected ack');
    }
    const views = openSetViews(denied.data, ctxOf(), 10);
    expect(views.total).toBe(1);
    expect(views.views.map((v) => v.id)).toEqual([a.ack.setId]);
    const view = views.views[0];
    expect(view).toMatchObject({ peer: PEER_A, peerName: 'caller-a', name: 'task remote', declined: [] });
    expect(view?.digest).toBe(a.ack.digest);
    expect(JSON.stringify(view?.manifest)).toContain('flow show <flowId:name> --json');
    // Past its deadline a set is not offered to the admin.
    expect(openSetViews(denied.data, ctxOf(undefined, { now: NOW + 86_401 }), 10).total).toBe(0);
  });

  it('is bounded: at most `max` views, the total says how many there are', () => {
    let data = empty();
    for (const peer of ['3', '4', '5', '6'].map((p) => `${p}b4e28ba-2fa1-4d3b-a3f4-0123456789ab`)) {
      data = submit(data, { peer }).data;
    }
    const views = openSetViews(data, ctxOf(), 2);
    expect(views.views).toHaveLength(2);
    expect(views.total).toBe(4);
  });
});
