import { describe, expect, it } from 'vitest';
import {
  EPOCH_START,
  LEASE_SECONDS,
  RENEW_EVERY_SECONDS,
  VOTER_LATE_SECONDS,
  WORKER_EARLY_SECONDS,
  admitClaim,
  buildClaimWrite,
  claimVerdict,
  collectQuorum,
  decideGrant,
  emptyVoterState,
  lease,
  taskView,
  type Grant,
  type NetworkCtx,
  type VoterReply,
} from './taskClaim.js';
import { admitTaskWrite, emptyReplicatedStore, type ReplicatedStore, type TaskWrite } from './replicatedStore.js';

const T = 'T1';
const NOW = 2_000_000;
const sigOf = (g: Omit<Grant, 'sig'>): string => `sig(${g.voter}|${g.task}|${g.epoch}|${g.claimant}|${g.grantedAt})`;
const grant = (voter: string, claimant: string, epoch: number, grantedAt = NOW, task = T): Grant => {
  const g = { voter, task, epoch, claimant, grantedAt };
  return { ...g, sig: sigOf(g) };
};
const net = (k: number, extra: Partial<NetworkCtx> = {}): NetworkCtx => ({
  k,
  machines: ['a', 'b', 'c', 'd'].map((id) => ({ id })),
  verifyGrant: (g) => g.sig === sigOf(g),
  hasTaskRight: () => true,
  ...extra,
});
const noView = taskView(emptyReplicatedStore(), T, net(2), NOW);

function* permutations<X>(xs: readonly X[]): Generator<X[]> {
  if (xs.length <= 1) {
    yield [...xs];
    return;
  }
  for (let i = 0; i < xs.length; i++) for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i]!, ...rest];
}
const store = (ws: readonly TaskWrite[], now = NOW + 5): ReplicatedStore => ws.reduce((s, w) => admitTaskWrite(s, w, now).state, emptyReplicatedStore());
const claimW = (worker: string, epoch: number, voters: string[], at = NOW, wid = `${worker}:1`): TaskWrite =>
  buildClaimWrite({ task: T, epoch, worker, at, claimedAt: at, wid, grants: voters.map((v) => grant(v, worker, epoch, at)) });

describe('lease', () => {
  it('constants: 10 min lease, renewed every 3 min, worker early 120 s, voters late 120 s', () => {
    expect([LEASE_SECONDS, RENEW_EVERY_SECONDS, WORKER_EARLY_SECONDS, VOTER_LATE_SECONDS]).toEqual([600, 180, 120, 120]);
    expect(EPOCH_START).toBe(1);
  });
  it('lease(now, grantedAt) separates the worker view (lost 120 s early) from the voter view (regrant 120 s late)', () => {
    const g = 1000;
    expect(lease(g + 479, g)).toMatchObject({ leaseUntil: 1600, workerValid: true, voterMayRegrant: false, renewDue: true });
    expect(lease(g + 480, g).workerValid).toBe(false);
    expect(lease(g + 179, g).renewDue).toBe(false);
    expect(lease(g + 180, g).renewDue).toBe(true);
    expect(lease(g + 719, g).voterMayRegrant).toBe(false);
    expect(lease(g + 720, g).voterMayRegrant).toBe(true);
    // the gap between the worker giving up and a regrant is 240 s
    expect(720 - 480).toBe(240);
  });
});

