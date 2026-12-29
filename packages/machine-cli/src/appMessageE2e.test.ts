import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKeyPair, keyId, signMessageRights, type Json, type MessageRightsBody } from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeAppMessageDeps } from './appMessageDeps.js';
import { AppMessageHandlers, appInboxFile, readAppInbox, taskInboxHandler, type ReceivedAppMessage } from './appMessageHandlers.js';
import { AppMessageOutboxStore } from './appMessageOutbox.js';
import { flushAppMessageOutbox, sendAppMessage, type AppMessageSenderDeps } from './appMessageSend.js';
import { startPeerListener } from './peerService.js';
import { installMessageRights } from './messageRightsStore.js';

// distributed-mode.md plan step 6, first usable version: a DIRECT app-message from machine A to machine B, acknowledged, never handled twice. Two peer
// services in one process on real mutual-TLS sessions, real keys, real files (dedupe, outbox, inbox, rights manifest). No quorum, no replication, no wake.

const UA = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const UB = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const UC = '2c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const T0 = 1_800_000_000;

let root: string;
let aDir: string;
let bDir: string;
let now: number;
const closers: Array<() => void | Promise<void>> = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-appmsg-'));
  aDir = join(root, 'a');
  bDir = join(root, 'b');
  now = T0;
});
afterEach(async () => {
  while (closers.length > 0) await closers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

const a = generateSigningKeyPair();
const b = generateSigningKeyPair();
const c = generateSigningKeyPair();
const admin = generateSigningKeyPair();
const secret = randomBytes(32);
const payload = new TextEncoder().encode('{"task":"t1"}');

function writeRights(topics: string[]): void {
  const body: MessageRightsBody = { v: 1, adminKeyId: keyId(admin.publicKey), serial: 1, issuedAt: T0, rights: [{ receiver: UB, origin: UA, topics }] };
  installMessageRights(bDir, signMessageRights(body, admin.privateKeyPkcs8), admin.publicKey);
}

async function mkdirs(): Promise<void> {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(aDir, { recursive: true });
  mkdirSync(bDir, { recursive: true });
}

type PeerListener = Awaited<ReturnType<typeof startPeerListener>>;

interface Receiver {
  listener: PeerListener;
  handlers: AppMessageHandlers;
  seen: ReceivedAppMessage[];
  audit: Array<Record<string, Json>>;
}

/** The machine B. Called again with the same directory = a restart of its daemon (the files stay, the memory does not). */
async function startB(opts: { handler?: (m: ReceivedAppMessage) => void | Promise<void>; enrolled?: boolean } = {}): Promise<Receiver> {
  const handlers = new AppMessageHandlers();
  const seen: ReceivedAppMessage[] = [];
  handlers.register('task', async (m) => {
    seen.push(m);
    if (opts.handler) {
      await opts.handler(m);
    } else {
      await taskInboxHandler(bDir, () => now)(m);
    }
  });
  const audit: Array<Record<string, Json>> = [];
  const listener = await startPeerListener(
    {
      self: { uuid: UB, name: 'laptop', createdAt: '', identity: b },
      directory: {
        lookup: (key) => (key === a.publicKey ? { peerId: UA, name: 'desktop', pairSecret: secret } : key === c.publicKey ? { peerId: UC, name: 'other', pairSecret: secret } : undefined),
      },
      policy: () => undefined,
      usage: { count: () => 0, record: () => undefined },
      audit: { write: (e) => void audit.push(e) },
      now: () => now,
      appMessages: makeAppMessageDeps({
        configDir: bDir,
        now: () => now,
        adminPublicKey: () => admin.publicKey,
        directory: { find: (uuid) => (uuid === UA && opts.enrolled !== false ?{ identityPublicKey: a.publicKey } : undefined) },
        handlers,
        nameOf: (uuid) => (uuid === UA ? 'desktop' : uuid === UB ? 'laptop' : uuid),
      }),
      onProblem: () => undefined,
    },
    { host: '127.0.0.1', port: 0 },
  );
  closers.push(() => listener.close());
  return { listener, handlers, seen, audit };
}

const outboxAudit: Array<Record<string, Json>> = [];
function senderFor(port: () => number, over: Partial<AppMessageSenderDeps> = {}): AppMessageSenderDeps {
  return {
    self: { uuid: UA, privateKeyPkcs8: a.privateKeyPkcs8 },
    outbox: new AppMessageOutboxStore(join(aDir, 'app-message-outbox.json'), { now: () => now, audit: { write: (e) => void outboxAudit.push(e) } }),
    now: () => now,
    peer: (uuid) => (uuid === UB ? { name: 'laptop', identityPublicKey: b.publicKey } : undefined),
    connect: async () => {
      const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: port(), expectedPeerPublicKey: b.publicKey, pairSecret: secret });
      closers.push(() => s.close());
      return s;
    },
    timeoutMs: 2000,
    ...over,
  };
}
/** A session whose answer never reaches the sender: the receiver did its work, the ack is lost on the way. */
const losingAnswers = (s: PeerSession): PeerSession =>
  ({ ...s, send: (m: unknown) => s.send(m), next: async () => { await s.next(); throw new Error('connection reset'); }, close: () => s.close(), peerPublicKey: s.peerPublicKey, peerId: s.peerId }) as PeerSession;

