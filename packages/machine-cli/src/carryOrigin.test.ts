import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SignedDocument } from '@wadeck-app/machine-core';
import {
  carryOutcomeOf,
  createCarryFanOut,
  markOriginApplied,
  originFile,
  originRows,
  originStatus,
  readOrigin,
  recordOriginCopy,
  type CarryFanOutDeps,
  type CarryPutResult,
} from './carryOrigin.js';
import type { DirectAttempt } from './directDelivery.js';

// carriers.md WP-11 / D-C38..D-C40: the origin hands a document to carriers after a failed direct delivery and keeps its own copy and the claims of the carriers.
// Fakes only: no peer is dialed.

const NOW = 1_800_000_000;
const ME = '11111111-1111-4111-8111-111111111111';
const TARGET = '22222222-2222-4222-8222-222222222222';
const C1 = '33333333-3333-4333-8333-333333333333';
const C2 = '44444444-4444-4444-8444-444444444444';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-origin-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const doc = (n: number, kind = 'policy', to = TARGET, expiresAt = NOW + 86_400): SignedDocument =>
  ({ body: { v: 2, kind, to, id: `id-${String(n).padStart(4, '0')}`, issuedAt: NOW - 100, expiresAt, payload: {} }, signature: 'sig' }) as unknown as SignedDocument;

const failed = (code: Extract<DirectAttempt, { ok: false }>['code'], refusal?: { reason: string; message: string }): Extract<DirectAttempt, { ok: false }> => ({ ok: false, code, cause: 'cause', ms: 1, ...(refusal ? { refusal } : {}) });

describe('carryOutcomeOf (which failed direct deliveries are carried)', () => {
  it('maps the reachability failures and the old build as the planner names them', () => {
    expect(carryOutcomeOf(failed('unreachable'))).toBe('unreachable');
    expect(carryOutcomeOf(failed('no-answer'))).toBe('no-answer');
    expect(carryOutcomeOf(failed('peer-too-old'))).toBe('peer-too-old');
  });
  it('a typed temporary refusal is deferred, a content refusal keeps its reason (it is not carried)', () => {
    expect(carryOutcomeOf(failed('refused', { reason: 'not-yet-valid', message: 'm' }))).toBe('deferred');
    expect(carryOutcomeOf(failed('refused', { reason: 'store-busy', message: 'm' }))).toBe('deferred');
    expect(carryOutcomeOf(failed('refused', { reason: 'waiting-predecessor', message: 'm' }))).toBe('deferred');
    expect(carryOutcomeOf(failed('refused', { reason: 'unverified', message: 'm' }))).toBe('unverified');
  });
  it('an unknown peer has no channel and nothing to carry; an unexpected answer is not carried', () => {
    expect(carryOutcomeOf(failed('unknown-peer'))).toBeUndefined();
    expect(carryOutcomeOf(failed('unexpected-answer'))).toBe('unexpected-answer');
  });
});

