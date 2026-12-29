import { describe, expect, it } from 'vitest';
import { buildRequestsListAnswer, parseRequestsListAnswer, REQUESTS_LIST_MAX_SETS, type RequestsListData } from './requestsList.js';
import { allowSetDigest, manifestToWire, type AllowSetView } from './allowSet.js';
import { parseManifest } from './manifest.js';
import { parseJsonObject } from './isRecord.js';

// allow-set-request.md, slice 2: `requests-list` carries the sets that wait for the owner (`sets`, whole or not at all), strictly parsed by the admin machine.

const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const ID = '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab';

function manifestOf(n = 2, name = 'task remote') {
  const entries = Array.from({ length: n }, (_, i) => ({ id: `e-${i + 1}`, shell: 'sh', text: `flow list ${'x'.repeat(i % 3)}${i}`, why: 'list the flows' }));
  const parsed = parseManifest(JSON.stringify({ v: 1, name, tool: 'task 1', entries }), 'sh');
  if (!parsed.ok) {
    throw new Error(parsed.errors.map((problem) => problem.message).join(' | '));
  }
  return parsed.manifest;
}
const manifestWire = (n = 2, name = 'task remote'): AllowSetView['manifest'] => manifestToWire(manifestOf(n, name));
const view = (over: Partial<AllowSetView> = {}): AllowSetView => ({ id: ID, peer: PEER, peerName: 'laptop', digest: allowSetDigest(manifestOf()), name: 'task remote', why: 'agent run', createdAt: 1_800_000_000, expiresAt: 1_800_086_400, declined: [], manifest: manifestWire(), ...over });
const bigView = (i: number): AllowSetView => view({ id: `0a4e28ba-2fa1-4d3b-a3f4-00000000000${i}`, name: `set ${i}`, digest: allowSetDigest(manifestOf(50, `set ${i}`)), manifest: manifestWire(50, `set ${i}`) });
const data = (over: Partial<RequestsListData> = {}): Omit<RequestsListData, 'id'> & { id: string } => ({ id: ID, machine: { uuid: SELF, name: 'thinkcentre' }, policyMode: 'admin', now: 1_800_000_100, chain: { ok: true }, pendingTotal: 0, allowedNow: 0, waiting: [], pending: [], ...over });

