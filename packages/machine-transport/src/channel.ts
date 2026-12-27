import { createHmac, timingSafeEqual } from 'node:crypto';
import type net from 'node:net';
import tls from 'node:tls';
import type { ConnectFailureKind, SigningKeyPair } from '@wadeck-app/machine-core';
import { INTRODUCTION_FIRST_PROOF_WAIT_MS, getErrorMessage } from '@wadeck-app/machine-core';
import { mintCertificate, publicKeyOfCertificate } from './cert.js';

// Peer channel: mutual TLS 1.3, each end pinned to an expected Ed25519 identity key (decision 47), then a proof that
// both ends know the pair secret, bound to this TLS session through the exporter so it cannot be relayed to another one.
// Frames: 4-byte big-endian length + UTF-8 JSON. This layer knows nothing about policy or registrations.

export const DEFAULT_MAX_FRAME_BYTES = 1024 * 1024;
export const DEFAULT_MAX_PENDING = 16;
/** Unauthenticated connections one remote address may hold at once: with zero-byte connections no longer counted as failures, one host must not be able to keep every slot busy. */
export const DEFAULT_MAX_PENDING_PER_ADDRESS = 4;
/** Guests (unregistered keys admitted by an open introduction window) have their OWN small pool: an idle guest never takes a slot from a registered peer (review L3). */
export const DEFAULT_MAX_GUESTS = 4;
export const DEFAULT_MAX_GUESTS_PER_ADDRESS = 2;
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
/** TCP keepalive on both ends: the first probe after this idle time. A router or NAT that drops a connection silently is then seen within about a minute (a held request waits up to 60 minutes with nothing sent). */
export const KEEPALIVE_INITIAL_DELAY_MS = 30_000;

const PROOF_VERSION = 1;
// The guest (introduction) proof: version 3 = HKDF of the PIN (introduction v4). Versions 1 (v2) and 2 (v3, scrypt) are older machines.
const GUEST_PROOF_VERSION = 3;
const PROOF_LABEL = 'EXPORTER-machine-pair-proof';
const PROOF_BYTES = 33;
const PAIR_SECRET_BYTES = 32;
// Before authentication only the 33-byte proof is expected: anything beyond a few hundred bytes is hostile.
const PRE_AUTH_MAX_BUFFERED = 1024;
const MAX_READ_AHEAD_BYTES = 128 * 1024;
const MAX_QUEUED_MESSAGES = 64;

type Role = 'client' | 'server';

/**
 * A failed connection with its kind as a TYPE (what a wake decides on: only `unreachable` and `timeout` can be cured by waking the peer; `refused` means it is awake).
 * `code` is the system error code when there is one (ECONNREFUSED, ETIMEDOUT...). The message is the one the person reads.
 */
export class ConnectError extends Error {
  constructor(
    message: string,
    readonly kind: ConnectFailureKind,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ConnectError';
  }
}

/** The kind of a socket error that happened before the TLS handshake finished. */
export function classifySocketError(code: string | undefined): ConnectFailureKind {
  switch (code) {
    // The host answered (a reset): it is awake, nothing listens. Not a reason to wake it.
    case 'ECONNREFUSED':
      return 'refused';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'ENETDOWN':
    case 'EADDRNOTAVAIL':
      return 'unreachable';
    case 'ETIMEDOUT':
      return 'timeout';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'unresolved';
    case 'ECONNRESET':
    case 'EPROTO':
      return 'protocol';
  }
  return code?.startsWith('ERR_SSL') || code?.startsWith('ERR_TLS') ? 'protocol' : 'unknown';
}

function proofFor(socket: tls.TLSSocket, pairSecret: Buffer, role: Role, version: number = PROOF_VERSION): Buffer {
  const exported = socket.exportKeyingMaterial(32, PROOF_LABEL, Buffer.from(role));
  return Buffer.concat([Buffer.from([version]), createHmac('sha256', pairSecret).update(exported).digest()]);
}

function assertPairSecret(pairSecret: Buffer): void {
  if (pairSecret.length !== PAIR_SECRET_BYTES) {
    throw new Error(`pair secret must be ${PAIR_SECRET_BYTES} bytes, got ${pairSecret.length}: re-run the pairing from the admin console`);
  }
}

