import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAppMessage, generateSigningKeyPair, signAppMessageAck, type Json } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppMessageOutboxStore } from './appMessageOutbox.js';

// distributed-mode.md plan step 2: a message waits in the outbox until the addressee's SIGNED ack, is retried by a pure scheduler, and expiry removes it with an audit line.

const ORIGIN = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const TO = '2c5f39cb-3fb2-4e4c-b4a5-123456789abc';
const origin = generateSigningKeyPair();
const addressee = generateSigningKeyPair();
const impostor = generateSigningKeyPair();
let dir: string;
let file: string;
let now: number;
let audits: Array<Record<string, Json>>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-outbox-'));
  file = join(dir, 'app-message-outbox.json');
  now = 1_800_000_000;
  audits = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const open = () => new AppMessageOutboxStore(file, { now: () => now, audit: { write: (e) => void audits.push(e) } });
const msg = (extra: Record<string, unknown> = {}) =>
  buildAppMessage({ origin: ORIGIN, originPrivateKeyPkcs8: origin.privateKeyPkcs8, to: TO, recipientIdentityPublicKey: addressee.publicKey, topic: 'task.claimed', payload: new TextEncoder().encode('S3CRET-PAYLOAD'), now, lifetimeSeconds: 3600, ...extra });
const ackOf = (m: ReturnType<typeof msg>, key = addressee) => signAppMessageAck({ messageId: m.body.id, origin: ORIGIN, by: TO, at: now }, key.privateKeyPkcs8);
const keyOf = (uuid: string) => (uuid === TO ? addressee.publicKey : undefined);

describe('AppMessageOutboxStore', () => {
  it('keeps a message until the addressee signed ack, then drops it (also after a restart)', () => {
    const m = msg();
    open().enqueue(m);
    expect(open().list().map((e) => e.id)).toEqual([m.body.id]);
    expect(open().ack(ackOf(m), keyOf)).toMatchObject({ outcome: 'acked' });
    expect(open().list()).toEqual([]);
    expect(audits.map((a) => a.event)).toEqual(['app-message-acked']);
  });

  it('refuses an ack signed by someone else, or for an unknown message: the message stays', () => {
    const m = msg();
    const store = open();
    store.enqueue(m);
    const forged = store.ack(ackOf(m, impostor), keyOf);
    expect(forged).toMatchObject({ outcome: 'refused' });
    expect(forged.outcome === 'refused' && forged.message).toMatch(/invalid signature/);
    expect(store.ack(ackOf(msg()), keyOf)).toMatchObject({ outcome: 'unknown-message' });
    expect(store.list()).toHaveLength(1);
  });

  it('refuses an ack signed by a registered machine that is NOT the addressee of that message', () => {
    const m = msg();
    const store = open();
    store.enqueue(m);
    const third = generateSigningKeyPair();
    const bad = signAppMessageAck({ messageId: m.body.id, origin: ORIGIN, by: '3d6a4adc-40c3-4f5d-85b6-23456789abcd', at: now }, third.privateKeyPkcs8);
    expect(store.ack(bad, (u) => (u === '3d6a4adc-40c3-4f5d-85b6-23456789abcd' ? third.publicKey : keyOf(u)))).toMatchObject({ outcome: 'refused' });
    expect(store.list()).toHaveLength(1);
  });

  it('an expired message is removed with an audit line that names id, topic, addressee, attempts and holds NO payload', () => {
    const m = msg({ lifetimeSeconds: 600 });
    const store = open();
    store.enqueue(m);
    now += 601;
    expect(store.sweep().expired.map((e) => e.id)).toEqual([m.body.id]);
    expect(store.list()).toEqual([]);
    expect(open().list()).toEqual([]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ event: 'app-message-expired', id: m.body.id, topic: 'task.claimed', to: TO, attempts: 0 });
    expect(JSON.stringify(audits)).not.toContain('S3CRET');
    expect(readFileSync(file, 'utf8')).not.toContain('S3CRET');
  });

  it('a duplicate enqueue of the same id is one entry (idempotency key: same id); a DIFFERENT message under an existing id is refused', () => {
    const a = msg({ idempotencyKey: 'k1' });
    const store = open();
    expect(store.enqueue(a)).toEqual({ created: true });
    expect(store.enqueue(a)).toEqual({ created: false });
    expect(open().list()).toHaveLength(1);
    const b = msg({ idempotencyKey: 'k1', now: now + 5 });
    expect(a.body.id).toBe(b.body.id);
    expect(() => store.enqueue(b)).toThrow(/different message.*same id.*idempotency key/s);
  });

  it('due() hands out what to (re)send: new at once, then after a growing delay, never an expired one', () => {
    const m = msg();
    const store = open();
    store.enqueue(m);
    expect(store.due().map((e) => e.id)).toEqual([m.body.id]);
    store.markSent([m.body.id]);
    expect(store.due()).toEqual([]);
    now += 61;
    expect(store.due().map((e) => e.id)).toEqual([m.body.id]);
    store.markSent([m.body.id]);
    now += 61;
    expect(store.due()).toEqual([]);
    now += 60;
    expect(store.due()).toHaveLength(1);
    now += 3600;
    expect(store.due()).toEqual([]);
    expect(audits.at(-1)).toMatchObject({ event: 'app-message-expired', attempts: 2 });
  });

  it('a corrupt file is an error naming the file and the fix, never an empty outbox (queued messages would be lost silently)', () => {
    writeFileSync(file, '{nope');
    expect(() => open()).toThrow(/app-message-outbox\.json.*corrupt/s);
  });
});