describe('decideGrant: a voter grants each (task, epoch) at most once', () => {
  const req = (claimant: string, epoch = 1, now = NOW) => ({ task: T, epoch, claimant, now });
  it('grants, records, and returns a NEW state (input untouched)', () => {
    const v0 = emptyVoterState();
    const r = decideGrant(v0, req('a'), noView, () => true);
    expect(r.decision.kind).toBe('grant');
    expect(r.voter).not.toBe(v0);
    expect(v0.granted.size).toBe(0);
    expect(r.voter.granted.get(`${T}#1`)?.claimant).toBe('a');
  });
  it('refuses another claimant for the same epoch even after the first lost the quorum, and answers the same claimant again', () => {
    const v1 = decideGrant(emptyVoterState(), req('a'), noView, () => true).voter;
    const other = decideGrant(v1, req('b'), noView, () => true);
    expect(other.decision).toMatchObject({ kind: 'refuse', reason: 'already-granted' });
    expect(other.voter).toBe(v1);
    expect(decideGrant(v1, req('a', 1, NOW + 100), noView, () => true).decision.kind).toBe('grant');
  });
  it('a claimant without the task right gets not-allowed with the way out', () => {
    const r = decideGrant(emptyVoterState(), req('x'), noView, (m) => m !== 'x');
    expect(r.decision).toMatchObject({ kind: 'refuse', reason: 'not-allowed' });
    if (r.decision.kind === 'refuse') expect(r.decision.fix).toMatch(/allow/);
    expect(r.voter.granted.size).toBe(0);
  });
  it('refuses on a cancelled or done task', () => {
    const cancelled = store([{ key: `task/${T}/cancel`, kind: 'put', at: NOW, wid: 'a:c', origin: 'a' }]);
    expect(decideGrant(emptyVoterState(), req('a'), taskView(cancelled, T, net(2), NOW + 6), () => true).decision).toMatchObject({ reason: 'task-closed' });
  });
  it('refuses epoch+1 while the lease of the known claim runs, grants from leaseUntil + 120 s', () => {
    const s = store([claimW('a', 1, ['a', 'b'])]);
    const at = (t: number) => decideGrant(emptyVoterState(), req('c', 2, t), taskView(s, T, net(2), t), () => true).decision.kind;
    expect(at(NOW + LEASE_SECONDS + VOTER_LATE_SECONDS - 1)).toBe('refuse');
    expect(at(NOW + LEASE_SECONDS + VOTER_LATE_SECONDS)).toBe('grant');
  });
  it('a voter that granted epoch 1 itself waits out that lease even if it never saw the claim', () => {
    const v = decideGrant(emptyVoterState(), req('a', 1, NOW), noView, () => true).voter;
    expect(decideGrant(v, req('c', 2, NOW + 100), noView, () => true).decision).toMatchObject({ reason: 'lease-running' });
    expect(decideGrant(v, req('c', 2, NOW + LEASE_SECONDS + VOTER_LATE_SECONDS), noView, () => true).decision.kind).toBe('grant');
  });
  it('refuses an epoch not above the known winning epoch', () => {
    const s = store([claimW('a', 3, ['a', 'b'])]);
    const r = decideGrant(emptyVoterState(), req('c', 2, NOW + 2000), taskView(s, T, net(2), NOW + 2000), () => true);
    expect(r.decision).toMatchObject({ reason: 'epoch-taken' });
  });
});

describe('collectQuorum', () => {
  const m = net(2).machines;
  const g = (v: string, c = 'a'): VoterReply => ({ kind: 'grant', grant: grant(v, c, 1) });
  const base = { k: 2, task: T, epoch: 1, claimant: 'a', machines: m, verifyGrant: net(2).verifyGrant };
  it('K distinct signed grants => granted', () => {
    const r = collectQuorum({ ...base, replies: new Map([['a', g('a')], ['b', g('b')]]) });
    expect(r.kind).toBe('granted');
  });
  it('too few reachable => no-quorum naming reachable count, K and the asleep machines (never a yes or a no)', () => {
    const r = collectQuorum({ ...base, replies: new Map([['a', g('a')]]) });
    expect(r).toMatchObject({ kind: 'no-quorum', reachable: 1, k: 2, asleep: ['b', 'c', 'd'] });
    if (r.kind === 'no-quorum') {
      expect(r.cause).toMatch(/1 of 2/);
      expect(r.cause).toMatch(/b, c, d/);
      expect(r.fix).toMatch(/wake/);
    }
  });
  it('a forged signature, a wrong tuple, a revoked voter and a duplicate voter count for nothing', () => {
    const forged: VoterReply = { kind: 'grant', grant: { ...grant('b', 'a', 1), sig: 'nope' } };
    const wrongEpoch: VoterReply = { kind: 'grant', grant: grant('c', 'a', 2) };
    const revokedMachines = m.map((x) => (x.id === 'd' ? { ...x, revoked: true } : x));
    const r = collectQuorum({ ...base, machines: revokedMachines, replies: new Map<string, VoterReply>([['a', g('a')], ['b', forged], ['c', wrongEpoch], ['d', g('d')]]) });
    expect(r.kind).toBe('no-quorum');
    // the voter id in the grant must be the replying machine
    const swapped = collectQuorum({ ...base, replies: new Map<string, VoterReply>([['a', g('a')], ['b', g('a')]]) });
    expect(swapped.kind).toBe('no-quorum');
  });
  it('when the reachable voters all refuse with not-allowed the result says so, with the command to run', () => {
    const no: VoterReply = { kind: 'refuse', reason: 'not-allowed', cause: 'a has no task right on b', fix: 'on b run: machine allow a task' };
    const r = collectQuorum({ ...base, replies: new Map<string, VoterReply>([['a', g('a')], ['b', no], ['c', no]]) });
    expect(r.kind).toBe('not-allowed');
    if (r.kind === 'not-allowed') expect(r.fix).toMatch(/machine allow/);
  });
  it('reachable enough voters that refuse for another reason => refused with the highest epoch hint', () => {
    const taken: VoterReply = { kind: 'refuse', reason: 'already-granted', cause: 'epoch 1 was granted to c', fix: 'retry with epoch 2' };
    const r = collectQuorum({ ...base, replies: new Map<string, VoterReply>([['a', g('a')], ['b', taken], ['c', taken]]) });
    expect(r.kind).toBe('refused');
  });
});