/** Sequential reader over a socket: wait for exactly n bytes, fail on close or error. */
class ByteStream {
  private buffer: Buffer = Buffer.alloc(0);
  private pending: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void } | undefined;
  private failure: Error | undefined;

  /** maxBuffered bounds what a peer can make us hold: exceeding it drops the connection. */
  constructor(
    private readonly socket: tls.TLSSocket,
    public maxBuffered: number,
  ) {
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      if (this.buffer.length > this.maxBuffered) {
        this.fail(new Error(`peer sent more than ${this.maxBuffered} bytes without being read: connection dropped`));
        socket.destroy();
        return;
      }
      this.flush();
    });
    socket.on('close', () => this.fail(new Error('connection closed')));
    socket.on('error', (e) => this.fail(e));
  }

  /** Bytes received and not yet taken: a failed proof read that holds none is a probe, not a guess. */
  get buffered(): number {
    return this.buffer.length;
  }

  take(n: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      this.pending = { n, resolve, reject };
      // Bytes received before a close or error stay readable: only an unsatisfiable read fails.
      this.flush();
      if (this.pending && this.failure) {
        this.pending = undefined;
        reject(this.failure);
      }
    });
  }

  pause(): void {
    this.socket.pause();
  }

  resume(): void {
    this.socket.resume();
  }

  fail(error: Error): void {
    this.failure ??= error;
    const pending = this.pending;
    this.pending = undefined;
    pending?.reject(this.failure);
  }

  private flush(): void {
    const pending = this.pending;
    if (!pending || this.buffer.length < pending.n) {
      return;
    }
    this.pending = undefined;
    const out = this.buffer.subarray(0, pending.n);
    this.buffer = this.buffer.subarray(pending.n);
    pending.resolve(out);
  }
}

export interface PeerSession {
  /** Raw Ed25519 public key (base64url) the peer proved to own during the TLS handshake. */
  readonly peerPublicKey: string;
  /** Caller-supplied identifier of the peer (server side) or the public key (client side). */
  readonly peerId: string;
  send(message: unknown): void;
  /** Next received message. Rejects when the connection closes or the peer breaks the frame limit. */
  next(): Promise<unknown>;
  close(): void;
}

class Session implements PeerSession {
  private readonly queue: unknown[] = [];
  private readonly waiters: Array<{ resolve: (m: unknown) => void; reject: (e: Error) => void }> = [];
  private failure: Error | undefined;
  private onDrained: (() => void) | undefined;

  constructor(
    private readonly socket: tls.TLSSocket,
    private readonly stream: ByteStream,
    readonly peerPublicKey: string,
    readonly peerId: string,
    private readonly maxFrameBytes: number,
    /** What this end may SEND per frame (default: the receive limit). A guest session receives 4 KiB and answers with an approval of up to 16 KiB. */
    private readonly maxSendBytes: number = maxFrameBytes,
    readAheadBytes: number = MAX_READ_AHEAD_BYTES,
  ) {
    // Authenticated: a whole frame plus one network read may be buffered.
    this.stream.maxBuffered = maxFrameBytes + 4 + readAheadBytes;
    // While the read loop is parked on backpressure it cannot see the close itself; otherwise the stream reports it in order.
    socket.once('close', () => {
      if (this.onDrained) {
        this.fail(new Error('connection closed'));
      }
    });
    void this.readLoop();
  }

  send(message: unknown): void {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    if (body.length > this.maxSendBytes) {
      throw new Error(`frame limit exceeded: ${body.length} bytes to send, limit is ${this.maxSendBytes}`);
    }
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.length);
    this.socket.write(Buffer.concat([header, body]));
  }

  next(): Promise<unknown> {
    if (this.queue.length > 0) {
      const message = this.queue.shift();
      if (this.queue.length < MAX_QUEUED_MESSAGES) {
        this.onDrained?.();
      }
      return Promise.resolve(message);
    }
    if (this.failure) {
      return Promise.reject(this.failure);
    }
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  close(): void {
    this.socket.destroy();
  }

  private fail(error: Error): void {
    this.failure ??= error;
    this.socket.destroy();
    for (const w of this.waiters.splice(0)) w.reject(this.failure);
  }

  private async readLoop(): Promise<void> {
    try {
      for (;;) {
        // Backpressure: a consumer that does not read stops the peer instead of filling memory.
        if (this.queue.length >= MAX_QUEUED_MESSAGES) {
          this.stream.pause();
          await new Promise<void>((resolve) => (this.onDrained = resolve));
          this.onDrained = undefined;
          this.stream.resume();
        }
        const header = await this.stream.take(4);
        const length = header.readUInt32BE(0);
        if (length === 0) {
          throw new Error('empty frame: the peer does not follow the machine framing (4-byte length then JSON)');
        }
        if (length > this.maxFrameBytes) {
          throw new Error(`frame limit exceeded: peer announced ${length} bytes, limit is ${this.maxFrameBytes}; connection dropped`);
        }
        const body = await this.stream.take(length);
        let message: unknown;
        try {
          message = JSON.parse(body.toString('utf8'));
        } catch (e) {
          throw new Error(`frame is not valid JSON (${(e as Error).message}): the peer runs an incompatible version`);
        }
        const waiter = this.waiters.shift();
        if (waiter) {
          waiter.resolve(message);
        } else {
          this.queue.push(message);
        }
      }
    } catch (e) {
      this.fail(e instanceof Error ? e : new Error(String(e)));
    }
  }
}

