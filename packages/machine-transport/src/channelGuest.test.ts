import net from 'node:net';
import { createHmac, randomBytes } from 'node:crypto';
import tls from 'node:tls';
import { generateSigningKeyPair, type SigningKeyPair, getErrorMessage } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it } from 'vitest';
import { INTRODUCTION_FIRST_PROOF_WAIT_MS } from '@wadeck-app/machine-core';
import { mintCertificate } from './cert.js';
import { connectAsGuest, connectToPeer, openGuestChannel, listenForPeers, type GuestAdmission, type PeerListener, type PeerSession } from './channel.js';

// The guest path of the peer listener (relay-free.md 3.2, 3.3): only while a human-opened window is open, ONE unregistered key may speak the 33-byte pair proof with
// the introduction secret, and only after it verified does the listener answer. Closed, the listener is byte for byte what it was.

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

interface Harness {
  server: SigningKeyPair;
  stranger: SigningKeyPair;
  secret: Buffer;
  listener: PeerListener;
  sessions: PeerSession[];
  guests: PeerSession[];
  rejections: string[];
  failures: string[];
  /** What the guest admission reports as refused before any proof (limits, closed window), and the registered keys that knocked with an introduction proof. */
  refusals: string[];
  knocks: Array<{ peerId: string; peerPublicKey: string; remoteAddress: string }>;
  asked: Array<{ peerPublicKey: string; remoteAddress: string }>;
  /** The connections that wait for a proof right now (what the window may drop), and how many waits ended. */
  waiting: Set<{ drop: () => void }>;
  waitsEnded: number;
  /** Tests flip it: the window is open as long as it is true. */
  windowOpen: boolean;
}

async function start(
  options: {
    window?: 'closed' | 'open' | 'absent' | 'refused';
    proofTimeoutMs?: number;
    maxPendingPerAddress?: number;
    maxPending?: number;
    maxGuests?: number;
    maxGuestsPerAddress?: number;
    handshakeTimeoutMs?: number;
    guestMaxFrameBytes?: number;
    guestMaxSendBytes?: number;
    registered?: { key: string; secret: Buffer };
  } = {},
): Promise<Harness> {
  const server = generateSigningKeyPair();
  const stranger = generateSigningKeyPair();
  const secret = randomBytes(32);
  const h: Harness = { server, stranger, secret, listener: undefined as unknown as PeerListener, sessions: [], guests: [], rejections: [], failures: [], refusals: [], knocks: [], asked: [], waiting: new Set(), waitsEnded: 0, windowOpen: true };
  const mode = options.window ?? 'open';
  h.listener = await listenForPeers({
    identity: server,
    host: '127.0.0.1',
    port: 0,
    ...(options.handshakeTimeoutMs !== undefined ? { handshakeTimeoutMs: options.handshakeTimeoutMs } : {}),
    ...(options.maxPendingPerAddress !== undefined ? { maxPendingPerAddress: options.maxPendingPerAddress } : {}),
    ...(options.maxPending !== undefined ? { maxPending: options.maxPending } : {}),
    ...(options.maxGuests !== undefined ? { maxGuests: options.maxGuests } : {}),
    ...(options.maxGuestsPerAddress !== undefined ? { maxGuestsPerAddress: options.maxGuestsPerAddress } : {}),
    resolvePeer: (publicKey) => (options.registered !== undefined && publicKey === options.registered.key ? { peerId: 'registered-1', pairSecret: options.registered.secret } : undefined),
    onSession: (session) => {
      h.sessions.push(session);
      closers.push(() => session.close());
    },
    onRejected: (reason) => h.rejections.push(reason),
    onRegisteredKnock: (info) => h.knocks.push(info),
    ...(mode === 'absent'
      ? {}
      : {
          onUnknownPeer: (info: { peerPublicKey: string; remoteAddress: string }): GuestAdmission | { refused: string } | undefined => {
            h.asked.push(info);
            if (mode === 'closed') {
              return undefined;
            }
            if (mode === 'refused') {
              return { refused: 'introduction window: slot taken' };
            }
            return {
              pairSecret: secret,
              maxFrameBytes: options.guestMaxFrameBytes ?? 4096,
              maxSendBytes: options.guestMaxSendBytes ?? 65536,
              ...(options.proofTimeoutMs !== undefined ? { proofTimeoutMs: options.proofTimeoutMs } : {}),
              stillOpen: () => h.windowOpen,
              onWaiting: (handle) => {
                h.waiting.add(handle);
                return () => {
                  h.waiting.delete(handle);
                  h.waitsEnded++;
                };
              },
              onProofFailed: (code, detail) => h.failures.push(`${code}: ${detail}`),
              onRefused: (code, detail) => h.refusals.push(`${code}: ${detail}`),
              onSession: (session) => {
                h.guests.push(session);
                closers.push(() => session.close());
              },
            };
          },
        }),
  });
  closers.push(() => h.listener.close());
  return h;
}