describe('requests-list answer: sets', () => {
  it('carries the open sets and reads them back: the manifest is re-parsed by the strict manifest parser', () => {
    const answer = buildRequestsListAnswer(data({ sets: [view()], setsTotal: 1 }), 1_000_000);
    const parsed = parseRequestsListAnswer(JSON.parse(JSON.stringify(answer)), ID);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(parsed.answer.sets).toHaveLength(1);
    expect(parsed.answer.sets?.[0]).toMatchObject({ id: ID, peer: PEER, peerName: 'laptop', name: 'task remote', why: 'agent run', declined: [], digest: allowSetDigest(manifestOf()) });
    expect(parsed.answer.sets?.[0]?.entries.map((e) => `${e.shell} ${e.text}`)).toEqual(['sh flow list 0', 'sh flow list x1']);
    expect(parsed.answer.setsTotal).toBe(1);
  });

  it('an answer without sets reads as before: no `sets` key appears', () => {
    const parsed = parseRequestsListAnswer(JSON.parse(JSON.stringify(buildRequestsListAnswer(data(), 1_000_000))), ID);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect('sets' in parsed.answer).toBe(false);
  });

  it('an answer with sets still holds every key an older reader requires (an older admin machine ignores `sets` and keeps working)', () => {
    const wire = parseJsonObject(JSON.stringify(buildRequestsListAnswer(data({ sets: [view()], setsTotal: 1 }), 1_000_000)), 'the parsed JSON');
    for (const key of ['type', 'id', 'machine', 'policyMode', 'now', 'chain', 'pendingTotal', 'allowedNow', 'waiting', 'pending', 'truncated']) {
      expect(wire).toHaveProperty(key);
    }
  });

  it('refuses a set that is not valid, loudly and as a whole (never a partial list): bad manifest, unknown key, bad digest, bad index in declined, too many sets', () => {
    const firstSet = (doc: { sets: Array<Record<string, unknown>> }): Record<string, unknown> => {
      const set = doc.sets[0];
      if (set === undefined) {
        throw new Error('the answer has no set');
      }
      return set;
    };
    const wire = (mutate: (set: Record<string, unknown>) => void): unknown => {
      const raw = JSON.parse(JSON.stringify(buildRequestsListAnswer(data({ sets: [view()], setsTotal: 1 }), 1_000_000))) as { sets: Array<Record<string, unknown>> };
      mutate(firstSet(raw));
      return raw;
    };
    const bad = (mutate: (set: Record<string, unknown>) => void): string => {
      const r = parseRequestsListAnswer(wire(mutate), ID);
      if (r.ok) {
        throw new Error('expected a refusal');
      }
      return r.message;
    };
    expect(bad((s) => { s.manifest = { v: 1, name: 'x', entries: [{ id: 'a', shell: 'sh', text: 'a <t:text>' }] }; })).toMatch(/a set/);
    expect(bad((s) => { s.extra = 1; })).toMatch(/a set/);
    expect(bad((s) => { s.digest = 'zz'; })).toMatch(/a set/);
    expect(bad((s) => { s.digest = 'b'.repeat(64); })).toMatch(/a set/);
    expect(bad((s) => { s.declined = [9]; })).toMatch(/a set/);
    expect(bad((s) => { s.declined = [2, 1]; })).toMatch(/a set/);
    expect(bad((s) => { s.peerName = 5; })).toMatch(/a set/);
    const many = JSON.parse(JSON.stringify(buildRequestsListAnswer(data({ sets: [view()], setsTotal: 1 }), 1_000_000))) as { sets: unknown[] };
    many.sets = Array.from({ length: REQUESTS_LIST_MAX_SETS + 1 }, () => view());
    expect(parseRequestsListAnswer(many, ID).ok).toBe(false);
    // The text is told as incompatible version: the admin machine runs another build than the target.
    expect(bad((s) => { s.manifest = 'nope'; })).toMatch(/incompatible version/);
  });

  it('display strings are reduced to printable ASCII (a control or bidi character becomes ?) and bounded', () => {
    const raw = JSON.parse(JSON.stringify(buildRequestsListAnswer(data({ sets: [view()], setsTotal: 1 }), 1_000_000))) as { sets: Array<Record<string, unknown>> };
    const first = raw.sets[0];
    if (first === undefined) {
      throw new Error('the answer has no set');
    }
    first['peerName'] = 'lap\u001b[31mtop‮';
    first['why'] = 'a'.repeat(500);
    const parsed = parseRequestsListAnswer(raw, ID);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(parsed.answer.sets?.[0]?.peerName).toBe('lap?[31mtop?');
    expect((parsed.answer.sets?.[0]?.why ?? '').length).toBeLessThanOrEqual(203);
  });

  it('sets are dropped whole when the frame is too large, the total says how many there were; the groups go first', () => {
    const big = Array.from({ length: 3 }, (_, i) => bigView(i));
    const one = Buffer.byteLength(JSON.stringify(buildRequestsListAnswer(data({ sets: [big[0] as AllowSetView], setsTotal: 3 }), 10_000_000)));
    const answer = buildRequestsListAnswer(data({ sets: big, setsTotal: 3 }), Math.floor(one * 1.5));
    expect(answer.sets?.length).toBe(1);
    expect(answer.setsTotal).toBe(3);
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(Math.floor(one * 1.5));
    // A frame too small for even one: no set, the total still says there were some, and the answer is still built.
    const none = buildRequestsListAnswer(data({ sets: big, setsTotal: 3 }), Math.floor(one * 0.5));
    expect(none.sets).toBeUndefined();
    expect(none.setsTotal).toBe(3);
  });

  it('a target that cannot read its sets file says so: setsError is carried, printable and bounded', () => {
    const answer = buildRequestsListAnswer(data({ setsError: 'allow-sets.json cannot be used (bad)' }), 1_000_000);
    const parsed = parseRequestsListAnswer(JSON.parse(JSON.stringify(answer)), ID);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(parsed.answer.setsError).toBe('allow-sets.json cannot be used (bad)');
  });
});
