import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateSigningKeyPair, introductionPairSecret, newCandidacyRandom, parseIntroductionKey, type Json } from '@wadeck-app/machine-core';
import { connectAsGuest, listenForPeers, type PeerListener, type PeerSession } from '@wadeck-app/machine-transport';
import { createIntroductionService, type IntroductionService } from './introductionService.js';
import { provision } from './testing.js';

// The introduction window of the daemon (relay-free.md 3.1, 3.2): opened by a human over the local API, one candidate, decisions forwarded to the waiting session.

let root: string;
let a: string;
let b: string;
let t: number;
let listener: PeerListener;
let service: IntroductionService;
let audits: Array<Record<string, Json>>;
let logs: string[];
const closers: Array<() => void> = [];
const stranger = generateSigningKeyPair();

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-intro-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, []);
  t = Date.now();
  audits = [];
  logs = [];
});
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
  listener?.close();
  rmSync(root, { recursive: true, force: true });
});

async function boot(configDir = a, options: { candidacyTimeoutMs?: number; deliverTimeoutMs?: number } = {}): Promise<void> {
  service = createIntroductionService({
    configDir,
    nowMs: () => t,
    audit: (entry) => audits.push(entry),
    log: (line) => logs.push(line),
    addresses: () => ({ addresses: [{ host: '192.168.1.20', port: 47921 }] }),
    ...(options.candidacyTimeoutMs !== undefined ? { candidacyTimeoutMs: options.candidacyTimeoutMs } : {}),
    ...(options.deliverTimeoutMs !== undefined ? { deliverTimeoutMs: options.deliverTimeoutMs } : {}),
  });
  closers.push(() => service.stop());
  listener = await listenForPeers({
    identity: generateSigningKeyPair(),
    host: '127.0.0.1',
    port: 0,
    resolvePeer: () => undefined,
    onSession: () => undefined,
    onRejected: (reason) => logs.push(`rejected: ${reason}`),
    onUnknownPeer: (info) => service.onUnknownPeer(info),
  });
}

const openWindow = (minutes?: number) => service.open(minutes === undefined ? {} : { minutes });
const keyOf = (answer: Awaited<ReturnType<typeof openWindow>>): string => {
  if (!answer.ok) throw new Error(`window not open: ${answer.message}`);
  return answer.key;
};
const knock = (key: string, who = stranger) => connectAsGuest({ identity: who, host: '127.0.0.1', port: listener.port, introductionSecret: introductionPairSecret(key) });
const frame = (who = stranger, extra: Record<string, unknown> = {}) => ({ type: 'candidacy', name: 'newbox', hostname: 'newbox.lan', identityPublicKey: who.publicKey, random: newCandidacyRandom(), uuid: '3f2b8c1e-7a4d-4e6f-9b0a-1c2d3e4f5a6b', ...extra });
async function until(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function candidate(key: string, who = stranger): Promise<{ session: PeerSession; first: unknown }> {
  const session = await knock(key, who);
  closers.push(() => session.close());
  session.send(frame(who));
  return { session, first: await session.next() };
}

describe('opening the window', () => {
  it('a machine without the encrypted admin key refuses before anything is opened, naming the fix', async () => {
    await boot(b);
    const answer = await openWindow();
    expect(answer).toMatchObject({ ok: false, reason: 'no-admin-key' });
    if (!answer.ok) {
      expect(answer.message).toMatch(/admin key/);
      expect(answer.message).toMatch(/machine admin share-key|holds the admin key/);
    }
    expect(audits).toEqual([]);
    expect(service.status()).toMatchObject({ ok: true, open: false });
  });

  it('opens: the key (shown once), its minutes, the addresses and one audit line without the key', async () => {
    await boot();
    const answer = await openWindow(7);
    expect(answer).toMatchObject({ ok: true, minutes: 7, addresses: ['192.168.1.20:47921'] });
    const key = keyOf(answer);
    expect(parseIntroductionKey(key)).toEqual({ ok: true, key });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ event: 'introduction-opened', minutes: 7 });
    expect(JSON.stringify(audits)).not.toContain(key);
    expect(JSON.stringify(service.status())).not.toContain(key.slice(0, 4));
  });

  it('refuses a second window while one is open, and a bad number of minutes, each with the way out', async () => {
    await boot();
    await openWindow();
    expect(await openWindow()).toMatchObject({ ok: false, reason: 'already-open' });
    const again = await openWindow();
    if (!again.ok) expect(again.message).toMatch(/machine admin invite --close/);
    service.close();
    expect(await openWindow(99)).toMatchObject({ ok: false, reason: 'bad-minutes' });
  });

  it('a window that ran out is closed, audited once, and a new one may be opened', async () => {
    await boot();
    await openWindow(1);
    t += 61_000;
    expect(service.status()).toMatchObject({ open: false, closedBecause: 'timeout' });
    expect(service.status()).toMatchObject({ open: false, closedBecause: 'timeout' });
    expect(audits.filter((e) => e['event'] === 'introduction-closed')).toEqual([expect.objectContaining({ reason: 'timeout' })]);
    expect((await openWindow()).ok).toBe(true);
  });

  it('close() ends it with the reason closed', async () => {
    await boot();
    await openWindow();
    expect(service.close()).toMatchObject({ ok: true, open: false, closedBecause: 'closed' });
    expect(audits.at(-1)).toMatchObject({ event: 'introduction-closed', reason: 'closed' });
  });
});

