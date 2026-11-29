import { generateSigningKeyPair } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { describe, expect, it } from 'vitest';
import { runOnPeer } from './peerService.js';

// The connection of a request that waits for approval ended: the usual cause is the self-update restart of the target daemon (hold-for-approval.md, "Restart").

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';

const closedSession = (): PeerSession => ({ send: () => undefined, next: () => Promise.reject(new Error('connection closed')), close: () => undefined }) as unknown as PeerSession;
const input = { identity: generateSigningKeyPair(), source: A, target: B, shell: 'sh' as const, command: 'ls', now: 1_800_000_000 };

describe('a connection that ends while the request waits for approval', () => {
  it('names the likely cause (self-update restart), where to look and the fix, in one sentence', async () => {
    const e = await runOnPeer(closedSession(), { ...input, waitSeconds: 600 }).catch((err: Error) => err);
    expect(e).toBeInstanceOf(Error);
    const message = (e as Error).message;
    expect(message).toMatch(/^the connection ended while the request was waiting for approval: the target daemon restarted \(a self-update restarts it; see `machine log` on the target around \d{2}:\d{2}:\d{2} UTC\) or its owner revoked this machine; nothing was run: run the command again$/);
  });

  it('without a wait the generic connection error is kept as it was', async () => {
    const e = await runOnPeer(closedSession(), input).catch((err: Error) => err);
    expect((e as Error).message).toBe('connection closed');
  });
});
