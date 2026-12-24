import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair } from './keys.js';
import { buildAppMessage, signAppMessageAck } from './appMessage.js';
import { appMessageFrame, parseAppMessageAnswer, APP_MESSAGE_ANSWER_TYPE } from './appMessageWire.js';

// distributed-mode.md plan step 6 (direct send): the wire frames. The answer comes from a peer, so it is untrusted: strict parse, printable, bounded.

const ORIGIN = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const TO = '2c5f39cb-3fb2-4e4c-b4a5-123456789abc';
const o = generateSigningKeyPair();
const t = generateSigningKeyPair();
const message = buildAppMessage({ origin: ORIGIN, originPrivateKeyPkcs8: o.privateKeyPkcs8, to: TO, recipientIdentityPublicKey: t.publicKey, topic: 'task', payload: new Uint8Array([1]), now: 1_800_000_000 });
const ack = signAppMessageAck({ messageId: message.body.id, origin: ORIGIN, by: TO, at: 1_800_000_001 }, t.privateKeyPkcs8);

describe('app-message wire', () => {
  it('the frame carries the signed message under `message`', () => {
    expect(appMessageFrame(message)).toEqual({ type: 'app-message', message });
  });

  it('a handled or duplicate answer carries the signed ack', () => {
    for (const status of ['handled', 'duplicate']) {
      const r = parseAppMessageAnswer({ type: APP_MESSAGE_ANSWER_TYPE, id: message.body.id, status, ack }, message.body.id);
      expect(r).toMatchObject({ kind: 'acked', status });
    }
  });

  it('a handled answer without an ack is invalid, never read as acknowledged', () => {
    const r = parseAppMessageAnswer({ type: APP_MESSAGE_ANSWER_TYPE, id: message.body.id, status: 'handled' }, message.body.id);
    expect(r).toMatchObject({ kind: 'invalid' });
  });

  it('in-doubt and not-allowed are NOT acknowledgements and carry their text', () => {
    const doubt = parseAppMessageAnswer({ type: APP_MESSAGE_ANSWER_TYPE, id: message.body.id, status: 'in-doubt', message: 'maybe ran' }, message.body.id);
    expect(doubt).toEqual({ kind: 'not-acked', status: 'in-doubt', message: 'maybe ran' });
    const no = parseAppMessageAnswer({ type: APP_MESSAGE_ANSWER_TYPE, id: message.body.id, status: 'not-allowed', cause: 'c', fix: 'machine admin message-rights allow x' }, message.body.id);
    expect(no).toMatchObject({ kind: 'not-acked', status: 'not-allowed' });
    expect(no.kind === 'not-acked' && no.message).toContain('machine admin message-rights allow x');
  });

  it('an in-doubt answer that smuggles an ack is still not an acknowledgement', () => {
    const r = parseAppMessageAnswer({ type: APP_MESSAGE_ANSWER_TYPE, id: message.body.id, status: 'in-doubt', message: 'm', ack }, message.body.id);
    expect(r.kind).toBe('not-acked');
  });

  it('a refusal of the peer is reported with its reason; an old build (unknown-message) says to update it', () => {
    expect(parseAppMessageAnswer({ type: 'refused', reason: 'bad-signature', message: 'x' }, message.body.id)).toMatchObject({ kind: 'refused', reason: 'bad-signature' });
    expect(parseAppMessageAnswer({ type: 'refused', reason: 'unknown-message', message: 'x' }, message.body.id)).toMatchObject({ kind: 'peer-too-old' });
  });

  it('an answer for another message or of another shape is invalid', () => {
    expect(parseAppMessageAnswer({ type: APP_MESSAGE_ANSWER_TYPE, id: 'other', status: 'handled', ack }, message.body.id).kind).toBe('invalid');
    expect(parseAppMessageAnswer('nope', message.body.id).kind).toBe('invalid');
    expect(parseAppMessageAnswer({ type: APP_MESSAGE_ANSWER_TYPE, id: message.body.id, status: 'weird' }, message.body.id).kind).toBe('invalid');
  });

  it('text from the peer is bounded printable ASCII', () => {
    const r = parseAppMessageAnswer({ type: APP_MESSAGE_ANSWER_TYPE, id: message.body.id, status: 'in-doubt', message: `bad\u001b[31m${'x'.repeat(2000)}` }, message.body.id);
    expect(r.kind === 'not-acked' && r.message.length).toBeLessThanOrEqual(600);
    expect(r.kind === 'not-acked' && /\u001b/.test(r.message)).toBe(false);
  });
});
