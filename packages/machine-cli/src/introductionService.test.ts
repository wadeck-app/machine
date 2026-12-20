import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, generateSigningKeyPair, introductionPairSecret, keyId, newCandidacyRandom, parseIntroductionPin, type Json } from '@wadeck-app/machine-core';
import { connectAsGuest, listenForPeers, openGuestChannel, type PeerListener, type PeerSession } from '@wadeck-app/machine-transport';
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

async function boot(configDir = a, options: { candidacyTimeoutMs?: number; deliverTimeoutMs?: number; pin?: string; discoveryNote?: () => Promise<string | undefined> } = {}): Promise<void> {
  service = createIntroductionService({
    configDir,
    nowMs: () => t,
    audit: (entry) => audits.push(entry),
    log: (line) => logs.push(line),
    addresses: () => ({ addresses: [{ host: '192.168.1.20', port: 47921 }] }),
    kdf: CHEAP_KDF,
    ...(options.discoveryNote !== undefined ? { discoveryNote: options.discoveryNote } : {}),
    ...(options.candidacyTimeoutMs !== undefined ? { candidacyTimeoutMs: options.candidacyTimeoutMs } : {}),
    ...(options.deliverTimeoutMs !== undefined ? { deliverTimeoutMs: options.deliverTimeoutMs } : {}),
    ...(options.pin !== undefined ? { pinRandom: scriptedPin(options.pin) } : {}),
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

/** A random source that gives exactly this PIN (the 2-byte draw of newIntroductionPin). */
const scriptedPin = (pin: string) => (n: number): Buffer => {
  if (n !== 2) throw new Error(`the PIN draw is 2 bytes, got ${n}`);
  return Buffer.from([Number(pin) >> 8, Number(pin) & 255]);
};
/** The PIN as a whole word: a 4-digit number may otherwise hide in a port or a time. */
const wholeWord = (pin: string): RegExp => new RegExp(`(?<![0-9])${pin}(?![0-9])`);
const wrongPin = (right: string): string => (right === '0000' ? '0001' : '0000');
const openWindow = (minutes?: number) => service.open(minutes === undefined ? {} : { minutes });
const pinOf = (answer: Awaited<ReturnType<typeof openWindow>>): string => {
  if (!answer.ok) throw new Error(`window not open: ${answer.message}`);
  return answer.pin;
};
// A cheap PIN stretch on both sides: the real one costs about 1 s per derivation.
const CHEAP_KDF = { N: 1024, r: 8, p: 1 };
const knock = (pin: string, who = stranger) => connectAsGuest({ identity: who, host: '127.0.0.1', port: listener.port, introductionSecret: introductionPairSecret(pin, CHEAP_KDF) });
const frame = (who = stranger, extra: Record<string, unknown> = {}) => ({ type: 'candidacy', name: 'newbox', hostname: 'newbox.lan', identityPublicKey: who.publicKey, random: newCandidacyRandom(), uuid: '3f2b8c1e-7a4d-4e6f-9b0a-1c2d3e4f5a6b', ...extra });
async function until(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function candidate(pin: string, who = stranger): Promise<{ session: PeerSession; first: unknown }> {
  const session = await knock(pin, who);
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

  it('opens: the PIN (4 digits, shown once), its minutes, the addresses and one audit line without the PIN', async () => {
    await boot(a, { pin: '7316' });
    const answer = await openWindow(7);
    expect(answer).toMatchObject({ ok: true, pin: '7316', minutes: 7, addresses: ['192.168.1.20:47921'] });
    expect(answer).not.toHaveProperty('key');
    const pin = pinOf(answer);
    expect(parseIntroductionPin(pin)).toEqual({ ok: true, pin });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ event: 'introduction-opened', minutes: 7 });
    expect(JSON.stringify(audits)).not.toMatch(wholeWord(pin));
    expect(JSON.stringify(service.status())).not.toMatch(wholeWord(pin));
  });

  it('a PIN is generated by default and the window lasts 15 minutes at most: the default is 15, --minutes only shortens it', async () => {
    await boot();
    const answer = await openWindow();
    expect(answer).toMatchObject({ ok: true, minutes: 15 });
    expect(pinOf(answer)).toMatch(/^[0-9]{4}$/);
    service.close();
    expect(await openWindow(16)).toMatchObject({ ok: false, reason: 'bad-minutes' });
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
  it('closed window: a PIN is refused as an unregistered key, nothing else', async () => {
    await boot();
    await expect(knock('4821')).rejects.toThrow(/closed the connection/);
    expect(logs.join('\n')).toMatch(/is not registered on this machine/);
    expect(audits).toEqual([]);
  });

  it('the right PIN and a good candidacy: pending, listed for the approver with its address, audited without any PIN', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    const { first } = await candidate(pin);
    expect(first).toMatchObject({ type: 'candidacy-result', status: 'pending' });
    const list = service.candidacies();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'newbox', hostname: 'newbox.lan', identityPublicKey: stranger.publicKey, uuid: '3f2b8c1e-7a4d-4e6f-9b0a-1c2d3e4f5a6b', source: 'introduction', status: 'pending' });
    expect(list[0]?.observedIp).toMatch(/127\.0\.0\.1/);
    const accepted = audits.find((e) => e['event'] === 'introduction-accepted');
    expect(accepted).toMatchObject({ name: 'newbox', hostname: 'newbox.lan' });
    expect(JSON.stringify(audits)).not.toContain(pin);
    expect(JSON.stringify(logs)).not.toContain(pin);
  });

  it('a wrong PIN is counted, audited with its address and a reason code, and costs the stranger nothing it could read', async () => {
    await boot(a, { pin: '7316' });
    await openWindow();
    await expect(knock('0000')).rejects.toThrow(/PIN/);
    await until(() => audits.some((e) => e['event'] === 'introduction-failed'), 'failed audit');
    expect(audits.find((e) => e['event'] === 'introduction-failed')).toMatchObject({ reason: 'bad-proof', address: expect.stringMatching(/127\.0\.0\.1/) });
    expect(service.status()).toMatchObject({ open: true, failures: 1 });
  });

  it('the 3rd wrong PIN closes the window (audited, loud in the log, no PIN anywhere) and a 4th attempt with the RIGHT PIN is refused', async () => {
    await boot(a, { pin: '7316' });
    const pin = pinOf(await openWindow());
    for (const wrong of ['0000', '1111', '2222']) await expect(knock(wrong)).rejects.toThrow(/PIN/);
    await until(() => audits.some((e) => e['event'] === 'introduction-closed'), 'closed audit');
    expect(audits.filter((e) => e['event'] === 'introduction-failed')).toHaveLength(3);
    expect(audits.filter((e) => e['event'] === 'introduction-closed')).toEqual([expect.objectContaining({ reason: 'failure-cap' })]);
    const log = logs.join('\n');
    expect(log).toMatch(/3 wrong proofs/);
    expect(log).toMatch(/machine admin invite/);
    expect(service.status()).toMatchObject({ open: false, closedBecause: 'failure-cap', failures: 3 });
    // the right PIN, now: the listener behaves as for any unregistered key
    await expect(knock(pin)).rejects.toThrow();
    expect(service.candidacies()).toEqual([]);
    expect(service.decide({ id: 'x', reject: true })).toMatchObject({ ok: false, reason: 'no-window' });
    for (const text of [JSON.stringify(audits), log, JSON.stringify(service.status())]) {
      expect(text).not.toMatch(wholeWord(pin));
      for (const wrong of ['0000', '1111', '2222']) expect(text).not.toMatch(wholeWord(wrong));
    }
  });

  it('2 wrong PINs then the right one: the window survives and takes the candidate', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    await expect(knock(wrongPin(pin))).rejects.toThrow();
    await expect(knock(wrongPin(pin))).rejects.toThrow();
    await until(() => audits.filter((e) => e['event'] === 'introduction-failed').length === 2, 'two failures');
    const { first } = await candidate(pin);
    expect(first).toMatchObject({ type: 'candidacy-result', status: 'pending' });
    expect(service.status()).toMatchObject({ open: true, failures: 2 });
  });

  it('a window past its 15 minutes refuses the RIGHT PIN (expiry), audited once as a timeout', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    t += 15 * 60_000;
    await expect(knock(pin)).rejects.toThrow();
    expect(service.status()).toMatchObject({ open: false, closedBecause: 'timeout' });
    expect(audits.filter((e) => e['event'] === 'introduction-closed' && e['reason'] === 'timeout')).toHaveLength(1);
    expect(service.candidacies()).toEqual([]);
  });

  it('one millisecond before its 15 minutes the window still takes the right PIN', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    t += 15 * 60_000 - 1;
    const { first } = await candidate(pin);
    expect(first).toMatchObject({ status: 'pending' });
  });

  it('single use: once a first machine proved the PIN, a second machine with the RIGHT PIN is refused; after the decision nobody enters', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    await candidate(pin);
    await expect(knock(pin, generateSigningKeyPair())).rejects.toThrow();
    expect(logs.join('\n')).toMatch(/slot/);
    const id = service.candidacies()[0]?.id as string;
    expect(service.decide({ id, reject: true })).toEqual({ ok: true });
    await expect(knock(pin, generateSigningKeyPair())).rejects.toThrow();
    await expect(knock(pin)).rejects.toThrow();
  });

  it('after a first window was used, the PIN of a NEW window is another secret: the old PIN never opens it', async () => {
    await boot(a, { pin: '7316' });
    await openWindow();
    service.close();
    service = undefined as unknown as IntroductionService;
    await boot(a, { pin: '4821' });
    await openWindow();
    await expect(knock('7316')).rejects.toThrow();
    expect(service.status()).toMatchObject({ open: true, failures: 1 });
  });

  it('the PIN is in no log, audit line or status answer of a whole successful introduction', async () => {
    await boot(a, { pin: '7316' });
    const pin = pinOf(await openWindow());
    await candidate(pin);
    const id = service.candidacies()[0]?.id as string;
    expect(service.decide({ id, approval: { v: 1 } })).toEqual({ ok: true });
    const everything = [JSON.stringify(audits), logs.join('\n'), JSON.stringify(service.status()), JSON.stringify(service.close()), JSON.stringify(service.candidacies())].join('\n');
    expect(everything).not.toMatch(wholeWord(pin));
  });

  it('a candidacy whose key is not the TLS key is refused with its cause and nothing is stored', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    const session = await knock(pin);
    closers.push(() => session.close());
    session.send(frame(generateSigningKeyPair()));
    expect(await session.next()).toMatchObject({ type: 'candidacy-result', status: 'refused', message: expect.stringMatching(/TLS/) });
    expect(service.candidacies()).toEqual([]);
    expect(audits.find((e) => e['event'] === 'introduction-failed')).toMatchObject({ reason: 'candidacy-refused' });
  });

  it('after the candidacy every other frame is the fixed unknown-message refusal', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    const { session } = await candidate(pin);
    session.send({ type: 'run', request: {} });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });

  it('a first frame that is not a candidacy is refused the same way and the guest gets nothing else', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    const session = await knock(pin);
    closers.push(() => session.close());
    session.send({ type: 'deliver-document', document: {} });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'unknown-message' });
    expect(service.candidacies()).toEqual([]);
  });

  it('a guest that sends no candidacy in time is dropped', async () => {
    await boot(a, { candidacyTimeoutMs: 150 });
    const pin = pinOf(await openWindow());
    const session = await knock(pin);
    await expect(session.next()).rejects.toThrow();
  });

  it('one slot: while the first candidate holds it, another key is refused', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    await candidate(pin);
    await expect(knock(pin, generateSigningKeyPair())).rejects.toThrow();
    expect(logs.join('\n')).toMatch(/slot/);
  });

  it('the same key may reconnect and resumes: the same candidacy id, pending again', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    const first = await candidate(pin);
    const id = service.candidacies()[0]?.id;
    first.session.close();
    await until(() => service.status().ok && 'candidate' in service.status() && (service.status() as { candidate?: { connected: boolean } }).candidate?.connected === false, 'disconnected');
    const second = await knock(pin);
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
    const pin = pinOf(await openWindow());
    const { session } = await candidate(pin);
    const id = service.candidacies()[0]?.id as string;
    expect(service.decide({ id, approval })).toEqual({ ok: true });
    expect(await session.next()).toEqual({ type: 'candidacy-result', status: 'approved', approval });
    expect(service.status()).toMatchObject({ open: false, closedBecause: 'decided' });
    expect(audits.at(-1)).toMatchObject({ event: 'introduction-closed', reason: 'decided' });
    // closed: the next knock is refused as an unregistered key
    await expect(knock(pin)).rejects.toThrow();
  });

  it('reject: the candidate hears rejected and the window closes', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    const { session } = await candidate(pin);
    const id = service.candidacies()[0]?.id as string;
    expect(service.decide({ id, reject: true })).toEqual({ ok: true });
    expect(await session.next()).toEqual({ type: 'candidacy-result', status: 'rejected' });
    expect(service.status()).toMatchObject({ open: false, closedBecause: 'decided' });
  });

  it('a candidate that is gone: the decision is refused and says why, the window stays open (it may reconnect)', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    const { session } = await candidate(pin);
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
    const pin = pinOf(await openWindow());
    await candidate(pin);
    expect(service.decide({ id: 'nope', approval })).toMatchObject({ ok: false, reason: 'unknown' });
    const id = service.candidacies()[0]?.id as string;
    expect(service.decide({ id, approval: { blob: 'x'.repeat(17 * 1024) } })).toMatchObject({ ok: false, reason: 'too-large' });
    expect(service.decide({ id })).toMatchObject({ ok: false, reason: 'bad-request' });
    expect(service.status()).toMatchObject({ open: true });
  });

  it('the status carries the candidate (name, address, connected) and never a PIN', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    await candidate(pin);
    const status = JSON.stringify(service.status());
    expect(status).toMatch(/newbox/);
    expect(status).not.toContain(pin);
  });
});

