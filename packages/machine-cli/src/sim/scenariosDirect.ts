import { appMessageFrame, generateSigningKeyPair, signAppMessageAck, type SignedAppMessage, type SignedAppMessageAck } from '@wadeck-app/machine-core';
import { readAppInbox } from '../appMessageHandlers.js';
import { check, DROP } from './simNet.js';
import { checkAcked, checkWaiting, flushUntilAcked, flushWhenDue, payload, type Scenario } from './scenarioTypes.js';

// S2: what exists TODAY of the distributed path, steps 6-7 of distributed-mode.md: `machine send`, `machine outbox flush`, `machine inbox`, direct to ONE machine.
// Nothing here is called by a daemon: the scenario calls `flush` the way the CLI does.

const auditOutcome = (events: Array<Record<string, unknown>>, outcome: string): number => events.filter((e) => e['event'] === 'app-message' && e['outcome'] === outcome).length;

/** The target is off, the message waits in the outbox, the target wakes, `outbox flush` delivers it once. */
const offNodeWake: Scenario = {
  id: 'off-node-wake',
  title: 'send to an off node, wake it, outbox flush: delivered once',
  async run(net) {
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    await b.sleep();
    const first = await a.send(b, payload());
    checkWaiting(first, 'unreachable', 'send to an off node');
    check(/nothing was woken/.test(first.state === 'waiting' ? first.message : ''), 'the unreachable message must say that nothing was woken (K5)');
    check(a.outbox.list().length === 1, 'the message must be in the outbox');
    check(net.stats.framesOut === 0, 'no frame can reach a node that does not listen');
    net.advance(30);
    check((await a.flush()).length === 0, 'the retry delay (60 s) must be respected: nothing is due at 30 s');
    await b.wake();
    const m = await net.measure(() => flushWhenDue(net, a, 1));
    checkAcked(m.value.results[0]!, 'handled', 'the flush after the wake');
    check(m.value.results.length === 1, 'exactly one message was due');
    check(b.seen.length === 1 && readAppInbox(b.dir).messages.length === 1, 'the receiver must hold exactly one copy (handler run and inbox)');
    check(a.outbox.list().length === 0, 'the outbox must be empty after the signed ack');
    check((await a.flush()).length === 0, 'a second flush must send nothing');
    return {
      events: 1,
      latency: { simMs: m.simMs, realMs: m.realMs },
      notes: [`delivery waits for the retry delay: ${m.value.waitedSec} s of simulated time after the wake (the daemon does not flush by itself)`],
    };
  },
};

/** The target stays off for several retries: the retry delay doubles, so the first flush after the wake may be far away. */
const backoffWakeLatency: Scenario = {
  id: 'backoff-wake-latency',
  title: 'off node, 6 failed attempts, then wake: how long until the next flush delivers',
  async run(net) {
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    await b.sleep();
    await a.send(b, payload());
    for (let guard = 0; (a.outbox.list()[0]?.attempts ?? 0) < 6; guard++) {
      check(guard < 5000, 'the outbox never reached 6 attempts');
      net.advance(5);
      await a.flush();
    }
    const attempts = a.outbox.list()[0]!.attempts;
    check(net.stats.connectRefused >= 6, `6 attempts must have been refused at connect, saw ${net.stats.connectRefused}`);
    await b.wake();
    const m = await net.measure(() => flushWhenDue(net, a, 5));
    checkAcked(m.value.results[0]!, 'handled', 'the flush after the wake');
    check(b.seen.length === 1, 'delivered once');
    check(m.value.waitedSec <= 3600 + 5, `the wait after a wake must not exceed the 1 h retry cap, saw ${m.value.waitedSec} s`);
    return { events: 1, latency: { simMs: m.simMs, realMs: m.realMs }, notes: [`after ${attempts} attempts the next flush is due ${m.value.waitedSec} s after the wake (cap 3600 s)`] };
  },
};

