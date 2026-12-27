import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKeyPair, signAppMessageAck, type Json } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appMessageOutboxFile } from './appMessageOutbox.js';
import { sendAppMessage, type AppMessageSenderDeps } from './appMessageSend.js';
import { createOutboxFlusher, type OutboxFlusherOptions } from './outboxFlusher.js';
import { reloadingOutbox } from './outboxShared.js';
import { markWake, outboxWakeFile, pruneWake, readWake } from './outboxWake.js';

// The automatic flush of the outbox (distributed-mode.md 6.1): it rides the contact triggers (start, wake, network change, a peer that connects) and the
// retry schedule of the outbox; it never dials outside them; nothing secret is audited.

const UA = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const UB = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const UC = '2c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const a = generateSigningKeyPair();
const b = generateSigningKeyPair();
const c = generateSigningKeyPair();
const payload = new TextEncoder().encode('{"secret-payload":1}');
const T0 = 1_800_000_000;

let dir: string;
let nowSec: number;
let up: Set<string>;
let dials: string[];
let audit: Array<Record<string, Json>>;
let logs: string[];
let timers: Array<{ fn: () => void; ms: number; cleared: boolean }>;
let signature: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-flusher-'));
  nowSec = T0;
  up = new Set();
  dials = [];
  audit = [];
  logs = [];
  timers = [];
  signature = 'net-1';
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const keys: Record<string, ReturnType<typeof generateSigningKeyPair>> = { [UB]: b, [UC]: c };
const names: Record<string, string> = { [UB]: 'laptop', [UC]: 'mac' };

function senderDeps(): AppMessageSenderDeps {
  return {
    self: { uuid: UA, privateKeyPkcs8: a.privateKeyPkcs8 },
    outbox: reloadingOutbox(appMessageOutboxFile(dir), { now: () => nowSec, audit: { write: (e) => void audit.push(e) } }),
    now: () => nowSec,
    peer: (uuid) => (keys[uuid] === undefined ? undefined : { name: names[uuid] as string, identityPublicKey: (keys[uuid] as { publicKey: string }).publicKey }),
    connect: async (uuid) => {
      dials.push(uuid);
      if (!up.has(uuid)) {
        throw new Error('connect ECONNREFUSED');
      }
      let sentId = '';
      return {
        send: (f: unknown) => void (sentId = (f as { message: { body: { id: string } } }).message.body.id),
        next: async () => ({ type: 'app-message-ack', id: sentId, status: 'handled', ack: signAppMessageAck({ messageId: sentId, origin: UA, by: uuid, at: nowSec }, (keys[uuid] as { privateKeyPkcs8: Uint8Array }).privateKeyPkcs8) }),
        close: () => undefined,
      } as never;
    },
  };
}

