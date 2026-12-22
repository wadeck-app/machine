import { randomBytes } from 'node:crypto';
import { buildAllowSetNotice, generateSigningKeyPair, type Json } from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';

// Recipient side of `allow-set-notice` (allow-set-request.md, MACH-145): a summary from a trusted peer, information only.
// Before this reader existed the frame was refused `unknown-message` by every current build.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const CALLER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const SET_ID = '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab';

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

const frame = (over: Record<string, unknown> = {}) => ({ ...buildAllowSetNotice({ id: SET_ID, digest: 'a'.repeat(64), name: 'ci batch', count: 3, peer: CALLER, peerName: 'caller', deadline: 1_800_003_600, now: 1_800_000_000 }), ...over });

async function world(over: { notices?: boolean } = {}) {
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const audit: Array<Record<string, Json>> = [];
  const stored: unknown[] = [];
  const runs: unknown[] = [];
  const state = { revoked: false };
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: { lookup: (key) => (key === a.publicKey && !state.revoked ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => undefined,
    usage: { count: () => 0, record: () => undefined },
    audit: { write: (e) => void audit.push(e) },
    now: () => 1_800_000_000,
    run: async (o) => {
      runs.push(o);
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 };
    },
    onProblem: () => undefined,
    ...(over.notices === false ? {} : { notices: { record: (n: unknown) => void stored.push(n), end: () => undefined } }),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const connect = async (): Promise<PeerSession> => {
    const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  };
  const exchange = async (f: unknown): Promise<any> => {
    const s = await connect();
    s.send(f);
    return await s.next();
  };
  return { audit, stored, runs, state, connect, exchange };
}

describe('allow-set-notice: recipient side', () => {
  it('acknowledges the summary of a trusted peer and audits it, without the name of the set or any command', async () => {
    const w = await world();
    const answer = await w.exchange(frame());
    expect(answer).toEqual({ type: 'notice-ack', id: SET_ID });
    expect(w.audit.find((e) => e.event === 'allow-set-notice')).toMatchObject({ source: A, setId: SET_ID, count: 3 });
    expect(w.audit.map((e) => e.event)).not.toContain('refused');
    // Information only: nothing ran and nothing was stored as a request notice.
    expect(w.runs).toEqual([]);
    expect(w.stored).toEqual([]);
  });

  it('refuses a bad frame as bad-notice and names the cause', async () => {
    const w = await world();
    const answer = await w.exchange(frame({ count: 0 }));
    expect(answer).toMatchObject({ type: 'refused', reason: 'bad-notice' });
    expect(String(answer.message)).toContain('allow-set-notice');
    expect(w.audit.find((e) => e.event === 'refused')).toMatchObject({ reason: 'bad-notice' });
  });

  it('refuses a peer revoked since the session began', async () => {
    const w = await world();
    const s = await w.connect();
    w.state.revoked = true;
    s.send(frame());
    expect(await s.next()).toMatchObject({ type: 'refused', reason: 'peer-revoked' });
  });

  it('without the notices dependency it stays an unknown message', async () => {
    const w = await world({ notices: false });
    const answer = await w.exchange(frame());
    expect(answer).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });
});