/** The receiver did its work but the ack never arrives: the resend is a duplicate, acknowledged, never handled again. */
const lostAck: Scenario = {
  id: 'lost-ack',
  title: 'ack lost on the way, resend: duplicate acknowledged, handler not run again',
  async run(net) {
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    let lost = 0;
    net.link(a, b).onAnswer = (ans) => (lost++ === 0 ? DROP : ans);
    const first = await a.send(b, payload());
    checkWaiting(first, 'no-answer', 'send with a lost ack');
    check(b.seen.length === 1, 'the receiver handled it before the ack was lost');
    const again = await net.measure(() => flushWhenDue(net, a, 5));
    checkAcked(again.value.results[0]!, 'duplicate', 'the resend');
    check(b.seen.length === 1, 'the handler must NOT run again on the resend');
    check(readAppInbox(b.dir).messages.length === 1, 'one inbox entry');
    check(a.outbox.list().length === 0, 'the duplicate ack empties the outbox');
    return { events: 1, latency: { simMs: again.simMs, realMs: again.realMs }, notes: ['latency = retry delay after the loss, not a link cost'] };
  },
};

/** The request frame never arrives: nothing was handled, the resend is a first delivery (not a duplicate). */
const droppedRequest: Scenario = {
  id: 'dropped-request',
  title: 'request frame dropped, resend: handled once, not a duplicate',
  async run(net) {
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    let n = 0;
    net.link(a, b).onRequest = (f) => (n++ === 0 ? [] : [f]);
    const first = await a.send(b, payload());
    checkWaiting(first, 'no-answer', 'send with a dropped request');
    check(b.seen.length === 0, 'the receiver must not have seen the dropped frame');
    const again = await flushWhenDue(net, a, 5);
    checkAcked(again.results[0]!, 'handled', 'the resend');
    check([...b.seen].length === 1, 'handled exactly once');
    check(net.stats.requestsDropped === 1, 'one request was dropped');
    return { events: 1, notes: ['a dropped request is reported to the sender at once (connection reset, no 15 s wait: the harness does not model the CLI timeout here)'] };
  },
};

/** The target sleeps past the lifetime: the message is removed from the outbox, audited as expired, and a replayed copy is refused by the receiver. */
const expiry: Scenario = {
  id: 'expiry',
  title: 'message expires while the target sleeps: removed and audited, never delivered, a replayed copy refused',
  async run(net) {
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    await b.sleep();
    await a.send(b, payload(), { lifetimeSeconds: 120 });
    const copy: SignedAppMessage = a.outbox.list()[0]!.message;
    net.advance(61);
    await a.flush();
    net.advance(200);
    await b.wake();
    check((await a.flush()).length === 0, 'an expired message must not be sent');
    check(a.outbox.list().length === 0, 'an expired message must leave the outbox');
    check(a.outboxAudit.filter((e) => e['event'] === 'app-message-expired').length === 1, 'exactly one app-message-expired audit line');
    check(b.seen.length === 0, 'the receiver must never see it');
    // A copy kept by someone, replayed to the awake target after the expiry (sent over the real session of the origin).
    const s = await a.connectTo(b);
    s.send(appMessageFrame(copy));
    const answer = (await s.next()) as { type?: string; reason?: string };
    s.close();
    check(answer.type === 'refused' && answer.reason === 'expired', `the replay of an expired message must be refused as expired, got ${JSON.stringify(answer)}`);
    check(b.seen.length === 0, 'still never handled');
    return { events: 1, notes: ['expired = declared end of life (audited), counted apart from lost'] };
  },
};