function peerKeyOf(socket: tls.TLSSocket): string {
  const cert = socket.getPeerCertificate(true) as { raw?: Buffer } | undefined;
  if (!cert?.raw) {
    throw new Error('peer sent no certificate');
  }
  return publicKeyOfCertificate(cert.raw);
}

async function exchangeProofs(socket: tls.TLSSocket, stream: ByteStream, pairSecret: Buffer, role: Role, version: number = PROOF_VERSION): Promise<boolean> {
  const other: Role = role === 'client' ? 'server' : 'client';
  socket.write(proofFor(socket, pairSecret, role, version));
  const theirs = await stream.take(PROOF_BYTES);
  const expected = proofFor(socket, pairSecret, other, version);
  return theirs[0] === version && timingSafeEqual(theirs, expected);
}

export interface ListenOptions {
  identity: SigningKeyPair;
  host: string;
  port: number;
  /** Look the peer up by the key it presented. Return undefined for a key that is not registered. */
  resolvePeer: (peerPublicKey: string) => { peerId: string; pairSecret: Buffer } | undefined;
  onSession: (session: PeerSession) => void;
  /** Every refused connection is reported here with its cause: nothing is dropped silently. */
  onRejected: (reason: string) => void;
  maxPending?: number;
  maxPendingPerAddress?: number;
  /** Guests waiting for their proof, in total and per address (own pool, see DEFAULT_MAX_GUESTS). */
  maxGuests?: number;
  maxGuestsPerAddress?: number;
  handshakeTimeoutMs?: number;
  maxFrameBytes?: number;
  /**
   * Hard rule 1, exception (relay-free.md 3.3): ONLY while a human-opened introduction window is open, the listener asks here about a client key that is not registered. Return
   * `undefined` (window closed: the key is refused exactly as without this option), `{ refused }` (the window is open but refuses this knock: reported with that reason) or a
   * `GuestAdmission`. Absent, or always undefined, the listener behaves byte for byte as before.
   */
  onUnknownPeer?: (info: { peerPublicKey: string; remoteAddress: string }) => GuestAdmission | { refused: string } | undefined;
  /**
   * A REGISTERED machine answered the registered-peer handshake with an introduction proof (version 3): it is enrolled here already and runs `machine join --via` again. The window is never asked about a
   * registered key (it is not a stranger), so without this the host would record nothing while the joiner reads "wrong PIN". Called once per such connection, before it is refused; the refusal is reported
   * through `onRejected` with the cause. Nothing is written to the machine beyond the registered-peer proof the listener always writes first.
   */
  onRegisteredKnock?: (info: { peerId: string; peerPublicKey: string; remoteAddress: string }) => void;
}

export type GuestFailure = 'bad-proof' | 'late' | 'oversize' | 'closed-early';

/** Why the listener refused a guest BEFORE any proof was judged (stable codes: audit). */
export type GuestRefusal = 'too-many-guests' | 'too-many-guests-per-address' | 'window-closed';

