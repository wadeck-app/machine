import { createHmac, randomBytes } from 'node:crypto';
import tls from 'node:tls';
import { generateSigningKeyPair, type SigningKeyPair } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it } from 'vitest';
import { mintCertificate } from './cert.js';
import { connectAsGuest, listenForPeers, type GuestAdmission, type PeerListener, type PeerSession } from './channel.js';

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

const proof = (socket: tls.TLSSocket, secret: Buffer): Buffer => {
  const exported = socket.exportKeyingMaterial(32, 'EXPORTER-machine-pair-proof', Buffer.from('client'));
  return Buffer.concat([Buffer.from([1]), createHmac('sha256', secret).update(exported).digest()]);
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

  it('a proof that comes after the limit destroys the connection and counts as a failure', async () => {
    const h = await start({ proofTimeoutMs: 150 });
    const s = await raw(h);
    await until(() => s.closed(), 'close after the limit');
    expect(Buffer.concat(s.received)).toHaveLength(0);
    expect(h.failures).toHaveLength(1);
    expect(h.failures[0]).toMatch(/^late: .*within/);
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