describe('the origin copy file', () => {
  const input = (n: number, over: Partial<Parameters<typeof recordOriginCopy>[1]> = {}) => ({ document: doc(n), toName: 'mac-m2', holders: [], ...over });

  it('is written 0600-style atomically, keeps the document and the sidecar, and reads back', () => {
    recordOriginCopy(dir, input(1, { sidecar: { kind: 'notice-recipients', noticeList: { body: { serial: 1 } } as never } }), NOW);
    const [entry] = readOrigin(dir, NOW);
    expect(entry?.meta).toMatchObject({ id: 'id-0001', to: TARGET, toName: 'mac-m2', kind: 'policy' });
    expect(entry?.document?.body.id).toBe('id-0001');
    expect(entry?.sidecar?.kind).toBe('notice-recipients');
    expect(JSON.parse(readFileSync(originFile(dir), 'utf8')).v).toBe(1);
  });

  it('the same document again merges the holders and keeps one entry', () => {
    recordOriginCopy(dir, input(1, { holders: [{ uuid: C1, name: 'thinkcentre', at: NOW }] }), NOW);
    recordOriginCopy(dir, input(1, { holders: [{ uuid: C2, name: 'yoga6', at: NOW + 5 }, { uuid: C1, name: 'thinkcentre', at: NOW + 5 }] }), NOW + 5);
    const entries = readOrigin(dir, NOW + 5);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.holders.map((h) => [h.name, h.at])).toEqual([['thinkcentre', NOW + 5], ['yoga6', NOW + 5]]);
  });

  it('a damaged file is an error that names the file and the fix, never an empty list', () => {
    writeFileSync(originFile(dir), '{ not json');
    expect(() => readOrigin(dir, NOW)).toThrow(/carry-origin\.json.*not valid JSON.*move it aside/s);
    expect(() => recordOriginCopy(dir, input(1), NOW)).toThrow(/carry-origin\.json/);
    expect(readFileSync(originFile(dir), 'utf8')).toBe('{ not json');
  });

  it('a newer file version is refused and left untouched', () => {
    writeFileSync(originFile(dir), JSON.stringify({ v: 9, entries: [] }));
    expect(() => readOrigin(dir, NOW)).toThrow(/version 9.*machine cli update/s);
  });

  it('applied keeps the facts and drops the document and the sidecar; expired ones are kept a week for the display, then dropped', () => {
    recordOriginCopy(dir, input(1, { sidecar: { kind: 'notice-recipients', noticeList: { body: { serial: 1 } } as never } }), NOW);
    recordOriginCopy(dir, input(2, { document: doc(2, 'policy', TARGET, NOW + 10) }), NOW);
    const changed = markOriginApplied(dir, ['id-0001'], NOW + 1);
    expect(changed.map((c) => [c.meta.id, c.sidecar?.kind])).toEqual([['id-0001', 'notice-recipients']]);
    const entries = readOrigin(dir, NOW + 1);
    expect(entries.find((e) => e.meta.id === 'id-0001')).toMatchObject({ applied: { at: NOW + 1 } });
    expect(entries.find((e) => e.meta.id === 'id-0001')?.document).toBeUndefined();
    expect(entries.find((e) => e.meta.id === 'id-0001')?.sidecar).toBeUndefined();
    // Past the expiry the entry stays (shown as expired), a week later it is gone.
    expect(readOrigin(dir, NOW + 1000).map((e) => e.meta.id).sort()).toEqual(['id-0001', 'id-0002']);
    recordOriginCopy(dir, input(3, { document: doc(3, 'policy', TARGET, NOW + 9 * 86_400) }), NOW + 8 * 86_400);
    expect(readOrigin(dir, NOW + 8 * 86_400).map((e) => e.meta.id)).toEqual(['id-0003']);
  });

  it('marking an unknown id changes nothing and does not create the file', () => {
    expect(markOriginApplied(dir, ['nope'], NOW)).toEqual([]);
    expect(existsSync(originFile(dir))).toBe(false);
  });
});

describe('originRows (what the admin sees per document)', () => {
  const row = (n: number, over: Partial<Parameters<typeof recordOriginCopy>[1]> = {}, at = NOW) => {
    recordOriginCopy(dir, { document: doc(n), toName: 'mac-m2', holders: [], ...over }, at);
    return originRows(readOrigin(dir, at), at);
  };

  it('sent: signed, no carrier claims it', () => {
    expect(row(1)[0]).toMatchObject({ state: 'sent', toName: 'mac-m2', kind: 'policy', heldBy: [] });
  });
  it('held: named carriers, as a claim', () => {
    const r = row(1, { holders: [{ uuid: C1, name: 'thinkcentre', at: NOW }] })[0];
    expect(r).toMatchObject({ state: 'held', heldBy: ['thinkcentre'] });
    expect(r?.text).toBe('policy held by thinkcentre (reported by them), not applied yet');
  });
  it('applied only after a verified ack (markOriginApplied)', () => {
    row(1, { holders: [{ uuid: C1, name: 'thinkcentre', at: NOW }] });
    markOriginApplied(dir, ['id-0001'], NOW + 3);
    expect(originRows(readOrigin(dir, NOW + 3), NOW + 3)[0]).toMatchObject({ state: 'applied' });
  });
  it('expired: with the fix', () => {
    recordOriginCopy(dir, { document: doc(1, 'policy', TARGET, NOW + 10), toName: 'mac-m2', holders: [] }, NOW);
    const r = originRows(readOrigin(dir, NOW + 100), NOW + 100)[0];
    expect(r).toMatchObject({ state: 'expired' });
    expect(r?.warn).toMatch(/expired without an acknowledgement.*machine admin distribute mac-m2/);
  });
  it('a restriction or a revocation without an ack after 24 h, and 10 days before its end, warns', () => {
    recordOriginCopy(dir, { document: doc(1, 'policy-op', TARGET, NOW + 20 * 86_400), toName: 'mac-m2', holders: [] }, NOW);
    expect(originRows(readOrigin(dir, NOW + 3600), NOW + 3600)[0]?.warn).toBeUndefined();
    expect(originRows(readOrigin(dir, NOW + 90_000), NOW + 90_000)[0]?.warn).toMatch(/no acknowledgement from mac-m2 after 24 h.*machine admin distribute mac-m2/);
    expect(originRows(readOrigin(dir, NOW + 12 * 86_400), NOW + 12 * 86_400)[0]?.warn).toMatch(/expires in 8 days/);
  });
  it('a plain allow without an ack does not warn before its expiry', () => {
    expect(originRows(readOrigin(dir, NOW), NOW)).toEqual([]);
    recordOriginCopy(dir, { document: doc(1, 'policy', TARGET, NOW + 20 * 86_400), toName: 'mac-m2', holders: [] }, NOW);
    expect(originRows(readOrigin(dir, NOW + 90_000), NOW + 90_000)[0]?.warn).toBeUndefined();
  });
});