/** What the listener does with ONE unregistered key while a window is open: read exactly the 33-byte pair proof, answer only after it verified, then hand over a small session. */
export interface GuestAdmission {
  /** The secret derived from the introduction PIN: the pair proof runs with it unchanged. */
  pairSecret: Buffer;
  /** Largest frame the guest may send (the candidacy: 4 KiB). */
  maxFrameBytes: number;
  /** Largest frame this end may send to the guest (the sealed approval: 16 KiB and its envelope). */
  maxSendBytes: number;
  /** The proof must be the first and only thing within this time (default INTRODUCTION_FIRST_PROOF_WAIT_MS, 5 minutes: the joiner shows the key it read and a human compares it before typing the PIN). The caller passes min(that, remaining time of its window). This timer replaces the handshake timer of the listener for the guest. */
  proofTimeoutMs?: number;
  /** Asked right before the answer to a verified proof is written: false (the window closed meanwhile) and nothing is written, the connection ends. */
  stillOpen: () => boolean;
  /** The connection starts to wait for its proof: `drop` destroys it (the window closed). The returned function is called when the wait ends, whatever the cause. */
  onWaiting: (handle: { drop: () => void }) => () => void;
  /** The proof did not verify, came late, was longer than 33 bytes or never came: counted by the caller (per address, in total). Nothing was written to the stranger. `code` is stable (audit); `detail` is for a person. */
  onProofFailed: (code: GuestFailure, detail: string) => void;
  /** The guest was refused before its proof was judged: the guest pool is full, the address holds its share, or the window closed while the right proof came. `code` is stable (audit), `detail` is for a person. */
  onRefused: (code: GuestRefusal, detail: string) => void;
  /** The proof verified and was answered: the guest session. */
  onSession: (session: PeerSession) => void;
}

export interface PeerListener {
  readonly port: number;
  close(): void;
}