describe('direct send of an app-message (step 6)', () => {
  it('is delivered once, handled, acknowledged with a signed ack, removed from the outbox, stored in the inbox; the audit never holds the payload', async () => {
    await mkdirs();
    writeRights(['task']);
    const r = await startB();
    const deps = senderFor(() => r.listener.port);
    const sent = await sendAppMessage(deps, { to: UB, topic: 'task', payload });
    expect(sent).toMatchObject({ state: 'acked', status: 'handled', topic: 'task', to: UB });
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0]).toMatchObject({ id: sent.id, origin: UA, topic: 'task' });
    expect(Buffer.from(r.seen[0]!.payload).toString()).toBe('{"task":"t1"}');
    expect(deps.outbox.list()).toHaveLength(0);
    const inbox = readAppInbox(bDir);
    expect(inbox.messages).toHaveLength(1);
    expect(inbox.messages[0]).toMatchObject({ id: sent.id, origin: UA, topic: 'task' });
    expect(Buffer.from(inbox.messages[0]!.payloadBase64, 'base64').toString()).toBe('{"task":"t1"}');
    const line = r.audit.find((e) => e['event'] === 'app-message');
    expect(line).toMatchObject({ outcome: 'handled', id: sent.id, topic: 'task', source: UA });
    expect(JSON.stringify([r.audit, outboxAudit])).not.toContain('t1');
    expect(JSON.stringify([r.audit, outboxAudit])).not.toContain(Buffer.from(payload).toString('base64'));
  });

  it('a lost ack leaves the message in the outbox; the resend is a duplicate, acknowledged, and the handler does NOT run again', async () => {
    await mkdirs();
    writeRights(['task']);
    const r = await startB();
    const lossy = senderFor(() => r.listener.port, {
      connect: async () => {
        const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: r.listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
        closers.push(() => s.close());
        return losingAnswers(s);
      },
    });
    const first = await sendAppMessage(lossy, { to: UB, topic: 'task', payload });
    expect(first).toMatchObject({ state: 'waiting', reason: 'no-answer' });
    expect(first.state === 'waiting' && first.message).toMatch(/stays in the outbox/);
    expect(r.seen).toHaveLength(1);
    expect(lossy.outbox.list()).toHaveLength(1);

    // The retry delay of the outbox (60 s) is respected: nothing is due yet.
    const good = senderFor(() => r.listener.port, { outbox: lossy.outbox });
    now = T0 + 30;
    expect(await flushAppMessageOutbox(good)).toEqual([]);
    now = T0 + 61;
    const again = await flushAppMessageOutbox(good);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ state: 'acked', status: 'duplicate', id: first.id });
    expect(r.seen).toHaveLength(1);
    expect(good.outbox.list()).toHaveLength(0);
    expect(readAppInbox(bDir).messages).toHaveLength(1);
  });

  it('a topic the admin did not allow is refused with the cause and the exact fix, not acknowledged, not handled, and stays in the outbox', async () => {
    await mkdirs();
    writeRights(['task']);
    const r = await startB();
    r.handlers.register('chat', () => void r.seen.push({} as ReceivedAppMessage));
    const deps = senderFor(() => r.listener.port);
    const sent = await sendAppMessage(deps, { to: UB, topic: 'chat', payload });
    expect(sent).toMatchObject({ state: 'waiting', reason: 'not-allowed' });
    expect(sent.state === 'waiting' && sent.message).toContain(`machine admin message-rights allow chat desktop laptop`);
    expect(r.seen).toHaveLength(0);
    expect(deps.outbox.list()).toHaveLength(1);
    expect(r.audit.find((e) => e['event'] === 'app-message')).toMatchObject({ outcome: 'not-allowed', topic: 'chat' });
  });

  it('with no message-rights manifest at all every message is refused and the text says so', async () => {
    await mkdirs();
    const r = await startB();
    const sent = await sendAppMessage(senderFor(() => r.listener.port), { to: UB, topic: 'task', payload });
    expect(sent).toMatchObject({ state: 'waiting', reason: 'not-allowed' });
    expect(sent.state === 'waiting' && sent.message).toMatch(/no message-rights manifest is held here/);
    expect(r.seen).toHaveLength(0);
  });

  // D-LOG-13: the 7 log topics are implied by enrolment: no manifest is required, a non-enrolled or revoked machine has no access, other topics keep their right.
  it('a log topic from an enrolled machine is handled with NO message-rights manifest (the sender does not refuse either)', async () => {
    await mkdirs();
    const r = await startB();
    r.handlers.register('log-prepare', (m) => void r.seen.push(m));
    const deps = senderFor(() => r.listener.port);
    const sent = await sendAppMessage(deps, { to: UB, topic: 'log-prepare', payload });
    expect(sent).toMatchObject({ state: 'acked', status: 'handled', topic: 'log-prepare' });
    expect(r.seen).toHaveLength(1);
    expect(existsSync(join(bDir, 'message-rights.json'))).toBe(false);
  });

  it('a log page of 200 KiB crosses the real peer session and is handled (the frame check follows the cap of the topic)', async () => {
    await mkdirs();
    const r = await startB();
    r.handlers.register('log-entries', (m) => void r.seen.push(m));
    const big = new Uint8Array(200 * 1024).fill(120);
    const sent = await sendAppMessage(senderFor(() => r.listener.port), { to: UB, topic: 'log-entries', payload: big });
    expect(sent).toMatchObject({ state: 'acked', status: 'handled' });
    expect(r.seen[0]!.payload.length).toBe(big.length);
  });

  // D-LOG-OUTCOME-IMPLIED: log-outcome needs no entry anywhere: a manifest that lists only `task` (or none) still lets an enrolled machine report an outcome.
  it('log-outcome from an enrolled machine is handled with a rights document that does not list it, and with none', async () => {
    await mkdirs();
    writeRights(['task']);
    const withDoc = await startB();
    withDoc.handlers.register('log-outcome', (m) => void withDoc.seen.push(m));
    expect(await sendAppMessage(senderFor(() => withDoc.listener.port), { to: UB, topic: 'log-outcome', payload })).toMatchObject({ state: 'acked', status: 'handled', topic: 'log-outcome' });
    expect(withDoc.seen).toHaveLength(1);
    await withDoc.listener.close();
    rmSync(join(bDir, 'message-rights.json'));
    const none = await startB();
    none.handlers.register('log-outcome', (m) => void none.seen.push(m));
    expect(await sendAppMessage(senderFor(() => none.listener.port), { to: UB, topic: 'log-outcome', payload, idempotencyKey: 'second' })).toMatchObject({ state: 'acked', status: 'handled' });
    expect(none.seen).toHaveLength(1);
  });

  it('with the same empty manifest, another topic is still refused with its fix', async () => {
    await mkdirs();
    writeRights(['task']);
    const r = await startB();
    r.handlers.register('chat', (m) => void r.seen.push(m));
    const sent = await sendAppMessage(senderFor(() => r.listener.port), { to: UB, topic: 'chat', payload });
    expect(sent).toMatchObject({ state: 'waiting', reason: 'not-allowed' });
    expect(r.seen).toHaveLength(0);
  });

  it('a revoked machine (no longer in the directory) loses log access: refused with the cause, nothing handled', async () => {
    await mkdirs();
    // B's directory (peer lookup) still knows A for the session, but its registration is gone from the app-message directory: revoked
    const revoked = await startB({ enrolled: false });
    revoked.handlers.register('log-prepare', (m) => void revoked.seen.push(m));
    const sent = await sendAppMessage(senderFor(() => revoked.listener.port), { to: UB, topic: 'log-prepare', payload });
    expect(sent.state).toBe('waiting');
    expect(sent.state === 'waiting' && sent.message).toMatch(/not registered|revoked/);
    expect(revoked.seen).toHaveLength(0);
  });

  it('a daemon restarted after it recorded the id but before the handler finished reports in-doubt: no ack, no second run, the sender keeps the message', async () => {
    await mkdirs();
    writeRights(['task']);
    // The first daemon never finishes its handler (it is killed in the middle of it).
    const first = await startB({ handler: () => new Promise<void>(() => undefined) });
    const deps = senderFor(() => first.listener.port, { timeoutMs: 200 });
    const sent = await sendAppMessage(deps, { to: UB, topic: 'task', payload });
    expect(sent).toMatchObject({ state: 'waiting', reason: 'no-answer' });
    expect(first.seen).toHaveLength(1);
    await first.listener.close();

    const second = await startB();
    const good = senderFor(() => second.listener.port, { outbox: deps.outbox });
    now = T0 + 61;
    const again = await flushAppMessageOutbox(good);
    expect(again[0]).toMatchObject({ state: 'waiting', reason: 'in-doubt', id: sent.id });
    expect(again[0]?.state === 'waiting' && again[0].message).toMatch(/NOT run it again/);
    expect(second.seen).toHaveLength(0);
    expect(good.outbox.list()).toHaveLength(1);
    expect(second.audit.find((e) => e['event'] === 'app-message')).toMatchObject({ outcome: 'in-doubt' });
  });

  it('an unreachable target leaves the message in the outbox with a message that says nothing was woken; when it is back the same message is delivered', async () => {
    await mkdirs();
    writeRights(['task']);
    const down = senderFor(() => 1, { connect: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:1'); } });
    const sent = await sendAppMessage(down, { to: UB, topic: 'task', payload });
    expect(sent).toMatchObject({ state: 'waiting', reason: 'unreachable' });
    expect(sent.state === 'waiting' && sent.message).toMatch(/ECONNREFUSED/);
    expect(sent.state === 'waiting' && sent.message).toMatch(/not woken|machine wake laptop/);
    expect(down.outbox.list()).toHaveLength(1);

    const r = await startB();
    const up = senderFor(() => r.listener.port, { outbox: down.outbox });
    now = T0 + 61;
    expect((await flushAppMessageOutbox(up))[0]).toMatchObject({ state: 'acked', status: 'handled', id: sent.id });
    expect(r.seen).toHaveLength(1);
  });

  it('a topic without a registered handler is refused loudly BEFORE the id is recorded: once the handler exists the same message is handled, not in-doubt', async () => {
    await mkdirs();
    writeRights(['late', 'task']);
    const r = await startB();
    const deps = senderFor(() => r.listener.port);
    const sent = await sendAppMessage(deps, { to: UB, topic: 'late', payload });
    expect(sent).toMatchObject({ state: 'waiting', reason: 'no-handler' });
    expect(sent.state === 'waiting' && sent.message).toMatch(/no handler/);
    r.handlers.register('late', (m) => void r.seen.push(m));
    now = T0 + 61;
    expect((await flushAppMessageOutbox(deps))[0]).toMatchObject({ state: 'acked', status: 'handled' });
    expect(r.seen).toHaveLength(1);
  });

  it('a handler that throws releases the id: refused, not acknowledged, and the retry runs it again', async () => {
    await mkdirs();
    writeRights(['task']);
    let calls = 0;
    const r = await startB({
      handler: () => {
        calls++;
        if (calls === 1) {
          throw new Error('disk full');
        }
      },
    });
    const deps = senderFor(() => r.listener.port);
    const sent = await sendAppMessage(deps, { to: UB, topic: 'task', payload });
    expect(sent).toMatchObject({ state: 'waiting', reason: 'handler-failed' });
    expect(sent.state === 'waiting' && sent.message).toMatch(/disk full/);
    now = T0 + 61;
    expect((await flushAppMessageOutbox(deps))[0]).toMatchObject({ state: 'acked', status: 'handled' });
    expect(calls).toBe(2);
  });

  it('a message signed by A but sent over the session of another machine is refused (source-mismatch): the origin is the authenticated peer', async () => {
    await mkdirs();
    writeRights(['task']);
    const r = await startB();
    const deps = senderFor(() => r.listener.port);
    const sent = await sendAppMessage(deps, {
      to: UB,
      topic: 'task',
      payload,
    });
    expect(sent.state).toBe('acked');
    const { buildAppMessage, appMessageFrame } = await import('@wadeck-app/machine-core');
    const msg = buildAppMessage({ origin: UA, originPrivateKeyPkcs8: a.privateKeyPkcs8, to: UB, recipientIdentityPublicKey: b.publicKey, topic: 'task', payload, now });
    const s = await connectToPeer({ identity: c, host: '127.0.0.1', port: r.listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    s.send(appMessageFrame(msg));
    expect(await s.next()).toMatchObject({ type: 'refused', reason: 'source-mismatch' });
    expect(r.seen).toHaveLength(1);
  });

  it('a corrupt dedupe file stops the daemon wiring loudly instead of starting with an empty one', async () => {
    await mkdirs();
    writeFileSync(join(bDir, 'app-message-handled.json'), '{not json');
    await expect(startB()).rejects.toThrow(/app-message-handled\.json.*corrupt/);
    expect(existsSync(appInboxFile(bDir))).toBe(false);
    expect(readFileSync(join(bDir, 'app-message-handled.json'), 'utf8')).toBe('{not json');
  });
});
