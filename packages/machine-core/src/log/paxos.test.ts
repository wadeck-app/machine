import { describe, expect, it } from 'vitest';
import { cmd, GENESIS, makeCluster, nextValue, type Cluster, type Node } from './testCluster.js';
import { compareBallots } from './ballot.js';
import { verifyCertificate } from './certificate.js';
import { EquivocationDetector } from './equivocation.js';
import { hashSlotValue } from './slotValue.js';
import { signAccepted } from './accepted.js';
import { Voter } from './voter.js';

// Single-decree Paxos per slot (ordered-log.md section 5). Pure: stores and network are injected, the "network ordering" is the order of the test calls.

async function decideEverywhere(c: Cluster, outcome: { certificate: never; value: never } | { certificate: unknown; value: unknown }): Promise<void> {
  for (const id of c.ids) await c.node(id).log.decide((outcome.value as { index: number }).index, outcome.certificate as never, outcome.value as never);
}

async function runOnce(c: Cluster, proposer: string, proposalId: string, reachable?: readonly string[]) {
  const p = c.node(proposer);
  const value = await nextValue(p, c.clock.now, proposalId);
  const t = c.transport(proposer, reachable);
  const prep = await p.proposer.prepare(value.index, t, value);
  if (prep.kind !== 'ready') {
    return { prep, acc: undefined, value };
  }
  const acc = await p.proposer.accept(value.index, prep.ballot, prep.value, t);
  return { prep, acc, value };
}

describe.each([3, 5])('happy path with %i voters', (n) => {
  it('decides, the certificate verifies for anyone with the directory, and the chain links by prev', async () => {
    const c = makeCluster(n);
    const r1 = await runOnce(c, 'm1', 'm1:a');
    expect(r1.acc?.kind).toBe('decided');
    if (r1.acc?.kind !== 'decided') {
      return;
    }
    expect(verifyCertificate(r1.acc.certificate, { votingSet: c.ids, resolveKey: c.resolveKey, value: r1.acc.value })).toEqual({ ok: true, signers: expect.any(Array) });
    await decideEverywhere(c, r1.acc);
    const r2 = await runOnce(c, 'm2', 'm2:b');
    expect(r2.value.index).toBe(2);
    expect(r2.value.prev).toBe(hashSlotValue(r1.acc.value));
    expect(r2.acc?.kind).toBe('decided');
    for (const id of c.ids) expect(await c.node(id).log.decidedCursor()).toBe(1);
  });
});