export function listenForPeers(options: ListenOptions): Promise<PeerListener> {
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
  const maxPendingPerAddress = options.maxPendingPerAddress ?? DEFAULT_MAX_PENDING_PER_ADDRESS;
  const maxGuests = options.maxGuests ?? DEFAULT_MAX_GUESTS;
  const maxGuestsPerAddress = options.maxGuestsPerAddress ?? DEFAULT_MAX_GUESTS_PER_ADDRESS;
  let guestsTotal = 0;
  const guestsByAddress = new Map<string, number>();
  const pendingByAddress = new Map<string, number>();
  const timeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const { certificatePem, privateKeyPem } = mintCertificate(options.identity);
  const server = tls.createServer({
    key: privateKeyPem,
    cert: certificatePem,
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.3',
    requestCert: true,
    // Trust comes from pinning against registrations (checked below), not from a certificate authority.
    rejectUnauthorized: false,
  });
  // Connections that have not finished authenticating, keyed by remote endpoint: the raw socket and the TLS socket share it.
  const pending = new Map<string, { release: () => void; stopTimer: () => void }>();
  const keyOfSocket = (s: { remoteAddress?: string; remotePort?: number }) => `${s.remoteAddress ?? '?'}:${s.remotePort ?? '?'}`;

  // Every raw connection, so close() ends sessions and half-open handshakes alike.
  const live = new Set<net.Socket>();

  server.on('connection', (raw) => {
    const key = keyOfSocket(raw);
    live.add(raw);
    raw.setKeepAlive(true, KEEPALIVE_INITIAL_DELAY_MS);
    raw.on('close', () => live.delete(raw));
    if (pending.size >= maxPending) {
      options.onRejected(`too many unauthenticated connections (limit ${maxPending}): dropped ${key}`);
      raw.destroy();
      return;
    }
    const address = raw.remoteAddress ?? '?';
    if ((pendingByAddress.get(address) ?? 0) >= maxPendingPerAddress) {
      options.onRejected(`too many unauthenticated connections from ${address} (limit ${maxPendingPerAddress} per address): dropped ${key}`);
      raw.destroy();
      return;
    }
    pendingByAddress.set(address, (pendingByAddress.get(address) ?? 0) + 1);
    const timer = setTimeout(() => {
      options.onRejected(`authentication timed out after ${timeoutMs} ms: dropped ${key}`);
      raw.destroy();
    }, timeoutMs);
    let released = false;
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      clearTimeout(timer);
      pending.delete(key);
      const left = (pendingByAddress.get(address) ?? 1) - 1;
      if (left <= 0) {
        pendingByAddress.delete(address);
      } else {
        pendingByAddress.set(address, left);
      }
    };
    pending.set(key, { release, stopTimer: () => clearTimeout(timer) });
    raw.on('close', release);
    raw.on('error', () => undefined);
  });

  server.on('tlsClientError', (e, socket) => {
    options.onRejected(`TLS handshake failed from ${keyOfSocket(socket)}: ${getErrorMessage(e)}`);
  });

  server.on('secureConnection', (socket) => {
    const key = keyOfSocket(socket);
    // The guest path: the proof is read FIRST and the answer is written only after it verified (nothing is ever written to a stranger).
    async function authenticateGuest(peerPublicKey: string, guest: GuestAdmission): Promise<void> {
      const limitMs = guest.proofTimeoutMs ?? INTRODUCTION_FIRST_PROOF_WAIT_MS;
      // The guest pool (review L3): the connection leaves the shared pool of unauthenticated connections now, so that a guest idling while a human compares a fingerprint costs no registered peer a slot.
      const address = socket.remoteAddress ?? '?';
      if (guestsTotal >= maxGuests) {
        const why = `too many guest connections (limit ${maxGuests}): dropped`;
        guest.onRefused('too-many-guests', why);
        return reject(why);
      }
      if ((guestsByAddress.get(address) ?? 0) >= maxGuestsPerAddress) {
        const why = `too many guest connections from ${address} (limit ${maxGuestsPerAddress} per address): dropped`;
        guest.onRefused('too-many-guests-per-address', why);
        return reject(why);
      }
      pending.get(key)?.release();
      guestsTotal++;
      guestsByAddress.set(address, (guestsByAddress.get(address) ?? 0) + 1);
      let left = false;
      let ended: (() => void) | undefined;
      const leave = (): void => {
        if (left) {
          return;
        }
        left = true;
        guestsTotal--;
        const n = (guestsByAddress.get(address) ?? 1) - 1;
        if (n <= 0) {
          guestsByAddress.delete(address);
        } else {
          guestsByAddress.set(address, n);
        }
        ended?.();
      };
      socket.once('close', leave);
      ended = guest.onWaiting({ drop: () => socket.destroy() });
      if (left) {
        ended();
      }
      // Exactly the proof and nothing after it: one byte more drops the connection before it is read.
      stream.maxBuffered = PROOF_BYTES;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, fail) => {
        timer = setTimeout(() => {
          stream.fail(new Error(`no proof within ${+(limitMs / 1000).toFixed(1)} s`));
          fail(new Error(`no proof within ${+(limitMs / 1000).toFixed(1)} s`));
        }, limitMs);
      });
      late.catch(() => undefined);
      let theirs: Buffer;
      try {
        theirs = await Promise.race([stream.take(PROOF_BYTES), late]);
      } catch (e) {
        const why = (e as Error).message;
        // A connection that sent zero proof bytes counts no failure (a probe, a scan candidate, a wrong address): a guess is at least one byte.
        if (stream.buffered > 0 || /sent more than/.test(why)) {
          guest.onProofFailed(/sent more than/.test(why) ? 'oversize' : /no proof within/.test(why) ? 'late' : 'closed-early', why);
        }
        return reject(`introduction: no valid proof from the guest (${why})`);
      } finally {
        clearTimeout(timer);
      }
      if (theirs[0] === PROOF_VERSION || theirs[0] === GUEST_PROOF_VERSION - 1) {
        // A joiner of introduction v2 or v3 (other PIN derivation): it cannot join this window, and the host says why instead of a bare wrong PIN.
        guest.onProofFailed('bad-proof', 'the joining machine runs an older version of machine (introduction v2 or v3): update both machines');
        return reject('introduction: the guest runs an older version of machine (update both machines)');
      }
      const expected = proofFor(socket, guest.pairSecret, 'client', GUEST_PROOF_VERSION);
      if (!(theirs[0] === GUEST_PROOF_VERSION && timingSafeEqual(theirs, expected))) {
        guest.onProofFailed('bad-proof', 'the proof does not match the introduction PIN');
        return reject('introduction: the guest failed the proof (wrong PIN)');
      }
      // Review L2: a window that closed while the human was typing never gets an answer written (nothing is ever written to a stranger of a closed window).
      if (!guest.stillOpen()) {
        const why = 'introduction: the window closed before the proof was answered (nothing was written to the guest)';
        guest.onRefused('window-closed', why);
        return reject(why);
      }
      leave();
      socket.write(proofFor(socket, guest.pairSecret, 'server', GUEST_PROOF_VERSION));
      guest.onSession(new Session(socket, stream, peerPublicKey, `guest:${peerPublicKey}`, guest.maxFrameBytes, guest.maxSendBytes, 4096));
    }
    const stream = new ByteStream(socket, PRE_AUTH_MAX_BUFFERED);
    socket.on('error', () => undefined);
    const reject = (reason: string) => {
      options.onRejected(`${reason} (from ${key})`);
      socket.destroy();
    };
    void (async () => {
      try {
        await authenticateServerSide();
      } catch (e) {
        // A failing lookup or callback must cost one connection, never the daemon.
        reject(`internal error while accepting a peer: ${(e as Error).message}`);
      }
    })();
    async function authenticateServerSide(): Promise<void> {
      let peerPublicKey: string;
      try {
        peerPublicKey = peerKeyOf(socket);
      } catch (e) {
        return reject(`unusable peer certificate: ${(e as Error).message}`);
      }
      const peer = options.resolvePeer(peerPublicKey);
      if (!peer) {
        const guest = options.onUnknownPeer?.({ peerPublicKey, remoteAddress: socket.remoteAddress ?? 'unknown' });
        if (guest === undefined) {
          return reject(`peer key ${peerPublicKey} is not registered on this machine`);
        }
        if ('refused' in guest) {
          return reject(guest.refused);
        }
        return await authenticateGuest(peerPublicKey, guest);
      }
      try {
        assertPairSecret(peer.pairSecret);
        socket.write(proofFor(socket, peer.pairSecret, 'server'));
        const theirs = await stream.take(PROOF_BYTES);
        if (!(theirs[0] === PROOF_VERSION && timingSafeEqual(theirs, proofFor(socket, peer.pairSecret, 'client')))) {
          if (theirs[0] === GUEST_PROOF_VERSION) {
            // An enrolled machine that joins again: not a stranger, so the window was never asked. Said here, with the cure, instead of a bare failed proof.
            options.onRegisteredKnock?.({ peerId: peer.peerId, peerPublicKey, remoteAddress: socket.remoteAddress ?? 'unknown' });
            return reject(`peer ${peer.peerId} is already registered on this machine and sent an introduction proof (it is trying to join again): remove its registration here first with \`machine admin revoke\`, then let it join`);
          }
          return reject(`peer ${peer.peerId} failed the pair secret proof`);
        }
      } catch (e) {
        return reject(`peer ${peer.peerId} dropped during authentication: ${(e as Error).message}`);
      }
      pending.get(key)?.release();
      options.onSession(new Session(socket, stream, peerPublicKey, peer.peerId, maxFrameBytes));
    }
  });

  return new Promise((resolve, reject) => {
    const onStartupError = (e: Error) =>
      reject(new Error(`cannot listen on ${options.host}:${options.port}: ${getErrorMessage(e)}. Free the port or choose another one in the machine configuration`));
    server.once('error', onStartupError);
    server.listen(options.port, options.host, () => {
      server.off('error', onStartupError);
      // After startup an error (for example running out of file handles) is reported, never an uncaught exception.
      server.on('error', (e) => options.onRejected(`listener error: ${getErrorMessage(e)}`));
      const address = server.address();
      if (!address || typeof address === 'string') {
        return reject(new Error('listener has no TCP address'));
      }
      resolve({
        port: address.port,
        close: () => {
          server.close();
          for (const socket of live) socket.destroy();
        },
      });
    });
  });
}

