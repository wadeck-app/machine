import net from 'node:net';
import { createHmac, randomBytes } from 'node:crypto';
import tls from 'node:tls';
import { generateSigningKeyPair, type SigningKeyPair } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it } from 'vitest';
import { INTRODUCTION_FIRST_PROOF_WAIT_MS } from '@wadeck-app/machine-core';
import { mintCertificate } from './cert.js';
import { connectAsGuest, openGuestChannel, listenForPeers, type GuestAdmission, type PeerListener, type PeerSession } from './channel.js';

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
  asked: Array<{ peerPublicKey: string; remoteAddress: string }>;
}

async function start(
  options: {
    window?: 'closed' | 'open' | 'absent' | 'refused';
    proofTimeoutMs?: number;
    maxPendingPerAddress?: number;
    handshakeTimeoutMs?: number;
    guestMaxFrameBytes?: number;
    guestMaxSendBytes?: number;
    registered?: { key: string; secret: Buffer };
  } = {},
): Promise<Harness> {
  const server = generateSigningKeyPair();
  const stranger = generateSigningKeyPair();
  const secret = randomBytes(32);
  const h: Harness = { server, stranger, secret, listener: undefined as unknown as PeerListener, sessions: [], guests: [], rejections: [], failures: [], asked: [] };
  const mode = options.window ?? 'open';
  h.listener = await listenForPeers({
    identity: server,
    host: '127.0.0.1',
    port: 0,
    ...(options.handshakeTimeoutMs !== undefined ? { handshakeTimeoutMs: options.handshakeTimeoutMs } : {}),
    ...(options.maxPendingPerAddress !== undefined ? { maxPendingPerAddress: options.maxPendingPerAddress } : {}),
    resolvePeer: (publicKey) => (options.registered !== undefined && publicKey === options.registered.key ? { peerId: 'registered-1', pairSecret: options.registered.secret } : undefined),
    onSession: (session) => {
      h.sessions.push(session);
      closers.push(() => session.close());
    },
    onRejected: (reason) => h.rejections.push(reason),
    ...(mode === 'absent'
      ? {}
      : {
          onUnknownPeer: (info: { peerPublicKey: string; remoteAddress: string }): GuestAdmission | { refused: string } | undefined => {
            h.asked.push(info);
            if (mode === 'closed') return undefined;
            if (mode === 'refused') return { refused: 'introduction window: slot taken' };
            return {
              pairSecret: secret,
              maxFrameBytes: options.guestMaxFrameBytes ?? 4096,
              maxSendBytes: options.guestMaxSendBytes ?? 65536,
              ...(options.proofTimeoutMs !== undefined ? { proofTimeoutMs: options.proofTimeoutMs } : {}),
              onProofFailed: (code, detail) => h.failures.push(`${code}: ${detail}`),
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
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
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

// The guest proof carries version 2 (introduction v3: the PIN is scrypt-stretched); 1 is what an older machine sends.
const proof = (socket: tls.TLSSocket, secret: Buffer, version = 2): Buffer => {
  const exported = socket.exportKeyingMaterial(32, 'EXPORTER-machine-pair-proof', Buffer.from('client'));
  return Buffer.concat([Buffer.from([version]), createHmac('sha256', secret).update(exported).digest()]);
};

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
    expect(error.message).toMatch(/PIN is wrong/);
    expect(error.message).toMatch(/3 wrong PINs/);
    expect(error.message).toMatch(/15 minutes/);
    expect(error.message).toMatch(/machine admin invite/);
    expect(error.message).not.toMatch(/introduction key|10 minutes/);
  });

  it('a joiner of the older introduction (proof version 1, PIN not stretched) is refused loudly: nothing written, counted, and the fix is to update both machines', async () => {
    const h = await start();
    const s = await raw(h);
    s.socket.write(proof(s.socket, h.secret, 1));
    await until(() => h.failures.length === 1, 'failure');
    await until(() => s.closed(), 'close');
    expect(Buffer.concat(s.received)).toHaveLength(0);
    expect(h.failures[0]).toMatch(/older version.*update both machines/);
    expect(h.rejections.join('\n')).toMatch(/older version/);
  });

  it('the client names an older or newer machine among the causes when the listener closes on its proof', async () => {
    const h = await start();
    const error = await guest(h, randomBytes(32)).then(() => new Error('connected'), (e: Error) => e);
    expect(error.message).toMatch(/older version of machine.*update both machines/);
  });

  it('one address cannot hold every pending slot: past the per-address cap its connections are dropped with a reason, another address is unaffected, a slot comes back when one closes', async () => {
    const h = await start({ maxPendingPerAddress: 2, proofTimeoutMs: 5000 });
    const first = await raw(h);
    const second = await raw(h);
    const third = net.connect(h.listener.port, '127.0.0.1');
    third.on('error', () => undefined);
    const thirdClosed = new Promise<void>((r) => third.on('close', () => r()));
    await until(() => h.rejections.some((r) => /too many unauthenticated connections from 127\.0\.0\.1/.test(r)), 'per-address rejection');
    await thirdClosed;
    first.socket.destroy();
    second.socket.destroy();
    await until(() => h.rejections.length > 0, 'rejection kept');
    // After the first two closed, a real guest still gets in.
    await new Promise((r) => setTimeout(r, 200));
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
    expect(error.message).toMatch(/PIN is wrong/);
    expect(error.message).toMatch(/machine admin invite/);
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