describe('minority', () => {
  it('cannot decide: 2 of 5 reachable gives no-quorum naming the missing machines and nothing is decided', async () => {
    const c = makeCluster(5);
    const { prep } = await runOnce(c, 'm1', 'm1:a', ['m1', 'm2']);
    expect(prep.kind).toBe('no-quorum');
    if (prep.kind !== 'no-quorum') {
      return;
    }
    expect(prep.needed).toBe(3);
    expect(prep.reachable).toBe(2);
    expect(prep.missing).toEqual(['m3', 'm4', 'm5']);
    expect(prep.fix).toMatch(/wake|start/i);
    expect(await c.node('m1').log.decidedCursor()).toBe(0);
  });

  it('the cause tells a refusal from a silence and the fix promises no retry', async () => {
    const c = makeCluster(3);
    const first = await runOnce(c, 'm1', 'm1:a');
    if (first.acc?.kind !== 'decided') {
      throw new Error('expected decided');
    }
    // only m1 learns slot 1: m2 refuses slot 2, m3 is not reached
    await c.node('m1').log.decide(1, first.acc.certificate, first.acc.value);
    const { prep } = await runOnce(c, 'm1', 'm1:b', ['m1', 'm2']);
    if (prep.kind !== 'no-quorum') {
      throw new Error(`expected no-quorum, got ${prep.kind}`);
    }
    expect(prep.cause).toMatch(/refused by: m2: previous-not-decided \(/);
    expect(prep.cause).toMatch(/no usable answer from: m3$/);
    expect(prep.fix).not.toMatch(/stays pending|nothing is lost/);
  });

  it('accepts reaching only a minority do not decide', async () => {
    const c = makeCluster(5);
    const p = c.node('m1');
    const value = await nextValue(p, c.clock.now, 'm1:a');
    const prep = await p.proposer.prepare(1, c.transport('m1'), value);
    if (prep.kind !== 'ready') {
      throw new Error('expected ready');
    }
    const acc = await p.proposer.accept(1, prep.ballot, prep.value, c.transport('m1', ['m1', 'm2']));
    expect(acc.kind).toBe('no-quorum');
  });
});

describe('adoption', () => {
  it('a later proposer MUST propose the value accepted at the highest ballot, not its own', async () => {
    const c = makeCluster(3);
    // P1 prepares everywhere, but its accept reaches only m1 (m2 and m3 unreachable): m1 holds v1 at ballot b1, nothing decided.
    const p1 = c.node('m1');
    const v1 = await nextValue(p1, c.clock.now, 'm1:first');
    const prep1 = await p1.proposer.prepare(1, c.transport('m1'), v1);
    if (prep1.kind !== 'ready') {
      throw new Error('expected ready');
    }
    const acc1 = await p1.proposer.accept(1, prep1.ballot, prep1.value, c.transport('m1', ['m1']));
    expect(acc1.kind).toBe('no-quorum');
    // P2 wants its own value but reaches m1 and m3: it learns v1 from m1.
    const p2 = c.node('m2');
    const v2 = await nextValue(p2, c.clock.now, 'm2:second');
    const prep2 = await p2.proposer.prepare(1, c.transport('m2', ['m1', 'm2', 'm3']), v2, { seenCounter: prep1.ballot.counter });
    expect(prep2.kind).toBe('ready');
    if (prep2.kind !== 'ready') {
      return;
    }
    expect(prep2.adopted).toBe(true);
    expect(prep2.value.command.proposalId).toBe('m1:first');
    const acc2 = await p2.proposer.accept(1, prep2.ballot, prep2.value, c.transport('m2'));
    expect(acc2.kind).toBe('decided');
    if (acc2.kind === 'decided') {
      expect(acc2.value.command.proposalId).toBe('m1:first');
    }
  });

  it('adopts the value of the HIGHEST accepted ballot among the promises', async () => {
    const c = makeCluster(3);
    const mk = async (id: string, pid: string) => nextValue(c.node(id), c.clock.now, pid);
    // m1 (ballot 1) and m3 (ballot 2) each get one accept on different voters.
    const pa = c.node('m1');
    const va = await mk('m1', 'low');
    const a = await pa.proposer.prepare(1, c.transport('m1', ['m1']), va);
    // a single reachable voter is not a majority: use direct voter calls to place the accepts
    expect(a.kind).toBe('no-quorum');
    const b1 = { counter: 1, proposer: 'm1' };
    const b2 = { counter: 2, proposer: 'm3' };
    await c.node('m1').voter.handlePrepare({ slot: 1, ballot: b1 });
    await c.node('m1').voter.handleAccept({ slot: 1, ballot: b1, value: va });
    await c.node('m2').voter.handlePrepare({ slot: 1, ballot: b2 });
    const vb = await mk('m3', 'high');
    await c.node('m2').voter.handleAccept({ slot: 1, ballot: b2, value: vb });
    const p4 = c.node('m3');
    const prep = await p4.proposer.prepare(1, c.transport('m3', ['m1', 'm2', 'm3']), await mk('m3', 'own'), { seenCounter: 5 });
    expect(prep.kind).toBe('ready');
    if (prep.kind === 'ready') {
      expect(prep.value.command.proposalId).toBe('high');
    }
  });
});

describe('dueling proposers with injected ordering', () => {
  it('the higher ballot wins, the loser is nacked, retries with a higher counter and learns the decision', async () => {
    const c = makeCluster(3);
    const p1 = c.node('m1');
    const p2 = c.node('m2');
    const v1 = await nextValue(p1, c.clock.now, 'm1:x');
    const v2 = await nextValue(p2, c.clock.now, 'm2:y');
    const prep1 = await p1.proposer.prepare(1, c.transport('m1'), v1);
    const prep2 = await p2.proposer.prepare(1, c.transport('m2'), v2, { seenCounter: 1 });
    if (prep1.kind !== 'ready' || prep2.kind !== 'ready') {
      throw new Error('expected both ready');
    }
    expect(compareBallots(prep2.ballot, prep1.ballot)).toBeGreaterThan(0);
    // P1's accept arrives AFTER P2's prepare: every voter refuses it.
    const acc1 = await p1.proposer.accept(1, prep1.ballot, prep1.value, c.transport('m1'));
    expect(acc1.kind).toBe('nacked');
    if (acc1.kind === 'nacked') {
      expect(compareBallots(acc1.highest, prep2.ballot)).toBe(0);
    }
    const acc2 = await p2.proposer.accept(1, prep2.ballot, prep2.value, c.transport('m2'));
    expect(acc2.kind).toBe('decided');
    // P1 retries above what it saw: adoption hands it the decided value (nothing else can be decided).
    const retry = await p1.proposer.prepare(1, c.transport('m1'), v1, { seenCounter: prep2.ballot.counter });
    expect(['ready', 'decided']).toContain(retry.kind);
    if (retry.kind === 'ready') {
      expect(retry.value.command.proposalId).toBe('m2:y');
    }
  });
});

describe('persist before reply (crash safety)', () => {
  it('a restart keeps the promise: after a crash between persist and reply a lower ballot is still refused', async () => {
    const c = makeCluster(3);
    const high = { counter: 5, proposer: 'm2' };
    // the reply is lost (crash after the store write): the caller never sees it
    c.node('m1').voterStore.afterSave = () => {
      throw new Error('simulated crash after persist');
    };
    await expect(c.node('m1').voter.handlePrepare({ slot: 1, ballot: high })).rejects.toThrow(/simulated crash/);
    c.node('m1').voterStore.afterSave = undefined;
    const restarted = c.restart('m1');
    const low = await restarted.voter.handlePrepare({ slot: 1, ballot: { counter: 4, proposer: 'm3' } });
    expect(low.kind).toBe('nack');
    if (low.kind === 'nack') {
      expect(low.promised).toEqual(high);
    }
  });

  it('a failing store means NO reply: the error reaches the caller and nothing is promised', async () => {
    const c = makeCluster(3);
    c.node('m1').voterStore.failSave = true;
    await expect(c.node('m1').voter.handlePrepare({ slot: 1, ballot: { counter: 1, proposer: 'm2' } })).rejects.toThrow(/persist/i);
    c.node('m1').voterStore.failSave = false;
    expect((await c.node('m1').voterStore.load(1))?.promised).toBeUndefined();
  });

  it('the ballot counter is persisted before use and never reused, also across a restart', async () => {
    const c = makeCluster(3);
    const first = await c.node('m1').proposer.beginBallot();
    expect(await c.node('m1').counterStore.load()).toBe(first.counter);
    const restarted = c.restart('m1');
    const second = await restarted.proposer.beginBallot();
    expect(second.counter).toBeGreaterThan(first.counter);
    c.node('m1').counterStore.failSave = true;
    await expect(c.node('m1').proposer.beginBallot()).rejects.toThrow(/persist/i);
  });
});

describe('equivocation', () => {
  it('two signed accepted for the same voter, slot and ballot with different values are a proof', async () => {
    const c = makeCluster(3);
    const key = c.keys.get('m2')!.privateKeyPkcs8;
    const ballot = { counter: 1, proposer: 'm1' };
    const a = signAccepted({ slot: 1, ballot, valueHash: 'h1', by: 'm2' }, key);
    const b = signAccepted({ slot: 1, ballot, valueHash: 'h2', by: 'm2' }, key);
    const d = new EquivocationDetector(c.resolveKey);
    expect(d.observe(a)).toEqual({ kind: 'ok' });
    expect(d.observe(a)).toEqual({ kind: 'ok' });
    const r = d.observe(b);
    expect(r.kind).toBe('equivocation');
    if (r.kind === 'equivocation') {
      expect(r.voter).toBe('m2');
      expect(r.message).toMatch(/persisted state|lost|restored/i);
      expect(r.first.body.valueHash).toBe('h1');
    }
  });

  it('an unverifiable signature is refused, never recorded', () => {
    const c = makeCluster(3);
    const ballot = { counter: 1, proposer: 'm1' };
    const forged = signAccepted({ slot: 1, ballot, valueHash: 'h1', by: 'm2' }, c.keys.get('m3')!.privateKeyPkcs8);
    const r = new EquivocationDetector(c.resolveKey).observe(forged);
    expect(r.kind).toBe('invalid');
  });
});

describe('first-accept validation of at', () => {
  it('refuses at beyond the skew setting (both directions) and names the fix', async () => {
    const c = makeCluster(3);
    const ballot = { counter: 1, proposer: 'm1' };
    const base = await nextValue(c.node('m1'), c.clock.now, 'm1:a');
    for (const at of [c.clock.now + 121, c.clock.now - 121]) {
      const r = await c.node('m2').voter.handleAccept({ slot: 1, ballot, value: { ...base, at } });
      expect(r.kind).toBe('refuse');
      if (r.kind === 'refuse') {
        expect(r.reason).toBe('at-skew');
        expect(r.fix).toMatch(/clock/i);
      }
    }
    const ok = await c.node('m3').voter.handleAccept({ slot: 1, ballot, value: { ...base, at: c.clock.now + 120 } });
    expect(ok.kind).toBe('accepted');
  });

  it('the skew bound is read from the injected setting at each call', async () => {
    const c = makeCluster(3);
    const base = await nextValue(c.node('m1'), c.clock.now, 'm1:a');
    c.clock.skew = 5;
    const r = await c.node('m2').voter.handleAccept({ slot: 1, ballot: { counter: 1, proposer: 'm1' }, value: { ...base, at: c.clock.now + 6 } });
    expect(r.kind === 'refuse' && r.reason).toBe('at-skew');
  });

  it('refuses at below the previous decided slot at (monotone), including slot 1 versus genesis', async () => {
    const c = makeCluster(3);
    c.clock.skew = 100_000;
    const base = await nextValue(c.node('m1'), c.clock.now, 'm1:a');
    const r0 = await c.node('m2').voter.handleAccept({ slot: 1, ballot: { counter: 1, proposer: 'm1' }, value: { ...base, at: GENESIS.at - 1 } });
    expect(r0.kind === 'refuse' && r0.reason).toBe('at-not-monotone');
    const r1 = await runOnce(c, 'm1', 'm1:a');
    if (r1.acc?.kind !== 'decided') {
      throw new Error('expected decided');
    }
    await decideEverywhere(c, r1.acc);
    const v2 = await nextValue(c.node('m2'), c.clock.now, 'm2:b');
    const r2 = await c.node('m3').voter.handleAccept({ slot: 2, ballot: { counter: 9, proposer: 'm2' }, value: { ...v2, at: r1.acc.value.at - 1 } });
    expect(r2.kind === 'refuse' && r2.reason).toBe('at-not-monotone');
  });
});

describe('proposalId dedupe at accept and other first-accept checks', () => {
  it('refuses a proposalId already decided at another slot', async () => {
    const c = makeCluster(3);
    const r1 = await runOnce(c, 'm1', 'm1:dup');
    if (r1.acc?.kind !== 'decided') {
      throw new Error('expected decided');
    }
    await decideEverywhere(c, r1.acc);
    const again = await nextValue(c.node('m2'), c.clock.now, 'm1:dup');
    const r = await c.node('m3').voter.handleAccept({ slot: 2, ballot: { counter: 9, proposer: 'm2' }, value: again });
    expect(r.kind === 'refuse' && r.reason).toBe('duplicate-proposal');
  });

  it('refuses a command rejected by the injected check, naming cause and fix', async () => {
    const c = makeCluster(3, () => ({ ok: false, cause: 'origin revoked', fix: 're-enrol the origin' }));
    const v = await nextValue(c.node('m1'), c.clock.now, 'm1:a');
    const r = await c.node('m2').voter.handleAccept({ slot: 1, ballot: { counter: 1, proposer: 'm1' }, value: v });
    expect(r.kind === 'refuse' && r.reason).toBe('invalid-command');
    if (r.kind === 'refuse') {
      expect(r.cause).toContain('origin revoked');
    }
  });

  it('refuses a wrong index or a wrong prev', async () => {
    const c = makeCluster(3);
    const v = await nextValue(c.node('m1'), c.clock.now, 'm1:a');
    const bad = await c.node('m2').voter.handleAccept({ slot: 1, ballot: { counter: 1, proposer: 'm1' }, value: { ...v, index: 2 } });
    expect(bad.kind === 'refuse' && bad.reason).toBe('bad-index');
    const badPrev = await c.node('m2').voter.handleAccept({ slot: 1, ballot: { counter: 1, proposer: 'm1' }, value: { ...v, prev: 'nope' } });
    expect(badPrev.kind === 'refuse' && badPrev.reason).toBe('bad-prev');
  });

  it('a voter outside the voting set refuses', async () => {
    const c = makeCluster(3);
    const n = c.node('m1');
    const outsider = new Voter({
      self: 'm1',
      privateKeyPkcs8: c.keys.get('m1')!.privateKeyPkcs8,
      store: n.voterStore,
      log: n.log,
      genesis: GENESIS,
      votingSetFor: () => ['m2', 'm3'],
      clock: () => c.clock.now,
      skewSeconds: () => c.clock.skew,
      checkCommand: () => ({ ok: true }),
    });
    const r = await outsider.handlePrepare({ slot: 1, ballot: { counter: 1, proposer: 'm2' } });
    expect(r.kind === 'refuse' && r.reason).toBe('not-a-voter');
  });
});

describe('orphan slot', () => {
  it('a voter that accepted at i but lacks the decision refuses slot i+1 until decide(i) is given', async () => {
    const c = makeCluster(3);
    const r1 = await runOnce(c, 'm1', 'm1:a');
    if (r1.acc?.kind !== 'decided') {
      throw new Error('expected decided');
    }
    // m1 and m2 learn the decision, m3 accepted at slot 1 (as a voter) but never heard of it
    await c.node('m1').log.decide(1, r1.acc.certificate, r1.acc.value);
    await c.node('m2').log.decide(1, r1.acc.certificate, r1.acc.value);
    const v2 = await nextValue(c.node('m1'), c.clock.now, 'm1:b');
    const refused = await c.node('m3').voter.handlePrepare({ slot: 2, ballot: { counter: 9, proposer: 'm1' } });
    expect(refused.kind).toBe('refuse');
    if (refused.kind === 'refuse') {
      expect(refused.reason).toBe('previous-not-decided');
      expect(refused.fix).toContain('slot 1');
    }
    // it asks around (decided?(1)), learns the certificate and votes at slot 2
    const learned = await c.node('m1').log.get(1);
    expect(learned).toBeDefined();
    await c.node('m3').log.decide(1, learned!.certificate, learned!.value);
    const ok = await c.node('m3').voter.handleAccept({ slot: 2, ballot: { counter: 9, proposer: 'm1' }, value: v2 });
    expect(ok.kind).toBe('accepted');
  });

  it('a prepare or accept for an already decided slot is answered with the certificate', async () => {
    const c = makeCluster(3);
    const r1 = await runOnce(c, 'm1', 'm1:a');
    if (r1.acc?.kind !== 'decided') {
      throw new Error('expected decided');
    }
    await decideEverywhere(c, r1.acc);
    const p = await c.node('m2').voter.handlePrepare({ slot: 1, ballot: { counter: 50, proposer: 'm3' } });
    expect(p.kind).toBe('decided');
    const a = await c.node('m2').voter.handleAccept({ slot: 1, ballot: { counter: 50, proposer: 'm3' }, value: { ...r1.value, command: cmd('other') } });
    expect(a.kind).toBe('decided');
  });
});