export interface ConnectOptions {
  identity: SigningKeyPair;
  host: string;
  port: number;
  /** Key from the admin-signed registration of the machine we mean to reach. Anything else is refused. */
  expectedPeerPublicKey: string;
  pairSecret: Buffer;
  handshakeTimeoutMs?: number;
  maxFrameBytes?: number;
}

export interface GuestConnectOptions {
  identity: SigningKeyPair;
  host: string;
  port: number;
  /** `introductionPairSecret(key)` of the key the human typed. */
  introductionSecret: Buffer;
  handshakeTimeoutMs?: number;
  maxFrameBytes?: number;
}

/**
 * The new machine knocking at a machine of the network (relay-free.md 3.1): there is no registration to pin, so the key of the listener is NOT checked against anything; what proves
 * that this is the machine that showed the key is its pair proof, computed with the introduction secret over THIS session. The caller shows the key it got (`peerPublicKey`) and,
 * after the approval, compares the security code (T-05): the introduction PIN authenticates the channel, not the answer to "did I type the key into the right machine".
 */
export async function connectAsGuest(options: GuestConnectOptions): Promise<PeerSession> {
  assertPairSecret(options.introductionSecret);
  const channel = await openGuestChannel({ identity: options.identity, host: options.host, port: options.port, ...(options.handshakeTimeoutMs !== undefined ? { handshakeTimeoutMs: options.handshakeTimeoutMs } : {}), ...(options.maxFrameBytes !== undefined ? { maxFrameBytes: options.maxFrameBytes } : {}) });
  return channel.prove(options.introductionSecret);
}

/** The joiner's end of a guest connection BEFORE any proof: TLS is up, the key the host really presented is known, NOT ONE byte was sent. */
export interface GuestChannel {
  /** Raw Ed25519 public key (base64url) presented by the host in the TLS handshake (not an announce, not a guess). */
  readonly peerPublicKey: string;
  /** True once the connection ended (the host closed it: its limit ran out, the window closed, it stopped). */
  readonly closed: boolean;
  /** Sends the proof computed with `introductionSecret` on THIS session (bound to its TLS exporter, so to the key shown) and resolves with the session once the host proved it knows the PIN. */
  prove(introductionSecret: Buffer): Promise<PeerSession>;
  close(): void;
}