describe('documents for the approved machine over the same session (relay-free.md section 10)', () => {
  const document = (id: string) => ({ body: { id, kind: 'aliases', to: 'x' }, signature: 's' });
  async function approved(): Promise<{ session: PeerSession; id: string }> {
    await boot();
    const { session } = await candidate(pinOf(await openWindow()));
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
    const { session } = await candidate(pinOf(await openWindow()));
    const id = service.candidacies()[0]?.id ?? '';
    service.decide({ id, approval: { v: 1 } });
    await session.next();
    const answer = await service.deliver(id, document('d1'));
    expect(answer).toMatchObject({ ok: false, reason: 'no-answer' });
    if (!answer.ok) expect(answer.message).toMatch(/did not acknowledge/);
  });

  it('an unknown candidate, a pending one and a disconnected one are refused with the cause', async () => {
    await boot();
    const { session } = await candidate(pinOf(await openWindow()));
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

describe('how long a guest connection may idle before its first proof (decision #396)', () => {
  const limitOf = (): number | undefined => {
    const admission = service.onUnknownPeer({ peerPublicKey: stranger.publicKey, remoteAddress: '127.0.0.1' });
    return admission !== undefined && 'pairSecret' in admission ? admission.proofTimeoutMs : undefined;
  };
  it('is 5 minutes in a 15 minute window', async () => {
    await boot(a);
    await openWindow(15);
    expect(limitOf()).toBe(5 * 60_000);
  });
  it('is the REMAINING time of the window when that is shorter (never longer than the window)', async () => {
    await boot(a);
    await openWindow(15);
    t += 13 * 60_000;
    expect(limitOf()).toBe(2 * 60_000);
    await boot(a);
    await openWindow(1);
    expect(limitOf()).toBe(60_000);
  });
});

describe('what the approver compares: the key fingerprint proven by TLS (review M1)', () => {
  it('the candidacy and the status carry the full fingerprint of the key of the TLS session, not a value the candidate typed', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    await candidate(pin);
    const expected = formatFullKeyFingerprint(keyId(stranger.publicKey));
    expect(service.candidacies()[0]).toMatchObject({ fingerprint: expected });
    expect(service.status()).toMatchObject({ candidate: { fingerprint: expected } });
  });
});

describe('guests that wait for their PIN (review L2, L3)', () => {
  const idle = (): number | undefined => (service.status() as { idleGuests?: number }).idleGuests;
  const connect = async () => {
    const channel = await openGuestChannel({ identity: stranger, host: '127.0.0.1', port: listener.port });
    closers.push(() => channel.close());
    return channel;
  };

  it('L3: the status counts the connections that wait for a PIN, and the count goes back down once the PIN was proven', async () => {
    await boot();
    const pin = pinOf(await openWindow());
    expect(idle()).toBe(0);
    const channel = await connect();
    await until(() => idle() === 1, 'one idle guest');
    const session = await channel.prove(introductionPairSecret(pin, CHEAP_KDF));
    closers.push(() => session.close());
    await until(() => idle() === 0, 'no idle guest after the proof');
  });

  it('L2: closing the window destroys the guests that never sent a PIN, at once', async () => {
    await boot();
    await openWindow();
    const channel = await connect();
    await until(() => idle() === 1, 'one idle guest');
    service.close();
    await until(() => channel.closed, 'the idle connection was destroyed');
    expect(idle()).toBe(0);
  });

  it('L2: a window that ran out destroys them too, and the daemon stopping as well', async () => {
    await boot();
    await openWindow(1);
    const channel = await connect();
    await until(() => idle() === 1, 'one idle guest');
    t += 61_000;
    service.status();
    await until(() => channel.closed, 'destroyed at the end of the window');
  });

  it('L2: the RIGHT PIN typed after the window ran out is never answered (no server proof written, no session)', async () => {
    await boot();
    const pin = pinOf(await openWindow(1));
    const channel = await connect();
    await until(() => idle() === 1, 'one idle guest');
    // The clock passes the end of the window; nobody asked the service since (no timer fired, no status call).
    t += 61_000;
    const error = await channel.prove(introductionPairSecret(pin, CHEAP_KDF)).then(() => new Error('answered'), (e: Error) => e);
    expect(error.message).not.toBe('answered');
    expect(service.candidacies()).toEqual([]);
  });

  it('the answer of open() carries the note of the discovery (public network: use --via) when there is one, nothing when there is none', async () => {
    await boot(a, { discoveryNote: async () => 'public network "Wi-Fi": use join --via <address>' });
    expect(await openWindow()).toMatchObject({ ok: true, discoveryNote: 'public network "Wi-Fi": use join --via <address>' });
    service.close();
    await boot(a, { discoveryNote: async () => undefined });
    expect(await openWindow()).not.toHaveProperty('discoveryNote');
  });
});
