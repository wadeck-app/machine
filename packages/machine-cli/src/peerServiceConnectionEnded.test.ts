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
  it('does not claim the command was not run; names the likely cause, where to look and the fix, in one sentence', async () => {
    const e = await runOnPeer(closedSession(), { ...input, waitSeconds: 600 }).catch((err: Error) => err);
    expect(e).toBeInstanceOf(Error);
    const message = (e as Error).message;
    expect(message).toMatch(/^the connection ended before the answer: the command may or may not have run \(it was either running or waiting for approval\); likely the target daemon restarted \(a self-update does that\) or its owner revoked this machine: check `machine log` on the target around \d{2}:\d{2}:\d{2} UTC before running it again$/);
  });

  it('without a wait says the same, without the approval case', async () => {
    const e = await runOnPeer(closedSession(), input).catch((err: Error) => err);
    expect((e as Error).message).toMatch(/^the connection ended before the answer: the command may or may not have run; likely the target daemon restarted .* before running it again$/);
  });
});