export interface OpenGuestOptions {
  identity: SigningKeyPair;
  host: string;
  port: number;
  handshakeTimeoutMs?: number;
  maxFrameBytes?: number;
}

const GUEST_CLOSED_BEFORE_ANSWER = (where: string, why: string): string =>
  `${where} closed the connection before answering (${why}): the PIN is wrong (the window closes after 3 wrong PINs, and the other machine never says which), its window was closed or has run out (a PIN lives 15 minutes at most; a connection waits 5 minutes at most for the PIN), or another machine already holds the only slot, or this machine is already registered there (then it was enrolled before: on that machine run \`machine admin revoke <this machine>\`, then join again), or the other machine runs an older version of machine (update both machines). Do not retry this PIN: on the machine of the network run \`machine admin invite\` to open a new window and type the new PIN`;

/**
 * Step one of the introduction (decision #396): connect, finish the TLS handshake, read the key the host presented, send NOTHING. The caller shows the fingerprint of `peerPublicKey`, a human compares it
 * with the one `machine admin invite` printed, and only the PIN typed afterwards triggers `prove`: the proof goes on this same session, so it is bound to the key that was shown. The host waits for it at most
 * INTRODUCTION_FIRST_PROOF_WAIT_MS (or the rest of its window).
 */
export function openGuestChannel(options: OpenGuestOptions): Promise<GuestChannel> {
  const timeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const { certificatePem, privateKeyPem } = mintCertificate(options.identity);
  const where = `${options.host}:${options.port}`;
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: options.host, port: options.port, key: privateKeyPem, cert: certificatePem, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', rejectUnauthorized: false });
    socket.setKeepAlive(true, KEEPALIVE_INITIAL_DELAY_MS);
    const stream = new ByteStream(socket, PRE_AUTH_MAX_BUFFERED);
    let secure = false;
    let settled = false;
    let closed = false;
    const fail = (message: string, kind: ConnectFailureKind, code?: string) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new ConnectError(message, kind, code));
    };
    const timer = setTimeout(() => fail(`no answer from ${where} within ${+(timeoutMs / 1000).toFixed(1)} s`, secure ? 'protocol' : 'timeout'), timeoutMs);
    socket.on('close', () => (closed = true));
    socket.on('error', (e) => {
      const code = (e as NodeJS.ErrnoException).code;
      fail(`cannot reach ${where}: ${getErrorMessage(e)}`, secure ? 'protocol' : classifySocketError(code), code);
    });
    socket.once('secureConnect', () => {
      secure = true;
      let presented: string;
      try {
        presented = peerKeyOf(socket);
      } catch (e) {
        return fail(`${where} presented an unusable certificate: ${(e as Error).message}`, 'bad-certificate');
      }
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      let proving = false;
      resolve({
        peerPublicKey: presented,
        get closed() {
          return closed;
        },
        async prove(introductionSecret: Buffer): Promise<PeerSession> {
          assertPairSecret(introductionSecret);
          if (proving) {
            throw new Error('the PIN proof was already sent on this connection: open a new one');
          }
          proving = true;
          if (closed) {
            throw new ConnectError(GUEST_CLOSED_BEFORE_ANSWER(where, 'connection closed'), 'auth-closed');
          }
          let ok: boolean;
          let answeredAsRegistered = false;
          let answerTimer: NodeJS.Timeout | undefined;
          const late = new Promise<never>((_, fail2) => {
            answerTimer = setTimeout(() => fail2(new Error(`no answer within ${+(timeoutMs / 1000).toFixed(1)} s`)), timeoutMs);
          });
          late.catch(() => undefined);
          try {
            ok = await Promise.race([
              (async () => {
                socket.write(proofFor(socket, introductionSecret, 'client', GUEST_PROOF_VERSION));
                const theirs = await stream.take(PROOF_BYTES);
                // A host that answers with the registered-peer proof (version 1) knows this key: this machine is enrolled there already.
                answeredAsRegistered = theirs[0] === PROOF_VERSION;
                return theirs[0] === GUEST_PROOF_VERSION && timingSafeEqual(theirs, proofFor(socket, introductionSecret, 'server', GUEST_PROOF_VERSION));
              })(),
              late,
            ]);
          } catch (e) {
            socket.destroy();
            throw new ConnectError(GUEST_CLOSED_BEFORE_ANSWER(where, (e as Error).message), 'auth-closed');
          } finally {
            clearTimeout(answerTimer);
          }
          if (!ok && answeredAsRegistered) {
            socket.destroy();
            throw new ConnectError(`${where} already knows this machine: it is registered there (it was enrolled before), so it does not take an introduction PIN from it. Your PIN is not the problem. On that machine run \`machine admin revoke <this machine>\` to forget this machine, then run \`machine admin invite\` there and join again`, 'pair-proof');
          }
          if (!ok) {
            socket.destroy();
            throw new ConnectError(`${where} failed the introduction proof: it does not know the PIN you typed (another machine answered, or the PIN is wrong). Check the address and the PIN, or run \`machine admin invite\` again there for a new window and a new PIN`, 'pair-proof');
          }
          return new Session(socket, stream, presented, presented, maxFrameBytes);
        },
        close: () => socket.destroy(),
      });
    });
  });
}