/** The daemon stopped between recording the id and finishing the handler: in-doubt, no ack, no second run, the message ends by expiry. */
const restartInDoubt: Scenario = {
  id: 'restart-in-doubt',
  title: 'receiver killed in the middle of a handler, restarted on the same files: in-doubt, never run twice',
  // The first attempt never gets an answer (the handler hangs): this timeout is what it costs in real time.
  answerTimeoutMs: 1000,
  async run(net) {
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    b.handlerMode = 'hang';
    checkWaiting(await a.send(b, payload()), 'no-answer', 'send to a hanging handler');
    check(b.seen.length === 1, 'the handler started once');
    await b.kill();
    await b.wake();
    const retry = await flushWhenDue(net, a, 5);
    checkWaiting(retry.results[0]!, 'in-doubt', 'the retry after the restart');
    check(b.seen.length === 1 && auditOutcome(b.audit, 'in-doubt') === 1, 'the restarted receiver must say in-doubt and not run the handler (its memory restarted: the first run is on the dead process)');
    check(a.outbox.list().length === 1, 'the sender keeps the message');
    // Nothing resolves it by itself: it ends when the lifetime (24 h) passes.
    net.advance(24 * 3600 + 31);
    check((await a.flush()).length === 0 && a.outbox.list().length === 0, 'the in-doubt message must end by expiry on the sender');
    return { events: 1, notes: ['in-doubt is not resolved automatically: it stays until expiry (24 h) unless its owner acts. Not counted as lost: the handler started once'] };
  },
};

/** The answer on the wire is replaced by a hostile one: the sender must not remove the message. */
const forgedAck: Scenario = {
  id: 'forged-ack',
  title: 'forged acks (wrong signer, another message, altered body, no ack): never accepted, message stays until the real ack',
  size: 4,
  async run(net) {
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    const evil = generateSigningKeyPair().privateKeyPkcs8;
    let mode: 'none' | 'evil' | 'other' | 'altered' | 'noack' = 'none';
    let captured: SignedAppMessageAck | undefined;
    net.link(a, b).onAnswer = (ans, ctx) => {
      const real = ans as { type: string; id: string; status: string; ack?: SignedAppMessageAck };
      if (mode === 'none') {
        captured ??= real.ack;
        return ans;
      }
      if (mode === 'evil') {
        return { ...real, ack: signAppMessageAck({ messageId: real.id, origin: ctx.from.uuid, by: ctx.to.uuid, at: ctx.net.nowSec() }, evil) };
      }
      if (mode === 'other') return { ...real, ack: captured };
      if (mode === 'altered') return { ...real, ack: { ...real.ack!, body: { ...real.ack!.body, at: real.ack!.body.at + 1 } } };
      const { ack: _ack, ...rest } = real;
      return rest;
    };
    checkAcked(await a.send(b, payload('{"m":1}')), 'handled', 'a first, honest message (its ack is captured by the attacker)');
    check(captured !== undefined, 'the harness must have captured the real ack of the first message');
    mode = 'evil';
    const target = await a.send(b, payload('{"m":2}'));
    checkWaiting(target, 'bad-ack', 'ack signed by another key');
    const id = target.id;
    const findings: string[] = [];
    for (const [m, reason] of [['other', 'bad-ack'], ['altered', 'bad-ack'], ['noack', 'invalid-answer']] as const) {
      mode = m;
      const r = await flushWhenDue(net, a, 5);
      const got = r.results[0]!;
      if (m === 'other' && got.state === 'acked') {
        // FINDING (sim-1): a valid ack of ANOTHER message (replayed by the network) is looked up by its own messageId; that message is no longer in the outbox, so
        // `applyAck` answers `unknown-message` and `deliverAppMessage` reports `acked` for the message it was sending. The message stays in the outbox (nothing
        // is lost), but `machine send` would print/exit as delivered. Asserted as observed so the scenario keeps running; the fix is in appMessageSend.ts.
        findings.push('sim-1: an ack of ANOTHER message (valid signature, replayed) makes `sendAppMessage` return state=acked while the message stays in the outbox (applyAck looks the ack up by its own messageId: unknown-message is treated as acked). the caller is told delivered (how `machine send` prints it: not checked). Fix: in deliverAppMessage, accept `unknown-message` only when the ack names the message being sent.');
      } else {
        checkWaiting(got, reason, `forged answer "${m}"`);
      }
      check(a.outbox.list().some((e) => e.id === id), `the message must still be in the outbox after the forged answer "${m}"`);
    }
    mode = 'none';
    const real = await flushWhenDue(net, a, 5);
    checkAcked(real.results[0]!, 'duplicate', 'the honest resend');
    check(a.outbox.list().length === 0, 'the real ack empties the outbox');
    check(b.seen.filter((m) => m.id === id).length === 1, 'the handler ran once for the forged-ack message');
    return { events: 4, findings, notes: ['4 forged answers (wrong signer, ack of another message, altered ack body, no ack): the message left the outbox only on the real ack'] };
  },
};

