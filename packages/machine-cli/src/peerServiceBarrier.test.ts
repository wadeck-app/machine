import { randomBytes } from 'node:crypto';
import { generateSigningKeyPair } from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';

// carriers.md Q3 / T-180: after a start, `run` requests wait (at most 5 s, decided by the scheduler) for the first carrier round, so a restriction held by a peer
// is applied before the first command. Only `run` waits: the carry frames and the hello are served at once, or the round could never finish.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

async function world(startBarrier: () => Promise<void>) {
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: { lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => undefined,
    usage: { count: () => 0, record: () => undefined },
    audit: { write: () => undefined },
    now: () => 1_800_000_000,
    onProblem: () => undefined,
    revocation: { state: () => ({ digest: '0'.repeat(64), version: 0, lists: [] }), install: () => ({ changed: false }), seen: () => undefined },
    startBarrier,
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
  closers.push(() => s.close());
  return s;
}

describe('start barrier on run requests', () => {
  it('a run waits for the barrier, the hello does not, and the run is answered once it opens', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => (open = r));
    const s = await world(() => gate);
    s.send({ type: 'hello', revocationDigest: '0'.repeat(64), revocationVersion: 0 });
    expect(await s.next()).toMatchObject({ type: 'hello' });
    s.send({ type: 'run', request: {} });
    const answer = s.next();
    const early = await Promise.race([answer.then(() => 'answered'), new Promise<string>((r) => setTimeout(() => r('waiting'), 150))]);
    expect(early).toBe('waiting');
    open();
    expect(await answer).toMatchObject({ type: 'refused' });
  });

  it('without a barrier a run is answered at once', async () => {
    const s = await world(() => Promise.resolve());
    s.send({ type: 'run', request: {} });
    expect(await s.next()).toMatchObject({ type: 'refused' });
  });
});