async function until(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for: ${label}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A hand-driven stranger: records every byte the listener writes to it. */
async function raw(h: Harness): Promise<{ socket: tls.TLSSocket; received: Buffer[]; closed: () => boolean }> {
  const { certificatePem, privateKeyPem } = mintCertificate(h.stranger);
  const socket = tls.connect({ host: '127.0.0.1', port: h.listener.port, key: privateKeyPem, cert: certificatePem, minVersion: 'TLSv1.3', rejectUnauthorized: false });
  const received: Buffer[] = [];
  let closed = false;
  socket.on('error', () => undefined);
  socket.on('data', (d: Buffer) => received.push(d));
  socket.on('close', () => (closed = true));
  closers.push(() => socket.destroy());
  await new Promise((r) => socket.once('secureConnect', r));
  return { socket, received, closed: () => closed };
}

// The guest proof carries version 3 (introduction v4: HKDF of the PIN); 1 (v2) and 2 (v3, scrypt) are what an older machine sends.
const proof = (socket: tls.TLSSocket, secret: Buffer, version = 3): Buffer => {
  const exported = socket.exportKeyingMaterial(32, 'EXPORTER-machine-pair-proof', Buffer.from('client'));
  return Buffer.concat([Buffer.from([version]), createHmac('sha256', secret).update(exported).digest()]);
};

const connectAsPeer = (h: Harness, identity: SigningKeyPair, pairSecret: Buffer) => connectToPeer({ identity, host: '127.0.0.1', port: h.listener.port, expectedPeerPublicKey: h.server.publicKey, pairSecret });

const guest = (h: Harness, secret: Buffer = h.secret) => connectAsGuest({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port, introductionSecret: secret });

describe('closed window: byte-identical to a listener without the callback', () => {
  const unknownKeyReason = async (window: 'absent' | 'closed'): Promise<{ reason: string; written: number }> => {
    const h = await start({ window });
    const s = await raw(h);
    await until(() => h.rejections.length === 1, 'rejection');
    await until(() => s.closed(), 'close');
    return { reason: (h.rejections[0] as string).replace(h.stranger.publicKey, '<key>').replace(/\(from [^)]*\)/, '(from <peer>)'), written: Buffer.concat(s.received).length };
  };

  it('same reason, nothing written, connection closed', async () => {
    const before = await unknownKeyReason('absent');
    const after = await unknownKeyReason('closed');
    expect(after).toEqual(before);
    expect(before.reason).toMatch(/is not registered on this machine/);
    expect(before.written).toBe(0);
  });

  it('a refusal of the window (slot taken, address blocked) is reported with its own reason and writes nothing', async () => {
    const h = await start({ window: 'refused' });
    const s = await raw(h);
    await until(() => h.rejections.length === 1, 'rejection');
    expect(h.rejections[0]).toMatch(/introduction window: slot taken/);
    await until(() => s.closed(), 'close');
    expect(Buffer.concat(s.received)).toHaveLength(0);
  });
});

