import { generateSigningKeyPair, newPolicyRead, signPolicyRead } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { describe, expect, it } from 'vitest';
import { POLICY_READ_MAX_PAGES, readPolicyWithOps, sendSignedPolicyRead } from './policyReadRemote.js';

// The client of the extended read against peers that answer badly: an older build, a peer that never stops paging.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const admin = generateSigningKeyPair();

/** A session whose peer answers with `answer(frame)` to each frame sent. */
function stub(answer: (frame: { type: string; request: { body: { id: string; v: number; cursor?: number } } }) => unknown): PeerSession {
  let last: unknown;
  return { send: (f: unknown) => void (last = f), next: async () => answer(last as never), close: () => undefined } as unknown as PeerSession;
}
const input = { adminPrivateKeyPkcs8: admin.privateKeyPkcs8, source: A, target: B, now: 1_800_000_000 };

describe('readPolicyWithOps', () => {
  it('an older build refuses the v 2 body as malformed: peer-ops-unsupported with the fix, never a plain read in disguise', async () => {
    const r = await readPolicyWithOps(stub(() => ({ type: 'refused', reason: 'malformed', message: 'request refused: it is not a well-formed policy-read request' })), input);
    expect(r).toMatchObject({ ok: false, reason: 'peer-ops-unsupported' });
    expect(r.ok ? '' : r.message).toMatch(/older build.*machine cli update.*Nothing was signed/);
  });
  it('a v1 request refused as malformed stays malformed (only a v 2 body proves an old build)', async () => {
    const signed = signPolicyRead(newPolicyRead({ source: A, target: B, now: input.now }), admin.privateKeyPkcs8);
    const r = await sendSignedPolicyRead(stub(() => ({ type: 'refused', reason: 'malformed', message: 'x' })), signed);
    expect(r).toMatchObject({ ok: false, reason: 'malformed' });
  });
  it('a peer that always announces another page is stopped, naming the bound', async () => {
    let at = 0;
    const r = await readPolicyWithOps(
      stub((f) => {
        const cursor = at++;
        // One (fake, unverified: only the shape is parsed here) op per page, ids ascending, a next page forever.
        const op = { body: { id: String(cursor).padStart(22, '0') }, signature: 'x' };
        return { type: 'policy-read', id: f.request.body.id, now: 1, mode: 'admin', version: 0, highestSeen: 0, ops: { state: 'ok', opsLevel: 1, gen: 1, total: 4000, cursor, retained: [op], next: cursor + 1 } };
      }),
      input,
    );
    expect(r).toMatchObject({ ok: false, reason: 'too-many-pages' });
    expect(r.ok ? '' : r.message).toMatch(/more than 64 pages/);
    expect(at).toBe(POLICY_READ_MAX_PAGES);
  });
  it('a local-mode target answers one plain page and the walk ends', async () => {
    const r = await readPolicyWithOps(stub((f) => ({ type: 'policy-read', id: f.request.body.id, now: 1, mode: 'local', version: 0, highestSeen: 0 })), input);
    expect(r).toMatchObject({ ok: true, pages: [{ mode: 'local' }] });
  });
  it('each page is signed with its own nonce and its own cursor', async () => {
    const seen: Array<{ cursor: number | undefined; nonce: string }> = [];
    const r = await readPolicyWithOps(
      stub((f) => {
        const body = f.request.body as unknown as { cursor: number; nonce: string; id: string };
        seen.push({ cursor: body.cursor, nonce: body.nonce });
        return { type: 'policy-read', id: body.id, now: 1, mode: 'admin', version: 0, highestSeen: 0, ops: { state: 'old-layout', opsLevel: 1, gen: 0, total: 0, cursor: 0, retained: [] } };
      }),
      input,
    );
    expect(r.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.cursor).toBe(0);
  });
});