export function connectToPeer(options: ConnectOptions): Promise<PeerSession> {
  return connect(options, options.expectedPeerPublicKey);
}

function connect(options: Omit<ConnectOptions, 'expectedPeerPublicKey'>, expectedPeerPublicKey: string | undefined): Promise<PeerSession> {
  const guest = expectedPeerPublicKey === undefined;
  assertPairSecret(options.pairSecret);
  const timeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const { certificatePem, privateKeyPem } = mintCertificate(options.identity);
  const where = `${options.host}:${options.port}`;

  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: options.host,
      port: options.port,
      key: privateKeyPem,
      cert: certificatePem,
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      // Pinning replaces certificate authority validation, see the server side.
      rejectUnauthorized: false,
    });
    socket.setKeepAlive(true, KEEPALIVE_INITIAL_DELAY_MS);
    const stream = new ByteStream(socket, PRE_AUTH_MAX_BUFFERED);
    let settled = false;
    // Before the TLS handshake finishes a silent or refusing host may be asleep; after it, the peer is up.
    let secure = false;
    const fail = (message: string, kind: ConnectFailureKind, code?: string) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new ConnectError(message, kind, code));
    };
    const timer = setTimeout(() => fail(`no answer from ${where} within ${+(timeoutMs / 1000).toFixed(1)} s`, secure ? 'protocol' : 'timeout'), timeoutMs);
    socket.on('error', (e) => {
      const code = (e as NodeJS.ErrnoException).code;
      fail(`cannot reach ${where}: ${getErrorMessage(e)}`, secure ? 'protocol' : classifySocketError(code), code);
    });

    socket.once('secureConnect', () => {
      secure = true;
      void (async () => {
        let presented: string;
        try {
          presented = peerKeyOf(socket);
        } catch (e) {
          return fail(`${where} presented an unusable certificate: ${(e as Error).message}`, 'bad-certificate');
        }
        if (!guest && presented !== expectedPeerPublicKey) {
          return fail(`${where} presented key ${presented} but the pinned registration says ${expectedPeerPublicKey}: refusing to talk to an unregistered machine`, 'pin-mismatch');
        }
        let ok: boolean;
        try {
          ok = await exchangeProofs(socket, stream, options.pairSecret, 'client', guest ? GUEST_PROOF_VERSION : PROOF_VERSION);
        } catch (e) {
          return fail(
            guest
              ? `${where} closed the connection before answering (${(e as Error).message}): the PIN is wrong (the window closes after 3 wrong PINs, and the other machine never says which), its window was closed or has run out (a PIN lives 15 minutes at most), or another machine already holds the only slot, or the other machine runs an older version of machine (update both machines). Do not retry this PIN: on the machine of the network run \`machine admin invite\` to open a new window and type the new PIN`
              : `${where} closed the connection during authentication (${(e as Error).message}): this machine is probably not registered there, was revoked there, or the pair secret differs; check the peer log`,
            'auth-closed',
          );
        }
        if (!ok) {
          return fail(
            guest ? `${where} failed the introduction proof: it does not know the PIN you typed (another machine answered, or the PIN is wrong). Nothing was sent to it. Check the address and the PIN, or run \`machine admin invite\` again there for a new window and a new PIN` : `${where} failed the pair secret proof: the pair secret differs, re-run the pairing from the admin console`,
            'pair-proof',
          );
        }
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(new Session(socket, stream, presented, presented, maxFrameBytes));
      })();
    });
  });
}