describe('a candidate knocks', () => {
  it('closed window: the key is refused as an unregistered key, nothing else', async () => {
    await boot();
    await expect(knock('ABCD-EFGH-JKMN-PQRS')).rejects.toThrow(/closed the connection/);
    expect(logs.join('\n')).toMatch(/is not registered on this machine/);
    expect(audits).toEqual([]);
  });

  it('the right key and a good candidacy: pending, listed for the approver with its address, audited without any key', async () => {
    await boot();
    const key = keyOf(await openWindow());
    const { first } = await candidate(key);
    expect(first).toMatchObject({ type: 'candidacy-result', status: 'pending' });
    const list = service.candidacies();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'newbox', hostname: 'newbox.lan', identityPublicKey: stranger.publicKey, uuid: '3f2b8c1e-7a4d-4e6f-9b0a-1c2d3e4f5a6b', source: 'introduction', status: 'pending' });
    expect(list[0]?.observedIp).toMatch(/127\.0\.0\.1/);
    const accepted = audits.find((e) => e['event'] === 'introduction-accepted');
    expect(accepted).toMatchObject({ name: 'newbox', hostname: 'newbox.lan' });
    expect(JSON.stringify(audits)).not.toContain(key);
    expect(JSON.stringify(logs)).not.toContain(key);
  });

  it('a wrong key is counted, audited with its address and a reason code, and costs the stranger nothing it could read', async () => {
    await boot();
    await openWindow();
    await expect(knock('0000-0000-0000-0000')).rejects.toThrow(/introduction/);
    await until(() => audits.some((e) => e['event'] === 'introduction-failed'), 'failed audit');
    expect(audits.find((e) => e['event'] === 'introduction-failed')).toMatchObject({ reason: 'bad-proof', address: expect.stringMatching(/127\.0\.0\.1/) });
  });

  it('3 failures from one address block it: even the right key is then refused from there, with the reason in the log', async () => {
    await boot();
    const key = keyOf(await openWindow());
    for (let i = 0; i < 3; i++) await expect(knock('0000-0000-0000-0000')).rejects.toThrow();
    await until(() => audits.filter((e) => e['event'] === 'introduction-failed').length === 3, 'three failures');
    await expect(knock(key)).rejects.toThrow();
    expect(logs.join('\n')).toMatch(/blocked/);
  });

  it('a candidacy whose key is not the TLS key is refused with its cause and nothing is stored', async () => {
    await boot();
    const key = keyOf(await openWindow());
    const session = await knock(key);
    closers.push(() => session.close());
    session.send(frame(generateSigningKeyPair()));
    expect(await session.next()).toMatchObject({ type: 'candidacy-result', status: 'refused', message: expect.stringMatching(/TLS/) });
    expect(service.candidacies()).toEqual([]);
    expect(audits.find((e) => e['event'] === 'introduction-failed')).toMatchObject({ reason: 'candidacy-refused' });
  });

  it('after the candidacy every other frame is the fixed unknown-message refusal', async () => {
    await boot();
    const key = keyOf(await openWindow());
    const { session } = await candidate(key);
    session.send({ type: 'run', request: {} });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });

  it('a first frame that is not a candidacy is refused the same way and the guest gets nothing else', async () => {
    await boot();
    const key = keyOf(await openWindow());
    const session = await knock(key);
    closers.push(() => session.close());
    session.send({ type: 'deliver-document', document: {} });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'unknown-message' });
    expect(service.candidacies()).toEqual([]);
  });

  it('a guest that sends no candidacy in time is dropped', async () => {
    await boot(a, { candidacyTimeoutMs: 150 });
    const key = keyOf(await openWindow());
    const session = await knock(key);
    await expect(session.next()).rejects.toThrow();
  });

  it('one slot: while the first candidate holds it, another key is refused', async () => {
    await boot();
    const key = keyOf(await openWindow());
    await candidate(key);
    await expect(knock(key, generateSigningKeyPair())).rejects.toThrow();
    expect(logs.join('\n')).toMatch(/slot/);
  });

  it('the same key may reconnect and resumes: the same candidacy id, pending again', async () => {
    await boot();
    const key = keyOf(await openWindow());
    const first = await candidate(key);
    const id = service.candidacies()[0]?.id;
    first.session.close();
    await until(() => service.status().ok && 'candidate' in service.status() && (service.status() as { candidate?: { connected: boolean } }).candidate?.connected === false, 'disconnected');
    const second = await knock(key);
    closers.push(() => second.close());
    second.send(frame(stranger, { random: service.candidacies()[0]?.random }));
    expect(await second.next()).toMatchObject({ type: 'candidacy-result', status: 'pending' });
    expect(service.candidacies()).toHaveLength(1);
    expect(service.candidacies()[0]?.id).toBe(id);
  });
});