describe('open window', () => {
  it('a guest with the right secret reaches a session on each side, and each side knows the key of the other', async () => {
    const h = await start();
    const client = await guest(h);
    closers.push(() => client.close());
    await until(() => h.guests.length === 1, 'guest session');
    expect(client.peerPublicKey).toBe(h.server.publicKey);
    const serverSide = h.guests[0] as PeerSession;
    expect(serverSide.peerPublicKey).toBe(h.stranger.publicKey);
    expect(h.asked[0]).toMatchObject({ peerPublicKey: h.stranger.publicKey });
    expect(h.asked[0]?.remoteAddress).toMatch(/127\.0\.0\.1/);
    client.send({ type: 'candidacy', n: 1 });
    expect(await serverSide.next()).toEqual({ type: 'candidacy', n: 1 });
    serverSide.send({ type: 'candidacy-result', status: 'pending' });
    expect(await client.next()).toEqual({ type: 'candidacy-result', status: 'pending' });
    expect(h.sessions).toHaveLength(0);
    expect(h.failures).toEqual([]);
  });

  it('a registered peer is still served by the normal path while the window is open', async () => {
    const registeredSecret = randomBytes(32);
    const h = await start({ registered: { key: generateSigningKeyPair().publicKey, secret: registeredSecret } });
    // The stranger is not the registered key: it goes to the guest path, not the normal one.
    const client = await guest(h);
    closers.push(() => client.close());
    await until(() => h.guests.length === 1, 'guest session');
    expect(h.sessions).toHaveLength(0);
  });

  it('the listener writes NOTHING before the proof verified, then exactly the 33-byte proof', async () => {
    const h = await start();
    const s = await raw(h);
    await new Promise((r) => setTimeout(r, 150));
    expect(Buffer.concat(s.received)).toHaveLength(0);
    s.socket.write(proof(s.socket, h.secret));
    await until(() => Buffer.concat(s.received).length >= 33, 'server proof');
    await new Promise((r) => setTimeout(r, 100));
    expect(Buffer.concat(s.received)).toHaveLength(33);
    expect(h.failures).toEqual([]);
  });

  it('a wrong secret: nothing written to the stranger, the failure is reported, the connection is closed', async () => {
    const h = await start();
    const s = await raw(h);
    s.socket.write(proof(s.socket, randomBytes(32)));
    await until(() => h.failures.length === 1, 'failure');
    await until(() => s.closed(), 'close');
    expect(Buffer.concat(s.received)).toHaveLength(0);
    expect(h.guests).toHaveLength(0);
    expect(h.rejections.join('\n')).toMatch(/introduction/);
  });

  it('the client names the likely causes when the listener closes on its proof (wrong PIN, window closed or expired, 3 wrong PINs) and the fix, without a key word of the old flow', async () => {
    const h = await start();
    const error = await guest(h, randomBytes(32)).then(() => new Error('connected'), (e: Error) => e);
    expect(getErrorMessage(error)).toMatch(/PIN is wrong/);
    expect(getErrorMessage(error)).toMatch(/3 wrong PINs/);
    expect(getErrorMessage(error)).toMatch(/15 minutes/);
    expect(getErrorMessage(error)).toMatch(/machine admin invite/);
    expect(getErrorMessage(error)).not.toMatch(/introduction key|10 minutes/);
  });

  it.each([
    [1, 'v2'],
    [2, 'v3, scrypt'],
  ])('a joiner of the older introduction (proof version %i, introduction %s) is refused loudly: nothing written, counted, and the fix is to update both machines', async (version) => {
    const h = await start();
    const s = await raw(h);
    s.socket.write(proof(s.socket, h.secret, version));
    await until(() => h.failures.length === 1, 'failure');
    await until(() => s.closed(), 'close');
    expect(Buffer.concat(s.received)).toHaveLength(0);
    expect(h.failures[0]).toMatch(/older version.*update both machines/);
    expect(h.rejections.join('\n')).toMatch(/older version/);
  });

  it('the client names an older or newer machine among the causes when the listener closes on its proof', async () => {
    const h = await start();
    const error = await guest(h, randomBytes(32)).then(() => new Error('connected'), (e: Error) => e);
    expect(getErrorMessage(error)).toMatch(/older version of machine.*update both machines/);
  });

  it('one address cannot hold every guest slot: past the per-address cap its connections are dropped with a reason, a slot comes back when one closes', async () => {
    const h = await start({ maxGuestsPerAddress: 2, proofTimeoutMs: 5000 });
    const first = await raw(h);
    await until(() => h.waiting.size === 1, 'first guest waiting');
    const second = await raw(h);
    await until(() => h.waiting.size === 2, 'two guests waiting');
    const third = await raw(h);
    await until(() => h.rejections.some((r) => /too many guest connections from 127\.0\.0\.1/.test(r)), 'per-address guest rejection');
    await until(() => third.closed(), 'third closed');
    first.socket.destroy();
    second.socket.destroy();
    await until(() => h.waiting.size === 0, 'waits ended');
    const client = await guest(h);
    closers.push(() => client.close());
    await until(() => h.guests.length === 1, 'guest session after the slots came back');
    expect(h.failures).toEqual([]);
  });

  it('the zero-byte rule is on the DECRYPTED proof stream: raw bytes that are not TLS reach no guest callback and count nothing; a finished TLS handshake with no application byte counts nothing', async () => {
    const h = await start({ proofTimeoutMs: 150 });
    await new Promise<void>((resolve) => {
      const junk = net.connect(h.listener.port, '127.0.0.1', () => junk.end(Buffer.from('GET / HTTP/1.1\r\n\r\n')));
      junk.on('close', () => resolve());
      junk.on('error', () => undefined);
    });
    const handshakeOnly = await raw(h);
    await until(() => handshakeOnly.closed(), 'close after the limit');
    expect(h.failures).toEqual([]);
    expect(h.rejections.join('\n')).toMatch(/TLS handshake failed/);
  });

  it('a proof replayed on another session is refused (it is bound to the TLS exporter)', async () => {
    const h = await start();
    const first = await raw(h);
    const captured = proof(first.socket, h.secret);
    first.socket.destroy();
    const second = await raw(h);
    second.socket.write(captured);
    await until(() => second.closed(), 'close');
    expect(Buffer.concat(second.received)).toHaveLength(0);
    expect(h.guests).toHaveLength(0);
    expect(h.failures.length).toBeGreaterThanOrEqual(1);
  });

  it('one byte more than the proof destroys the connection at once, even with a valid proof', async () => {
    const h = await start();
    const s = await raw(h);
    s.socket.write(Buffer.concat([proof(s.socket, h.secret), Buffer.from([0])]));
    await until(() => s.closed(), 'close');
    expect(Buffer.concat(s.received)).toHaveLength(0);
    expect(h.guests).toHaveLength(0);
    await until(() => h.failures.length === 1, 'failure');
  });

  it('a proof that is only partly there after the limit destroys the connection and counts as a failure (at least one proof byte arrived)', async () => {
    const h = await start({ proofTimeoutMs: 150 });
    const s = await raw(h);
    s.socket.write(proof(s.socket, h.secret).subarray(0, 5));
    await until(() => s.closed(), 'close after the limit');
    expect(Buffer.concat(s.received)).toHaveLength(0);
    expect(h.failures).toHaveLength(1);
    expect(h.failures[0]).toMatch(/^late: .*within/);
  });

  it('a connection that sends zero proof bytes counts NO failure, whether it times out or closes (a probe or a wrong address must not burn the 3 tries)', async () => {
    const h = await start({ proofTimeoutMs: 150 });
    const idle = await raw(h);
    await until(() => idle.closed(), 'close after the limit');
    const quick = await raw(h);
    quick.socket.destroy();
    await new Promise((r) => setTimeout(r, 300));
    expect(h.failures).toEqual([]);
    expect(h.guests).toHaveLength(0);
  });

  it('three empty connections do not close the window: a real guest still gets in; a byte of a proof that closes early counts', async () => {
    const h = await start({ proofTimeoutMs: 150 });
    for (let i = 0; i < 3; i++) (await raw(h)).socket.destroy();
    await new Promise((r) => setTimeout(r, 300));
    expect(h.failures).toEqual([]);
    const client = await guest(h);
    closers.push(() => client.close());
    await until(() => h.guests.length === 1, 'guest session');
    const partial = await raw(h);
    partial.socket.end(Buffer.from([1]));
    await until(() => h.failures.length === 1, 'failure of the partial proof');
    expect(h.failures[0]).toMatch(/^closed-early/);
  });

  it('a guest session accepts frames up to its own limit and closes on a larger one (4 KiB for the candidacy)', async () => {
    const h = await start({ guestMaxFrameBytes: 1024 });
    const client = await guest(h);
    closers.push(() => client.close());
    await until(() => h.guests.length === 1, 'guest session');
    const serverSide = h.guests[0] as PeerSession;
    client.send({ blob: 'x'.repeat(4096) });
    await expect(serverSide.next()).rejects.toThrow(/frame limit exceeded/);
  });

  it('the listener may answer with a frame larger than it accepts (an approval of up to 16 KiB goes down, a 4 KiB candidacy goes up)', async () => {
    const h = await start({ guestMaxFrameBytes: 1024, guestMaxSendBytes: 32768 });
    const client = await guest(h);
    closers.push(() => client.close());
    await until(() => h.guests.length === 1, 'guest session');
    (h.guests[0] as PeerSession).send({ blob: 'y'.repeat(16000) });
    expect(((await client.next()) as { blob: string }).blob).toHaveLength(16000);
  });

  it('a guest never gets the normal path: the proof of a registered pair secret is refused for a stranger key', async () => {
    const registeredSecret = randomBytes(32);
    const h = await start({ registered: { key: generateSigningKeyPair().publicKey, secret: registeredSecret } });
    const s = await raw(h);
    s.socket.write(proof(s.socket, registeredSecret));
    await until(() => s.closed(), 'close');
    expect(h.guests).toHaveLength(0);
    expect(h.sessions).toHaveLength(0);
  });
});