function make(over: Partial<OutboxFlusherOptions> = {}) {
  return createOutboxFlusher({
    senderDeps,
    wakeIds: () => readWake(dir),
    afterFlush: (live) => pruneWake(dir, live),
    nowMs: () => nowSec * 1000,
    timer: {
      set: (fn, ms) => {
        const t = { fn, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clear: (h) => void ((h as { cleared: boolean }).cleared = true),
    },
    interfaces: () => signature,
    log: (l) => void logs.push(l),
    audit: (e) => void audit.push(e),
    ...over,
  });
}
/** The newest armed, not cleared timer: what the next tick of the flusher is. */
const tick = async (f: ReturnType<typeof make>): Promise<void> => {
  const t = [...timers].reverse().find((x) => !x.cleared);
  if (t === undefined) {
    throw new Error('no timer is armed');
  }
  t.cleared = true;
  t.fn();
  await f.idle();
};
const queue = async (to: string): Promise<string> => {
  const r = await sendAppMessage(senderDeps(), { to, topic: 'task', payload });
  return r.id;
};

describe('outbox flusher: per-message wake control (opt-in, machine send --wake)', () => {
  it('a message without --wake never calls wakeForDelivery (it is still dialed); a --wake message does; one call per peer when the two are mixed', async () => {
    await queue(UB);
    dials.length = 0;
    const calls: string[] = [];
    const wakeForDelivery = async (p: { name: string }) => {
      calls.push(p.name);
      return { state: 'awake' as const };
    };
    nowSec = T0 + 61;
    const f = make({ wakeForDelivery });
    f.start();
    await f.idle();
    expect(calls).toEqual([]);
    expect(dials).toEqual([UB]);
    f.stop();
    // A message sent with --wake, to the same peer: one call for the two.
    markWake(dir, await queue(UB));
    nowSec = T0 + 200;
    const g = make({ wakeForDelivery });
    g.start();
    await g.idle();
    expect(calls).toEqual(['laptop']);
    g.stop();
  });

  it('a damaged wake file wakes nothing and says so once', async () => {
    const id = await queue(UB);
    markWake(dir, id);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(outboxWakeFile(dir), '{bad');
    const calls: string[] = [];
    nowSec = T0 + 61;
    const f = make({ wakeForDelivery: async (p) => (calls.push(p.name), { state: 'awake' as const }) });
    f.start();
    await f.idle();
    expect(calls).toEqual([]);
    expect(logs.filter((l) => l.includes('app-message-wake.json'))).toHaveLength(1);
    f.stop();
  });

  it('a short-lived message (presence) that finds the target off expires with a plain line, never a warning, never a wake', async () => {
    const r = await sendAppMessage(senderDeps(), { to: UB, topic: 'presence', payload, lifetimeSeconds: 150 });
    markWake(dir, r.id);
    dials.length = 0;
    const calls: string[] = [];
    // Even a message marked for wake expires without any wake when its lifetime is over before the next try.
    const f = make({ wakeForDelivery: async (p) => (calls.push(p.name), { state: 'woken' as const }) });
    f.start();
    nowSec = T0 + 151 + 31;
    await f.idle();
    await tick(f);
    expect(calls).toEqual([]);
    expect(senderDeps().outbox.list()).toHaveLength(0);
    const line = logs.find((l) => l.includes(r.id) && l.includes('expired'));
    expect(line).toBeDefined();
    expect(logs.filter((l) => l.includes('[warn]'))).toEqual([]);
    expect(readWake(dir).ids.has(r.id)).toBe(false);
    f.stop();
  });
});

describe('outbox flusher', () => {
  it('flushes at daemon start: a message queued while the peer was off is delivered once the peer answers; the audit line holds no payload', async () => {
    const id = await queue(UB);
    expect(dials).toEqual([UB]);
    up.add(UB);
    nowSec = T0 + 5;
    const f = make();
    f.start();
    await f.idle();
    // Within the 60 s retry delay, but a contact trigger does not wait for it (30 s minimum between two tries of one message is respected: 5 s is below it)
    expect(dials).toEqual([UB]);
    nowSec = T0 + 40;
    const g = make();
    g.start();
    await g.idle();
    expect(dials).toEqual([UB, UB]);
    expect(senderDeps().outbox.list()).toHaveLength(0);
    expect(logs.join('\n')).toContain(id);
    const flush = audit.find((e) => e['event'] === 'app-message-flush');
    expect(flush).toMatchObject({ trigger: 'start', attempted: 1, acked: 1 });
    expect(JSON.stringify(audit)).not.toContain('secret-payload');
    expect(JSON.stringify(audit)).not.toContain(Buffer.from(payload).toString('base64'));
    f.stop();
    g.stop();
  });

  it('an empty outbox dials nothing and audits nothing at start, wake, network and tick', async () => {
    const f = make();
    f.start();
    await f.idle();
    nowSec += 31;
    await tick(f);
    signature = 'net-2';
    nowSec += 31;
    await tick(f);
    nowSec += 200;
    await tick(f);
    expect(dials).toEqual([]);
    expect(audit).toEqual([]);
    f.stop();
  });

  it('the retry tick sends only what the retry schedule says is due (60 s, then 120 s): it never dials before', async () => {
    await queue(UB);
    expect(dials).toHaveLength(1);
    // No clock gap here: the ticks are only to read the schedule.
    const f = make({ wakeGapMs: 1e9 });
    // The start flush does not dial: the try was 0 s ago.
    f.start();
    await f.idle();
    expect(dials).toHaveLength(1);
    nowSec = T0 + 30;
    await tick(f);
    expect(dials).toHaveLength(1);
    nowSec = T0 + 61;
    await tick(f);
    expect(dials).toHaveLength(2);
    // Second failure: the next delay is 120 s.
    nowSec = T0 + 61 + 100;
    await tick(f);
    expect(dials).toHaveLength(2);
    up.add(UB);
    nowSec = T0 + 61 + 121;
    await tick(f);
    expect(dials).toHaveLength(3);
    expect(senderDeps().outbox.list()).toHaveLength(0);
    f.stop();
  });

  it('a clock gap (a sleep) flushes with the contact rule; a changed network signature too', async () => {
    await queue(UB);
    const f = make();
    f.start();
    await f.idle();
    expect(dials).toHaveLength(1);
    up.add(UB);
    // 10 minutes in one tick: the machine slept.
    nowSec = T0 + 600;
    await tick(f);
    expect(audit.find((e) => e['event'] === 'app-message-flush')).toMatchObject({ trigger: 'wake', acked: 1 });
    await queue(UC);
    signature = 'net-2';
    nowSec += 31;
    await tick(f);
    expect(audit.filter((e) => e['event'] === 'app-message-flush').at(-1)).toMatchObject({ trigger: 'network' });
    f.stop();
  });

  it('a peer that connects triggers a flush of ITS messages only, at most once per 30 s', async () => {
    await queue(UB);
    await queue(UC);
    dials.length = 0;
    up.add(UB);
    up.add(UC);
    nowSec = T0 + 40;
    const f = make();
    f.onPeerContact(UB);
    await f.idle();
    expect(dials).toEqual([UB]);
    // Again within 30 s: nothing.
    f.onPeerContact(UB);
    await f.idle();
    expect(dials).toEqual([UB]);
    f.onPeerContact('2f5d1e2f-3a4b-4c6d-8e7f-abcdef012345');
    await f.idle();
    expect(dials).toEqual([UB]);
    f.stop();
  });

  it('wakeForDelivery is called once per peer BEFORE the dial, and the dial happens whatever it answers', async () => {
    markWake(dir, await queue(UB));
    await queue(UB);
    dials.length = 0;
    const order: string[] = [];
    const f = make({
      wakeForDelivery: async (peer) => {
        order.push(`wake:${peer.name}:${dials.length}`);
        return { state: 'rate-limited', message: 'woken 20 s ago' };
      },
    });
    nowSec = T0 + 61;
    f.start();
    await f.idle();
    expect(order).toEqual(['wake:laptop:0']);
    expect(dials).toEqual([UB, UB]);
    expect(logs.join('\n')).toContain('woken 20 s ago');
    f.stop();
  });

  it('a wake that throws is a [warn], not a stop: the dial still happens', async () => {
    markWake(dir, await queue(UB));
    dials.length = 0;
    const f = make({
      wakeForDelivery: async () => {
        throw new Error('no mac configured');
      },
    });
    nowSec = T0 + 61;
    f.start();
    await f.idle();
    expect(dials).toEqual([UB]);
    expect(logs.join('\n')).toMatch(/\[warn\].*no mac configured/);
    f.stop();
  });

  it('a corrupt outbox file is one [warn] that names the file and the fix, repeated only when it changes; the tick keeps running', async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(appMessageOutboxFile(dir), '{not json');
    const f = make();
    f.start();
    await f.idle();
    nowSec += 31;
    await tick(f);
    nowSec += 31;
    await tick(f);
    const warns = logs.filter((l) => l.includes('[warn]'));
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('app-message-outbox.json');
    expect(timers.some((t) => !t.cleared)).toBe(true);
    f.stop();
  });

  it('stop clears the timer and later contacts do nothing', async () => {
    await queue(UB);
    dials.length = 0;
    const f = make();
    f.start();
    await f.idle();
    f.stop();
    expect(timers.every((t) => t.cleared)).toBe(true);
    nowSec = T0 + 600;
    f.onPeerContact(UB);
    await f.idle();
    expect(dials).toEqual([]);
  });
});