describe('the decision of the approver', () => {
  const approval = { v: 1, sealed: 'x'.repeat(1000) };

  it('approve: the sealed approval reaches the candidate, the window closes (decided), audit closed', async () => {
    await boot();
    const key = keyOf(await openWindow());
    const { session } = await candidate(key);
    const id = service.candidacies()[0]?.id as string;
    expect(service.decide({ id, approval })).toEqual({ ok: true });
    expect(await session.next()).toEqual({ type: 'candidacy-result', status: 'approved', approval });
    expect(service.status()).toMatchObject({ open: false, closedBecause: 'decided' });
    expect(audits.at(-1)).toMatchObject({ event: 'introduction-closed', reason: 'decided' });
    // closed: the next knock is refused as an unregistered key
    await expect(knock(key)).rejects.toThrow();
  });

  it('reject: the candidate hears rejected and the window closes', async () => {
    await boot();
    const key = keyOf(await openWindow());
    const { session } = await candidate(key);
    const id = service.candidacies()[0]?.id as string;
    expect(service.decide({ id, reject: true })).toEqual({ ok: true });
    expect(await session.next()).toEqual({ type: 'candidacy-result', status: 'rejected' });
    expect(service.status()).toMatchObject({ open: false, closedBecause: 'decided' });
  });

  it('a candidate that is gone: the decision is refused and says why, the window stays open (it may reconnect)', async () => {
    await boot();
    const key = keyOf(await openWindow());
    const { session } = await candidate(key);
    const id = service.candidacies()[0]?.id as string;
    session.close();
    await until(() => (service.status() as { candidate?: { connected: boolean } }).candidate?.connected === false, 'disconnected');
    const answer = service.decide({ id, approval });
    expect(answer).toMatchObject({ ok: false, reason: 'not-connected' });
    if (!answer.ok) expect(answer.message).toMatch(/machine join --via/);
    expect(service.status()).toMatchObject({ open: true });
  });

  it('an unknown id, no window, an oversized approval and a missing decision are refused with their cause', async () => {
    await boot();
    expect(service.decide({ id: 'nope', approval })).toMatchObject({ ok: false, reason: 'no-window' });
    const key = keyOf(await openWindow());
    await candidate(key);
    expect(service.decide({ id: 'nope', approval })).toMatchObject({ ok: false, reason: 'unknown' });
    const id = service.candidacies()[0]?.id as string;
    expect(service.decide({ id, approval: { blob: 'x'.repeat(17 * 1024) } })).toMatchObject({ ok: false, reason: 'too-large' });
    expect(service.decide({ id })).toMatchObject({ ok: false, reason: 'bad-request' });
    expect(service.status()).toMatchObject({ open: true });
  });

  it('the status carries the candidate (name, address, connected) and never a key', async () => {
    await boot();
    const key = keyOf(await openWindow());
    await candidate(key);
    const status = JSON.stringify(service.status());
    expect(status).toMatch(/newbox/);
    expect(status).not.toContain(key);
  });
});