describe('the fan-out (hand-over at signing)', () => {
  interface Fixture {
    puts: Array<{ peer: string; id: string }>;
    deps: CarryFanOutDeps;
    results: Record<string, CarryPutResult>;
    logs: string[];
  }
  function fixture(over: { peers?: string[]; results?: Record<string, CarryPutResult>; revoked?: string[] } = {}): Fixture {
    const names: Record<string, string> = { [C1]: 'thinkcentre', [C2]: 'yoga6', [TARGET]: 'mac-m2' };
    const results: Record<string, CarryPutResult> = { [C1]: { status: 'stored' }, [C2]: { status: 'stored' }, ...(over.results ?? {}) };
    const puts: Fixture['puts'] = [];
    const logs: string[] = [];
    const deps: CarryFanOutDeps = {
      configDir: dir,
      origin: ME,
      now: () => NOW,
      peers: () => (over.peers ?? [C1, C2, TARGET]).map((uuid) => ({ uuid, name: names[uuid] ?? uuid })),
      isRevoked: (uuid) => (over.revoked ?? []).includes(uuid),
      putTo: async (peer, document) => {
        puts.push({ peer: peer.uuid, id: document.body.id });
        return results[peer.uuid] ?? { status: 'failed', message: 'unknown peer' };
      },
      log: (l) => void logs.push(l),
    };
    return { puts, deps, results, logs };
  }
  const ask = (document: SignedDocument, outcome: string, sidecar?: Parameters<ReturnType<typeof createCarryFanOut>['handOver']>[0]['sidecar']) => ({ to: { uuid: document.body.to, name: 'mac-m2' }, document, outcome, ...(sidecar ? { sidecar } : {}) });

  it('hands an unreachable target document to the other trusted peers, never to the addressee, and keeps its own copy with the claims', async () => {
    const fx = fixture();
    const r = await createCarryFanOut(fx.deps).handOver(ask(doc(1), 'unreachable'));
    expect(fx.puts.map((p) => p.peer).sort()).toEqual([C1, C2].sort());
    expect(r).toMatchObject({ carried: true, noPeer: false });
    expect(r.holders.map((h) => h.name).sort()).toEqual(['thinkcentre', 'yoga6']);
    const [entry] = readOrigin(dir, NOW);
    expect(entry?.document?.body.id).toBe('id-0001');
    expect(entry?.holders.map((h) => h.name).sort()).toEqual(['thinkcentre', 'yoga6']);
  });

  it('a duplicate answer is a holder as well; a refusal and a failed dial are named with the cause and are not holders', async () => {
    const fx = fixture({ results: { [C1]: { status: 'duplicate' }, [C2]: { status: 'refused', reason: 'quota', message: 'the store of yoga6 is full of restrictions: free it or use another machine' } } });
    const r = await createCarryFanOut(fx.deps).handOver(ask(doc(1), 'no-answer'));
    expect(r.holders.map((h) => h.name)).toEqual(['thinkcentre']);
    expect(r.refusals).toEqual([{ uuid: C2, name: 'yoga6', cause: expect.stringContaining('quota') }]);
    expect(readOrigin(dir, NOW)[0]?.holders.map((h) => h.name)).toEqual(['thinkcentre']);
  });

  it('a content refusal by the target is not carried: no dial, no origin copy', async () => {
    const fx = fixture();
    const r = await createCarryFanOut(fx.deps).handOver(ask(doc(1), 'unverified'));
    expect(fx.puts).toEqual([]);
    expect(r).toMatchObject({ carried: false });
    expect(r.skipped?.reason).toBe('refused');
    expect(existsSync(originFile(dir))).toBe(false);
  });

  it('admin-key-copy is never carried', async () => {
    const fx = fixture();
    const r = await createCarryFanOut(fx.deps).handOver(ask(doc(1, 'admin-key-copy'), 'unreachable'));
    expect(fx.puts).toEqual([]);
    expect(r.skipped?.reason).toBe('not-carried-kind');
  });

  it('no other peer: only this machine holds it, said with the fix; the copy is kept', async () => {
    const fx = fixture({ peers: [TARGET] });
    const r = await createCarryFanOut(fx.deps).handOver(ask(doc(1), 'unreachable'));
    expect(r).toMatchObject({ carried: true, noPeer: true, holders: [] });
    expect(r.message).toMatch(/only this machine holds.*machine admin distribute/);
    expect(readOrigin(dir, NOW)).toHaveLength(1);
  });

  it('a revoked addressee is not carried for', async () => {
    const fx = fixture({ revoked: [TARGET] });
    const r = await createCarryFanOut(fx.deps).handOver(ask(doc(1), 'unreachable'));
    expect(fx.puts).toEqual([]);
    expect(r.skipped?.reason).toBe('revoked-addressee');
  });

  it('a peer that could not be dialed is not dialed again for the next document of the same run', async () => {
    const fx = fixture({ results: { [C1]: { status: 'failed', message: 'no connection to thinkcentre within 4000 ms', unreachable: true } } });
    const fanOut = createCarryFanOut(fx.deps);
    await fanOut.handOver(ask(doc(1), 'unreachable'));
    await fanOut.handOver(ask(doc(2), 'unreachable'));
    expect(fx.puts.filter((p) => p.peer === C1)).toHaveLength(1);
    expect(fx.puts.filter((p) => p.peer === C2)).toHaveLength(2);
  });

  it('the origin copy is written BEFORE the first dial (a crash while dialing loses nothing)', async () => {
    const fx = fixture();
    let seen = false;
    const base = fx.deps.putTo;
    fx.deps.putTo = async (p, d) => {
      seen ||= readOrigin(dir, NOW).some((e) => e.meta.id === d.body.id);
      return base(p, d);
    };
    await createCarryFanOut(fx.deps).handOver(ask(doc(1), 'unreachable'));
    expect(seen).toBe(true);
  });

  it('a copy that cannot be written is a problem in the answer, the hand-over still happens', async () => {
    const fx = fixture();
    writeFileSync(originFile(dir), '{ not json');
    const r = await createCarryFanOut(fx.deps).handOver(ask(doc(1), 'unreachable'));
    expect(r.problem).toMatch(/carry-origin\.json/);
    expect(r.holders).toHaveLength(2);
  });

  it('a stored document keeps the sidecar for the notices', async () => {
    const fx = fixture();
    await createCarryFanOut(fx.deps).handOver(ask(doc(1), 'unreachable', { kind: 'notice-recipients', noticeList: { body: { serial: 3 } } as never }));
    expect(readOrigin(dir, NOW)[0]?.sidecar?.kind).toBe('notice-recipients');
  });
});