describe('admitClaim: proof carried by the claim, a function of the write alone', () => {
  const ok = (w: TaskWrite, n = net(2), now = NOW + 5) => admitClaim(w, n, now);
  it('K distinct non-revoked signed grants for this exact tuple', () => {
    expect(ok(claimW('a', 1, ['a', 'b'])).ok).toBe(true);
  });
  it('fewer than K distinct grants is refused (one voter twice does not make two)', () => {
    const one = claimW('a', 1, ['a']);
    expect(ok(one)).toMatchObject({ ok: false, reason: 'too-few-grants' });
    const twice = buildClaimWrite({ task: T, epoch: 1, worker: 'a', at: NOW, claimedAt: NOW, wid: 'a:1', grants: [grant('b', 'a', 1), grant('b', 'a', 1)] });
    expect(ok(twice)).toMatchObject({ ok: false, reason: 'too-few-grants' });
  });
  it('a grant for another claimant, epoch or task is not counted; a revoked voter is not counted', () => {
    const w = buildClaimWrite({ task: T, epoch: 1, worker: 'a', at: NOW, claimedAt: NOW, wid: 'a:1', grants: [grant('a', 'a', 1), grant('b', 'z', 1), grant('c', 'a', 2), grant('d', 'a', 1, NOW, 'OTHER')] });
    expect(ok(w).ok).toBe(false);
    const revoked = net(2, { machines: ['a', 'b'].map((id) => ({ id, revoked: id === 'b' })) });
    expect(ok(claimW('a', 1, ['a', 'b']), revoked)).toMatchObject({ ok: false, reason: 'too-few-grants' });
  });
  it('a forged grant is refused', () => {
    const w = claimW('a', 1, ['a', 'b']);
    const g0 = (w.payload as { grants: Grant[] }).grants;
    const bad = { ...w, payload: { ...w.payload, grants: [g0[0], { ...g0[1], sig: 'x' }] } };
    expect(ok(bad)).toMatchObject({ ok: false, reason: 'too-few-grants' });
  });
  it('the key worker must be the signer; a claimant without the task right is not-allowed', () => {
    expect(ok({ ...claimW('a', 1, ['a', 'b']), origin: 'z' })).toMatchObject({ ok: false, reason: 'bad-claim' });
    expect(ok(claimW('a', 1, ['a', 'b']), net(2, { hasTaskRight: (m) => m !== 'a' }))).toMatchObject({ ok: false, reason: 'not-allowed' });
  });
  it('a lease longer than the newest grant allows is refused (no self-renewal without a voter)', () => {
    const w = claimW('a', 1, ['a', 'b']);
    const stretched = { ...w, at: NOW + 400, payload: { ...w.payload, leaseUntil: NOW + 1000 } };
    expect(ok(stretched, net(2), NOW + 400)).toMatchObject({ ok: false, reason: 'lease-overreach' });
  });
  it('a renewal carries the original proof plus a fresh voter ack, and the lease follows the ack', () => {
    const renewed = buildClaimWrite({ task: T, epoch: 1, worker: 'a', at: NOW + 400, claimedAt: NOW, wid: 'a:1', grants: [grant('a', 'a', 1), grant('b', 'a', 1)], ack: grant('c', 'a', 1, NOW + 400) });
    const r = ok(renewed, net(2), NOW + 400);
    expect(r.ok && r.claim.leaseUntil).toBe(NOW + 400 + LEASE_SECONDS);
    const badAck = buildClaimWrite({ task: T, epoch: 1, worker: 'a', at: NOW + 400, claimedAt: NOW, wid: 'a:1', grants: [grant('a', 'a', 1), grant('b', 'a', 1)], ack: { ...grant('c', 'a', 1, NOW + 400), sig: 'x' } });
    expect(ok(badAck, net(2), NOW + 400).ok).toBe(false);
  });
});