describe('documents for the approved machine over the same session (relay-free.md section 10)', () => {
  const document = (id: string) => ({ body: { id, kind: 'aliases', to: 'x' }, signature: 's' });
  async function approved(): Promise<{ session: PeerSession; id: string }> {
    await boot();
    const { session } = await candidate(keyOf(await openWindow()));
    const id = service.candidacies()[0]?.id ?? '';
    expect(service.decide({ id, approval: { v: 1 } })).toEqual({ ok: true });
    expect(await session.next()).toMatchObject({ status: 'approved' });
    return { session, id };
  }

  it('sends the document on the session of the approved machine and resolves when it acknowledges', async () => {
    const { session, id } = await approved();
    const sent = service.deliver(id, document('d1'));
    expect(await session.next()).toEqual({ type: 'introduction-document', document: document('d1') });
    session.send({ type: 'introduction-document-ack', id: 'd1' });
    expect(await sent).toEqual({ ok: true });
  });

  it('a machine that never acknowledges is a refusal with a cause, not a hang', async () => {
    await boot(a, { deliverTimeoutMs: 100 });
    const { session } = await candidate(keyOf(await openWindow()));
    const id = service.candidacies()[0]?.id ?? '';
    service.decide({ id, approval: { v: 1 } });
    await session.next();
    const answer = await service.deliver(id, document('d1'));
    expect(answer).toMatchObject({ ok: false, reason: 'no-answer' });
    if (!answer.ok) expect(answer.message).toMatch(/did not acknowledge/);
  });

  it('an unknown candidate, a pending one and a disconnected one are refused with the cause', async () => {
    await boot();
    const { session } = await candidate(keyOf(await openWindow()));
    const id = service.candidacies()[0]?.id ?? '';
    expect(await service.deliver('nope', document('d1'))).toMatchObject({ ok: false, reason: 'unknown' });
    expect(await service.deliver(id, document('d1'))).toMatchObject({ ok: false, reason: 'not-approved' });
    service.decide({ id, approval: { v: 1 } });
    await session.next();
    session.close();
    await until(() => service.status().ok && (service.status() as { candidate?: { connected: boolean } }).candidate?.connected === false, 'session gone');
    expect(await service.deliver(id, document('d1'))).toMatchObject({ ok: false, reason: 'not-connected' });
  });

  it('finish tells the machine that nothing more comes (introduction-end)', async () => {
    const { session, id } = await approved();
    expect(service.finish(id)).toEqual({ ok: true });
    expect(await session.next()).toEqual({ type: 'introduction-end' });
  });

  it('the session of the approved machine outlives the 5 s of the others (it still has documents to receive)', async () => {
    const { session } = await approved();
    await new Promise((r) => setTimeout(r, 300));
    session.send({ type: 'introduction-document-ack', id: 'unrelated' });
    expect(service.status()).toMatchObject({ ok: true });
  });
});