describe('originStatus (machine status rows)', () => {
  it('nothing signed here: no line at all', () => {
    expect(originStatus(dir, NOW)).toEqual({ lines: [], rows: [] });
  });

  it('one line per live document, `held by` as a claim; applied ones are not listed; an expired one is a [warn] with the fix', () => {
    recordOriginCopy(dir, { document: doc(1), toName: 'mac-m2', holders: [{ uuid: C1, name: 'thinkcentre', at: NOW }] }, NOW);
    recordOriginCopy(dir, { document: doc(2), toName: 'mac-m2', holders: [] }, NOW);
    recordOriginCopy(dir, { document: doc(3, 'policy', TARGET, NOW + 10), toName: 'mac-m2', holders: [] }, NOW);
    markOriginApplied(dir, ['id-0002'], NOW);
    const s = originStatus(dir, NOW + 100);
    expect(s.lines).toEqual([
      'carry: for mac-m2: policy held by thinkcentre (reported by them), not applied yet',
      '[warn] mac-m2: the policy signed here expired without an acknowledgement, so mac-m2 did not apply it. Fix: run `machine admin distribute mac-m2` (it asks the admin passphrase and signs fresh documents)',
    ]);
    expect(s.rows.map((r) => r.state).sort()).toEqual(['applied', 'expired', 'held']);
  });

  it('a damaged file is one [warn] with the file and the fix', () => {
    writeFileSync(originFile(dir), '{ nope');
    const s = originStatus(dir, NOW);
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toMatch(/^\[warn\] .*carry-origin\.json.*not valid JSON/);
  });
});