/** The same signed frame arrives again: same session, from another machine, or after it was handled. */
const replayedEnvelope: Scenario = {
  id: 'replayed-envelope',
  title: 'replayed envelope: twice on one session, from another machine, after handling',
  async run(net) {
    const [a, b, c] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0], (typeof net.nodes)[0]];
    let captured: unknown;
    const hook = net.link(a, b);
    hook.onRequest = (f) => {
      captured = f;
      return [f, f];
    };
    checkAcked(await a.send(b, payload()), 'handled', 'a frame sent twice on one session');
    delete hook.onRequest;
    check(net.stats.framesOut === 2, 'the frame was really sent twice');
    check(b.seen.length === 1, 'the handler runs once for a frame sent twice');
    // Another machine (registered, with the right) replays what it captured.
    const s = await c.connectTo(b);
    s.send(captured);
    const refusal = (await s.next()) as { type?: string; reason?: string };
    s.close();
    check(refusal.type === 'refused' && refusal.reason === 'source-mismatch', `a frame replayed by another machine must be refused as source-mismatch, got ${JSON.stringify(refusal)}`);
    // The origin itself, later, on a new session.
    const s2 = await a.connectTo(b);
    s2.send(captured);
    const again = (await s2.next()) as { type?: string; status?: string };
    s2.close();
    check(again.type === 'app-message-ack' && again.status === 'duplicate', `a replay after handling must be a duplicate ack, got ${JSON.stringify(again)}`);
    check(b.seen.length === 1, 'the handler must never run for a replay');
    check(auditOutcome(b.audit, 'duplicate') >= 1, 'the duplicate must be audited');
    return { events: 3, notes: ['same session x2: one handler run; other machine: source-mismatch; origin later: duplicate ack'] };
  },
};

/** Clocks that disagree: the receiver tolerates 120 s behind, 30 s ahead; beyond that the message waits, the cause is named. */
const clockSkew: Scenario = {
  id: 'clock-skew',
  title: 'receiver clock +20 s, -100 s, -300 s, +200 s with a short lifetime',
  size: 4,
  async run(net) {
    const [a, n1, n2, n3] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0], (typeof net.nodes)[0], (typeof net.nodes)[0]];
    n1.skewSeconds = 20;
    n2.skewSeconds = -100;
    n3.skewSeconds = -300;
    checkAcked(await a.send(n1, payload()), 'handled', 'receiver 20 s ahead (within the 30 s tolerance)');
    checkAcked(await a.send(n2, payload()), 'handled', 'receiver 100 s behind (within the 120 s leeway)');
    const behind = await a.send(n3, payload());
    checkWaiting(behind, 'refused', 'receiver 300 s behind');
    check(behind.state === 'waiting' && /not-yet-valid/.test(behind.message), 'the refusal must name not-yet-valid');
    const later = await net.measure(() => flushUntilAcked(net, a, 5));
    checkAcked(later.value.result, 'handled', 'the same message once the clocks have drifted back inside the leeway');
    n1.skewSeconds = 200;
    const fast = await a.send(n1, payload(), { lifetimeSeconds: 120 });
    checkWaiting(fast, 'refused', 'receiver 200 s ahead, lifetime 120 s');
    check(fast.state === 'waiting' && /expired/.test(fast.message), 'the refusal must name expired');
    net.advance(200);
    check((await a.flush()).length === 0 && a.outbox.list().length === 0, 'the message ends by expiry on the sender');
    return { events: 4, latency: { simMs: later.simMs, realMs: later.realMs }, notes: [`a receiver 300 s behind accepted the message after ${later.value.waitedSec} s (${later.value.attempts} attempts); a receiver 200 s ahead refuses a 120 s message for good (it expires)`] };
  },
};