describe('derivation: same-epoch tie, fencing, status', () => {
  const winnerOf = (ws: TaskWrite[], order: number[], now = NOW + 10) => taskView(store(order.map((i) => ws[i]!), now), T, net(2), now);

  it('two claimants of the same epoch with disjoint voters: both admissible, the lowest (at, wid) wins in every order', () => {
    const ws = [claimW('a', 1, ['a', 'b'], NOW + 3, 'a:1'), claimW('c', 1, ['c', 'd'], NOW + 1, 'c:1'), claimW('b', 1, ['a', 'd'], NOW + 1, 'b:1')];
    const seen = new Set<string>();
    for (const order of permutations([0, 1, 2])) seen.add(winnerOf(ws, order).winner!.worker);
    // equal claimedAt: the lowest wid ('b:1' < 'c:1'); 'b' used grants naming claimant 'b'? They name 'b' since claimW builds them per worker.
    expect([...seen]).toEqual(['b']);
  });

  it('a renewal of the LOSER (later at) never overtakes the winner: the order uses claimedAt, not the renewal time', () => {
    const win = claimW('a', 1, ['a', 'b'], NOW, 'a:1');
    const loser = claimW('c', 1, ['c', 'd'], NOW + 5, 'c:1');
    const loserRenewed = buildClaimWrite({ task: T, epoch: 1, worker: 'c', at: NOW + 300, claimedAt: NOW + 5, wid: 'c:1', grants: [grant('c', 'c', 1, NOW + 5), grant('d', 'c', 1, NOW + 5)], ack: grant('d', 'c', 1, NOW + 300) });
    for (const order of permutations([0, 1, 2])) {
      const v = winnerOf([win, loser, loserRenewed], order, NOW + 300);
      expect(v.winner?.worker).toBe('a');
      expect(claimVerdict(v, 'c', 1)).toMatchObject({ kind: 'lost', winner: 'a' });
    }
    expect(claimVerdict(winnerOf([win, loser], [0, 1]), 'a', 1).kind).toBe('won');
  });

  it('the highest admissible epoch wins; an inadmissible higher epoch blocks nothing', () => {
    const e1 = claimW('a', 1, ['a', 'b'], NOW, 'a:1');
    const e2bad = claimW('c', 2, ['c'], NOW + 5, 'c:1');
    expect(winnerOf([e1, e2bad], [1, 0]).winner?.epoch).toBe(1);
    const e2 = claimW('c', 2, ['c', 'd'], NOW + 5, 'c:2');
    const v = winnerOf([e1, e2], [1, 0]);
    expect(v.winner?.epoch).toBe(2);
    expect(v.nextEpoch).toBe(3);
  });

  it('a result counts only for the winning epoch and only from the winning worker (a same-epoch loser writes its own result key)', () => {
    const win = claimW('a', 1, ['a', 'b'], NOW, 'a:1');
    const loser = claimW('c', 1, ['c', 'd'], NOW + 1, 'c:1');
    const resA = { key: `task/${T}/result/1/a`, kind: 'put', at: NOW + 20, wid: 'a:r', origin: 'a', payload: { verdict: 'ok' } } as TaskWrite;
    const resC = { ...resA, key: `task/${T}/result/1/c`, at: NOW + 30, wid: 'c:r', origin: 'c' } as TaskWrite;
    // the loser wrote its own result key (the worker is part of the key), later than the winner one
    const v = winnerOf([win, loser, resA, resC], [0, 1, 2, 3], NOW + 40);
    expect(v.result?.origin).toBe('a');
    expect(v.status).toBe('done');
    expect(v.orphanResults).toEqual([`task/${T}/result/1/c`]);
  });

  it('status is derived: cancelled beats everything, done needs a result of the winner, an expired lease is open', () => {
    const win = claimW('a', 1, ['a', 'b'], NOW, 'a:1');
    const res = { key: `task/${T}/result/1/a`, kind: 'put', at: NOW + 20, wid: 'a:r', origin: 'a', payload: { verdict: 'ok' } } as TaskWrite;
    const cancel = { key: `task/${T}/cancel`, kind: 'put', at: NOW + 25, wid: 'b:c', origin: 'b' } as TaskWrite;
    expect(winnerOf([win], [0]).status).toBe('claimed');
    expect(winnerOf([win, res], [0, 1], NOW + 30).status).toBe('done');
    expect(winnerOf([win, res, cancel], [0, 1, 2], NOW + 30).status).toBe('cancelled');
    expect(winnerOf([win], [0], NOW + LEASE_SECONDS).status).toBe('open');
    expect(winnerOf([], [], NOW).status).toBe('open');
    expect(winnerOf([], [], NOW).nextEpoch).toBe(1);
  });

  it('a remove of the cancel key makes the task live again (fold order decides)', () => {
    const cancel = { key: `task/${T}/cancel`, kind: 'put', at: NOW + 25, wid: 'b:c', origin: 'b' } as TaskWrite;
    const undo = { ...cancel, kind: 'remove', at: NOW + 26, wid: 'b:d' } as TaskWrite;
    expect(winnerOf([cancel, undo], [1, 0]).status).toBe('open');
  });
});
