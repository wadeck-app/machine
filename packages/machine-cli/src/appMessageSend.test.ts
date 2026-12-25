import { generateSigningKeyPair, signAppMessageAck, type SignedAppMessageAck } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { AppMessageOutboxStore } from './appMessageOutbox.js';
import { flushAppMessageOutbox, sendAppMessage, type AppMessageSenderDeps } from './appMessageSend.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// MACH-270 (finding sim-1): an ack of ANOTHER message, validly signed and replayed by a hostile peer, must never be reported as delivery of this one.

const UA = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const UB = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const a = generateSigningKeyPair();
const b = generateSigningKeyPair();
const payload = new TextEncoder().encode('{"m":1}');
const T0 = 1_800_000_000;

function deps(dir: string, answer: (id: string) => unknown): AppMessageSenderDeps {
  return {
    self: { uuid: UA, privateKeyPkcs8: a.privateKeyPkcs8 },
    outbox: new AppMessageOutboxStore(join(dir, 'outbox.json'), { now: () => T0, audit: { write: () => undefined } }),
    now: () => T0,
    peer: (uuid) => (uuid === UB ? { name: 'laptop', identityPublicKey: b.publicKey } : undefined),
    connect: async () => {
      let sentId = '';
      return {
        send: (f: unknown) => void (sentId = (f as { message: { body: { id: string } } }).message.body.id),
        next: async () => answer(sentId),
        close: () => undefined,
      } as never;
    },
  };
}

describe('sendAppMessage acknowledgement check', () => {
  it('an ack of ANOTHER message (valid signature, replayed) is not delivery: bad-ack, the message stays in the outbox', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-send-'));
    try {
      const other: SignedAppMessageAck = signAppMessageAck({ messageId: 'another-message-id', origin: UA, by: UB, at: T0 }, b.privateKeyPkcs8);
      const d = deps(dir, (id) => ({ type: 'app-message-ack', id, status: 'handled', ack: other }));
      const r = await sendAppMessage(d, { to: UB, topic: 'task', payload });
      expect(r).toMatchObject({ state: 'waiting', reason: 'bad-ack' });
      expect(r.state === 'waiting' && r.message).toMatch(/another message/);
      expect(d.outbox.list()).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('flushAppMessageOutbox options', () => {
  it('a contact flush (minIntervalSeconds) sends what is not due yet but was not tried in the last interval, only for the named peer; the default flush keeps the retry schedule', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-send-'));
    try {
      let nowSec = T0;
      const d = { ...deps(dir, () => ({ type: 'refused', reason: 'x', message: 'm' })), now: () => nowSec };
      d.outbox = new AppMessageOutboxStore(join(dir, 'outbox.json'), { now: () => nowSec, audit: { write: () => undefined } });
      await sendAppMessage(d, { to: UB, topic: 'task', payload });
      nowSec = T0 + 40;
      expect(await flushAppMessageOutbox(d)).toHaveLength(0);
      expect(await flushAppMessageOutbox(d, { minIntervalSeconds: 30, to: '2f5d1e2f-3a4b-4c6d-8e7f-abcdef012345' })).toHaveLength(0);
      expect(await flushAppMessageOutbox(d, { minIntervalSeconds: 30, to: UB })).toHaveLength(1);
      // Tried just now: below the interval.
      expect(await flushAppMessageOutbox(d, { minIntervalSeconds: 30, to: UB })).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('beforeEnqueue sees the message before it is in the outbox; needsWake decides whether beforeDial is called for an addressee', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-send-'));
    try {
      let nowSec = T0;
      const d = { ...deps(dir, () => ({ type: 'refused', reason: 'x', message: 'm' })), now: () => nowSec };
      d.outbox = new AppMessageOutboxStore(join(dir, 'outbox.json'), { now: () => nowSec, audit: { write: () => undefined } });
      let sawEmpty: boolean | undefined;
      const first = await sendAppMessage({ ...d, beforeEnqueue: (m) => void (sawEmpty = d.outbox.list().length === 0 && m.body.to === UB) }, { to: UB, topic: 'task', payload });
      expect(sawEmpty).toBe(true);
      nowSec = T0 + 61;
      const seen: string[] = [];
      await flushAppMessageOutbox(d, { needsWake: (e) => e.id !== first.id, beforeDial: async (u) => void seen.push(u) });
      expect(seen).toEqual([]);
      nowSec += 5;
      await flushAppMessageOutbox(d, { minIntervalSeconds: 1, needsWake: () => true, beforeDial: async (u) => void seen.push(u) });
      expect(seen).toEqual([UB]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('beforeDial is called once per peer, before its first delivery', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-send-'));
    try {
      let nowSec = T0;
      const d = { ...deps(dir, () => ({ type: 'refused', reason: 'x', message: 'm' })), now: () => nowSec };
      d.outbox = new AppMessageOutboxStore(join(dir, 'outbox.json'), { now: () => nowSec, audit: { write: () => undefined } });
      await sendAppMessage(d, { to: UB, topic: 'task', payload });
      await sendAppMessage(d, { to: UB, topic: 'task', payload: new TextEncoder().encode('2') });
      nowSec = T0 + 61;
      const seen: string[] = [];
      await flushAppMessageOutbox(d, { beforeDial: async (uuid) => void seen.push(uuid) });
      expect(seen).toEqual([UB]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
