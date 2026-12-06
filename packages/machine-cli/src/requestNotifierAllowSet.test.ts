import { parseAllowSetNotice, type Json } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { createRequestNotifier, type NoticePeer, type NotifierSession } from './requestNotifier.js';

// The summary notice of a NEW allow set (allow-set-request.md): told once per set to the recipients, best effort, with the delivery of the request notices. A
// recipient whose build does not read it (the admin side of sets is not built yet) is named in the audit log; it must NOT be marked "outdated", because that
// would also stop the ordinary request notices to it for an hour.

const SELF = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const ADMIN = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const CALLER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const SET = '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const peerOf = (uuid: string): NoticePeer | undefined => (uuid === ADMIN ? ({ peerId: uuid, name: 'admin', identityPublicKey: 'k', pairSecret: Buffer.alloc(32) } as NoticePeer) : undefined);

function setup(answer: (frame: { type: string; id: string }) => unknown) {
  const audit: Array<Record<string, Json>> = [];
  const frames: Array<{ type: string; id: string }> = [];
  const connect = async (): Promise<NotifierSession> => {
    let sent: { type: string; id: string } | undefined;
    return { send: (m) => ((sent = m as never), frames.push(m as never)), next: () => Promise.resolve(answer(sent as never)), close: () => undefined };
  };
  const clock = { value: 1_800_000_000 };
  const notifier = createRequestNotifier({ self: { uuid: SELF, name: 'laptop' }, recipients: () => [ADMIN], peerOf, connect, audit: (e) => audit.push(e), problem: () => undefined, now: () => clock.value, sleep: async () => undefined, ackTimeoutMs: 20 });
  return { notifier, audit, frames };
}
const summary = { id: SET, digest: 'a'.repeat(64), name: 'task remote', count: 3, peer: CALLER, peerName: 'caller', deadline: 1_800_086_400 };

describe('allowSet notice', () => {
  it('sends ONE summary frame (no entry, no command text) to each recipient', async () => {
    const t = setup((f) => ({ type: 'notice-ack', id: f.id }));
    t.notifier.allowSet?.(summary);
    await t.notifier.whenIdle();
    expect(t.frames).toHaveLength(1);
    const parsed = parseAllowSetNotice(t.frames[0]);
    expect(parsed.ok).toBe(true);
    expect(t.frames[0]).toMatchObject({ type: 'allow-set-notice', id: SET, count: 3, peer: CALLER, ts: 1_800_000_000 });
    expect(Object.keys(t.frames[0] as object)).not.toContain('entries');
    expect(t.audit).toEqual([]);
  });

  it('a recipient that does not understand it is named in the audit log, loudly, and is NOT marked outdated for the request notices', async () => {
    const t = setup((f) => (f.type === 'allow-set-notice' ? { type: 'refused', reason: 'unknown-message', message: 'x' } : { type: 'notice-ack', id: f.id }));
    t.notifier.allowSet?.(summary);
    await t.notifier.whenIdle();
    const line = t.audit.find((e) => e.event === 'notice-undelivered');
    expect(line).toMatchObject({ recipient: ADMIN, recipientName: 'admin', kind: 'allow-set-notice', cause: 'refused: unknown-message' });
    expect(String(line?.message)).toMatch(/admin|update/);
    expect(t.audit.some((e) => e.event === 'notice-recipient-outdated')).toBe(false);
    // the ordinary notices still go
    t.notifier.held({ id: '0b4e28ba-2fa1-4d3b-a3f4-0123456789ab', peer: CALLER, peerName: 'caller', shell: 'sh', command: 'echo hi', deadline: 1_800_000_100 });
    await t.notifier.whenIdle();
    expect(t.frames.map((f) => f.type)).toEqual(['allow-set-notice', 'request-notice']);
  });
});