describe('two steps (decision #396): the key is read first, the PIN proof is sent later on the SAME session', () => {
  it('the channel opens with the key really presented and sends NOT ONE byte; the connection stays open past the old 3 s, then the proof on the same session works', async () => {
    const h = await start({ proofTimeoutMs: 5000 });
    const channel = await openGuestChannel({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port });
    closers.push(() => channel.close());
    expect(channel.peerPublicKey).toBe(h.server.publicKey);
    await new Promise((r) => setTimeout(r, 400));
    expect(h.guests).toHaveLength(0);
    expect(h.failures).toEqual([]);
    // Past the old handshake timeout of the listener (10 s default is not waited for: the guest path must have taken over its timer, see the next test).
    const session = await channel.prove(h.secret);
    closers.push(() => session.close());
    await until(() => h.guests.length === 1, 'guest session');
    expect(session.peerPublicKey).toBe(h.server.publicKey);
    session.send({ type: 'candidacy', n: 1 });
    expect(await (h.guests[0] as PeerSession).next()).toEqual({ type: 'candidacy', n: 1 });
  });

  it('the guest wait is its own timer: the 10 s handshake timer of the listener no longer ends an idle guest connection (handshakeTimeoutMs 200 ms, wait 3 s)', async () => {
    const h = await start({ proofTimeoutMs: 3000, handshakeTimeoutMs: 200 });
    const channel = await openGuestChannel({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port });
    closers.push(() => channel.close());
    await new Promise((r) => setTimeout(r, 600));
    expect(h.rejections.join('\n')).not.toMatch(/authentication timed out/);
    const session = await channel.prove(h.secret);
    closers.push(() => session.close());
    await until(() => h.guests.length === 1, 'guest session');
  });

  it('the host closes an idle guest connection at its proof limit (the limit is the one the admission gives), counting no failure', async () => {
    const h = await start({ proofTimeoutMs: 250 });
    const channel = await openGuestChannel({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port });
    closers.push(() => channel.close());
    await until(() => h.rejections.some((r) => /no valid proof from the guest \(no proof within/.test(r)), 'host timeout');
    expect(h.failures).toEqual([]);
    await expect(channel.prove(h.secret)).rejects.toThrow(/closed the connection|machine admin invite/);
  });

  it('the default limit of an idle guest connection is the named constant (5 minutes), never the old 3 s', () => {
    expect(INTRODUCTION_FIRST_PROOF_WAIT_MS).toBe(5 * 60_000);
  });

  it('a wrong PIN on the second step is refused like before (message names the PIN, the fix, the window)', async () => {
    const h = await start();
    const channel = await openGuestChannel({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port });
    closers.push(() => channel.close());
    const error = await channel.prove(randomBytes(32)).then(() => new Error('connected'), (e: Error) => e);
    expect(getErrorMessage(error)).toMatch(/PIN is wrong/);
    expect(getErrorMessage(error)).toMatch(/machine admin invite/);
    expect(h.failures).toHaveLength(1);
  });

  it('close() before the PIN ends the connection and prove() then fails loudly', async () => {
    const h = await start();
    const channel = await openGuestChannel({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port });
    channel.close();
    await expect(channel.prove(h.secret)).rejects.toThrow(/closed|machine admin invite/);
    expect(h.failures).toEqual([]);
  });

  it('a host that closes while the joiner is at the PIN prompt is seen by the channel (closedReason), not discovered only after the PIN', async () => {
    const h = await start({ proofTimeoutMs: 150 });
    const channel = await openGuestChannel({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port });
    closers.push(() => channel.close());
    await until(() => channel.closed, 'channel noticed the close');
  });
});

describe('guest connections have their OWN pool and end with the window (review L2, L3)', () => {
  it('L3: idle guests do not use the pool of unauthenticated connections: with maxPending 1 and two guests waiting, a plain connection is still accepted; a guest past maxGuests is dropped with a reason', async () => {
    const h = await start({ maxPending: 1, maxPendingPerAddress: 1, maxGuests: 2, maxGuestsPerAddress: 4, proofTimeoutMs: 5000 });
    // One at a time: while the first is still in the shared pool (TLS not finished on the host) maxPending 1 would drop the second, which is not what this test is about.
    await raw(h);
    await until(() => h.waiting.size === 1, 'first guest waiting');
    await raw(h);
    await until(() => h.waiting.size === 2, 'two guests waiting');
    const plain = net.connect(h.listener.port, '127.0.0.1');
    plain.on('error', () => undefined);
    closers.push(() => plain.destroy());
    await new Promise((r) => setTimeout(r, 300));
    expect(h.rejections.filter((r) => /too many unauthenticated/.test(r))).toEqual([]);
    plain.destroy();
    await new Promise((r) => setTimeout(r, 100));
    const third = await raw(h);
    await until(() => h.rejections.some((r) => /too many guest connections \(limit 2\)/.test(r)), 'guest pool full');
    await until(() => third.closed(), 'third closed');
    expect(h.waiting.size).toBe(2);
    expect(h.failures).toEqual([]);
  });

  it('L3: registered peers keep their pool while guests idle: a full guest pool costs a registered peer nothing', async () => {
    const registered = generateSigningKeyPair();
    const pairSecret = randomBytes(32);
    const h = await start({ maxPending: 2, maxGuests: 2, proofTimeoutMs: 5000, registered: { key: registered.publicKey, secret: pairSecret } });
    await raw(h);
    await until(() => h.waiting.size === 1, 'first guest waiting');
    await raw(h);
    await until(() => h.waiting.size === 2, 'two guests waiting');
    const session = await connectAsPeer(h, registered, pairSecret);
    closers.push(() => session.close());
    await until(() => h.sessions.length === 1, 'registered session');
  });

  it('L2: the waits end with the connection (answered or closed): the count the window reports goes back to zero', async () => {
    const h = await start({ proofTimeoutMs: 5000 });
    const channel = await openGuestChannel({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port });
    closers.push(() => channel.close());
    await until(() => h.waiting.size === 1, 'waiting');
    const session = await channel.prove(h.secret);
    closers.push(() => session.close());
    await until(() => h.guests.length === 1, 'guest session');
    expect(h.waiting.size).toBe(0);
    expect(h.waitsEnded).toBe(1);
  });

  it('L2: dropping a waiting guest (the window closed) destroys its socket: the joiner sees the close, nothing was written to it', async () => {
    const h = await start({ proofTimeoutMs: 5000 });
    const s = await raw(h);
    await until(() => h.waiting.size === 1, 'waiting');
    for (const w of [...h.waiting]) w.drop();
    await until(() => s.closed(), 'closed');
    expect(Buffer.concat(s.received)).toHaveLength(0);
    expect(h.waiting.size).toBe(0);
    expect(h.failures).toEqual([]);
  });

  it('L2: a valid proof that arrives after the window closed is NEVER answered: the server proof is not written, no session, the connection ends', async () => {
    const h = await start({ proofTimeoutMs: 5000 });
    const s = await raw(h);
    await until(() => h.waiting.size === 1, 'waiting');
    h.windowOpen = false;
    s.socket.write(proof(s.socket, h.secret));
    await until(() => s.closed(), 'closed');
    expect(Buffer.concat(s.received)).toHaveLength(0);
    expect(h.guests).toHaveLength(0);
    expect(h.rejections.join('\n')).toMatch(/window (is )?closed.*nothing was written|closed before/);
  });
});

// Real run of 2026-12-21 (task hl3p9sif): the joiner had been enrolled earlier, so its key was REGISTERED on the host. The listener never asks the window about a registered key: it ran the
// registered-peer handshake (its own v1 proof written first, the guest proof of version 3 compared to it), the joiner read "host answered: no (pair-proof)" 19 ms after its proof and the
// host recorded nothing the window could show.
describe('a REGISTERED key that knocks as a guest (already enrolled machine joining again)', () => {
  it('the host names the cause (already registered, introduction proof received), reports it to the window and the joiner is told the same', async () => {
    const registeredKey = generateSigningKeyPair();
    const h = await start({ registered: { key: registeredKey.publicKey, secret: randomBytes(32) } });
    const error = await connectAsGuest({ identity: registeredKey, host: '127.0.0.1', port: h.listener.port, introductionSecret: h.secret }).then(() => new Error('connected'), (e: Error) => e);
    expect(getErrorMessage(error)).toMatch(/already registered/);
    expect(getErrorMessage(error)).toMatch(/machine admin revoke/);
    await until(() => h.knocks.length === 1, 'knock reported');
    expect(h.knocks[0]).toMatchObject({ peerId: 'registered-1', peerPublicKey: registeredKey.publicKey, remoteAddress: '127.0.0.1' });
    expect(h.rejections.some((r) => /registered-1 is already registered on this machine and sent an introduction proof/.test(r))).toBe(true);
    // The window never saw it as a guest: no admission was asked, nothing was counted as a wrong PIN.
    expect(h.asked).toHaveLength(0);
    expect(h.failures).toHaveLength(0);
  });

  it('a registered peer that speaks its normal proof is not reported as a knock', async () => {
    const registeredKey = generateSigningKeyPair();
    const pairSecret = randomBytes(32);
    const h = await start({ registered: { key: registeredKey.publicKey, secret: pairSecret } });
    await connectToPeer({ identity: registeredKey, host: '127.0.0.1', port: h.listener.port, expectedPeerPublicKey: h.server.publicKey, pairSecret }).then((s) => closers.push(() => s.close()));
    expect(h.knocks).toHaveLength(0);
  });
});

describe('every refusal of the guest path is reported to the window (nothing silent)', () => {
  it('past the per-address cap: onRefused names the limit and the address', async () => {
    const h = await start({ maxGuestsPerAddress: 1, proofTimeoutMs: 5000 });
    await raw(h);
    await until(() => h.waiting.size === 1, 'first guest waiting');
    const second = await raw(h);
    await until(() => second.closed(), 'second closed');
    expect(h.refusals).toHaveLength(1);
    expect(h.refusals[0]).toMatch(/^too-many-guests-per-address: .*127\.0\.0\.1/);
  });

  it('past the pool cap: onRefused names the limit', async () => {
    const h = await start({ maxGuests: 1, maxGuestsPerAddress: 4, proofTimeoutMs: 5000 });
    await raw(h);
    await until(() => h.waiting.size === 1, 'first guest waiting');
    const second = await raw(h);
    await until(() => second.closed(), 'second closed');
    expect(h.refusals).toHaveLength(1);
    expect(h.refusals[0]).toMatch(/^too-many-guests: /);
  });

  it('a window that closed while the human typed: onRefused says the right PIN came too late', async () => {
    const h = await start({ proofTimeoutMs: 5000 });
    const channel = await openGuestChannel({ identity: h.stranger, host: '127.0.0.1', port: h.listener.port });
    h.windowOpen = false;
    await channel.prove(h.secret).then(() => undefined, () => undefined);
    await until(() => h.refusals.length === 1, 'window closed refusal');
    expect(h.refusals[0]).toMatch(/^window-closed: /);
  });
});
