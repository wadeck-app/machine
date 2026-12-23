import { generateSigningKeyPair, type PolicyReadAnswer } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { describe, expect, it } from 'vitest';
import { PEER_TOO_OLD_POLICY_MESSAGE, readPolicyOnPeer } from './policyReadRemote.js';

// The client of the `policy-read` frame: signs with the admin key, sends, and turns every answer into a result that names its cause and the next step.
// The exchange against a real peer service is in peerServicePolicyRead.test.ts.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const NOW = 1_800_000_000;

function fakeSession(reply: (frame: any) => unknown | Promise<unknown>) {
  const sent: any[] = [];
  let pending: Promise<unknown> = Promise.resolve(undefined);
  const session = {
    send: (frame: unknown) => {
      sent.push(frame);
      pending = Promise.resolve(reply(frame));
    },
    next: () => pending,
  } as unknown as PeerSession;
  return { session, sent };
}
const input = () => ({ adminPrivateKeyPkcs8: generateSigningKeyPair().privateKeyPkcs8, source: A, target: B, now: NOW, timeoutMs: 200 });

describe('readPolicyOnPeer', () => {
  it('sends one policy-read frame signed for the target and returns the parsed answer', async () => {
    const { session, sent } = fakeSession((frame) => ({ type: 'policy-read', id: frame.request.body.id, now: NOW, mode: 'admin', version: 0, highestSeen: 0 }));
    const result = await readPolicyOnPeer(session, input());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'policy-read', request: { body: { v: 1, source: A, target: B }, signature: expect.any(String) } });
    expect(result).toMatchObject({ ok: true, answer: { mode: 'admin', version: 0 } });
  });

  it('an older build (unknown-message) is peer-too-old, with the update and "nothing was signed"', async () => {
    const { session } = fakeSession(() => ({ type: 'refused', reason: 'unknown-message', message: 'this machine only understands {"type":"run"} requests' }));
    const result = await readPolicyOnPeer(session, input());
    expect(result).toEqual({ ok: false, reason: 'peer-too-old', message: PEER_TOO_OLD_POLICY_MESSAGE });
    expect(PEER_TOO_OLD_POLICY_MESSAGE).toContain('machine cli update');
    expect(PEER_TOO_OLD_POLICY_MESSAGE).toContain('Nothing was signed');
  });

  it('another refusal keeps its reason and message, bounded to printable ASCII', async () => {
    const { session } = fakeSession(() => ({ type: 'refused', reason: 'audit-unavailable', message: `disk full \u001b[31m${'x'.repeat(1000)}` }));
    const result = await readPolicyOnPeer(session, input());
    expect(result).toMatchObject({ ok: false, reason: 'audit-unavailable' });
    expect(!result.ok && result.message.length).toBeLessThan(420);
    expect(!result.ok && result.message).not.toContain('\u001b');
  });

  it('an answer to another request is malformed-answer and says the peer is incompatible', async () => {
    const { session } = fakeSession(() => ({ type: 'policy-read', id: '8c5d1e2f-3a4b-4c6d-8e7f-abcdef012345', now: NOW, mode: 'admin', version: 0, highestSeen: 0 }));
    const result = await readPolicyOnPeer(session, input());
    expect(result).toMatchObject({ ok: false, reason: 'malformed-answer', message: expect.stringContaining('incompatible version') });
  });

  it('an unknown field is malformed-answer, never ignored', async () => {
    const { session } = fakeSession((frame) => ({ type: 'policy-read', id: frame.request.body.id, now: NOW, mode: 'admin', version: 0, highestSeen: 0, extra: true }) satisfies Partial<PolicyReadAnswer> & { extra: boolean });
    expect(await readPolicyOnPeer(session, input())).toMatchObject({ ok: false, reason: 'malformed-answer' });
  });

  it('no answer in time rejects with the cause and where to look', async () => {
    const { session } = fakeSession(() => new Promise(() => undefined));
    await expect(readPolicyOnPeer(session, input())).rejects.toThrow(/no answer from the peer within 200 ms.*machine status/);
  });
});