/** A slow link costs time, a partition makes the target unreachable, the heal lets the outbox deliver. */
const slowLinkPartition: Scenario = {
  id: 'slow-link-partition',
  title: 'slow link (40 ms per hop), partition, heal, outbox flush',
  async run(net) {
    const [a, b, c] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0], (typeof net.nodes)[0]];
    net.slow(a, b, 40);
    const fast = await net.measure(() => a.send(c, payload()));
    const slow = await net.measure(() => a.send(b, payload()));
    checkAcked(fast.value, 'handled', 'send over a normal link');
    checkAcked(slow.value, 'handled', 'send over a slow link');
    check(slow.simMs >= 80, `a slow link adds 2 hops of 40 ms of simulated time, saw ${slow.simMs} ms`);
    check(slow.realMs > fast.realMs, `the slow link must cost more real time than the fast one (${slow.realMs} vs ${fast.realMs} ms)`);
    net.partition(a, b);
    checkWaiting(await a.send(b, payload()), 'unreachable', 'send during the partition');
    net.heal(a, b);
    const healed = await net.measure(() => flushWhenDue(net, a, 1));
    checkAcked(healed.value.results[0]!, 'handled', 'the flush after the heal');
    check(b.seen.length === 2, 'B holds the two messages sent to it, once each');
    return { events: 1, latency: { simMs: healed.simMs, realMs: healed.realMs }, notes: [`one send: ${fast.realMs} real ms normal, ${slow.realMs} real ms with 40 ms per hop`] };
  },
};

/** Seeded random traffic over a lossy mesh: every message is eventually delivered exactly once. */
const lossyMesh: Scenario = {
  id: 'lossy-mesh',
  title: '4 nodes, 12 random messages, 25% of the frames lost in both directions: all delivered once',
  size: 4,
  async run(net) {
    net.lossy(0.25);
    const count = 12;
    for (let i = 0; i < count; i++) {
      const from = net.nodes[Math.floor(net.rng() * net.nodes.length)]!;
      let to = from;
      while (to === from) to = net.nodes[Math.floor(net.rng() * net.nodes.length)]!;
      await from.send(to, payload(`{"i":${i}}`));
    }
    let rounds = 0;
    const sim0 = net.nowSec();
    for (; net.nodes.some((n) => n.outbox.list().length > 0); rounds++) {
      check(rounds < 1000, `messages still waiting after ${rounds} rounds: ${net.nodes.map((n) => `${n.name}=${n.outbox.list().length}`).join(' ')}`);
      net.advance(30);
      for (const n of net.nodes) await n.flush();
    }
    const r = net.report();
    check(r.messages === count && r.acked === count, `all ${count} messages must be acknowledged, saw ${r.acked}`);
    check(r.handlerRuns === count, `each message must be handled exactly once, saw ${r.handlerRuns} runs`);
    check(r.requestsDropped + r.answersDropped > 0, 'the loss must have happened (a seed that loses nothing proves nothing)');
    return { events: rounds + 1, notes: [`${r.requestsDropped} requests and ${r.answersDropped} answers dropped; all delivered after ${rounds} flush rounds (${net.nowSec() - sim0} simulated s)`] };
  },
};

export const directScenarios: Scenario[] = [offNodeWake, backoffWakeLatency, lostAck, droppedRequest, expiry, restartInDoubt, forgedAck, replayedEnvelope, clockSkew, slowLinkPartition, lossyMesh];
