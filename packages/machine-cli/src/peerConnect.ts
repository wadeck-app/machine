import { destinationProblem, parseAddress, type AddressEntry, type ConnectFailureKind, type SigningKeyPair, getErrorMessage } from '@wadeck-app/machine-core';
import { connectToPeer, ConnectError, type PeerSession } from '@wadeck-app/machine-transport';
import { whenText } from './humanTime.js';
import { connectFirst, CONNECT_TIMEOUT_MS, describeAddress, PeerAddressError, readPeerRecords, RelayUnavailableError, resolvePeerAddresses } from './peerAddresses.js';
import { createRelayClient, type RelayClient } from './relayClient.js';
import { readRelayConfig } from './relayStore.js';
import { readDiscovered } from './discoveryStore.js';

// How `machine run` and `machine ping` reach a peer: ONE code path. The addresses come from `--address` or from the signed
// address record of the peer on the relay (verified against its registration, T-33); the connection is the mutual TLS 1.3 channel of
// machine-transport, pinned to the identity key of the registration (decision 47). Neither command forks any of it.

/** The peer as the local directory holds it: admin-signed, current, not revoked. */
export interface PeerToReach {
  peerId: string;
  name: string;
  /** The key its registration pins: what the connection must present. */
  identityPublicKey: string;
  pairSecret: Buffer;
}

export interface PeerTarget {
  /** `override`: `--address`, the relay was not asked. `pinned`: the addresses of connections.json (`machine peer connect`), the relay was not asked either and its record is not used. `relay`: the verified address record of the peer. */
  source: 'override' | 'pinned' | 'relay' | 'remembered' | 'discovered';
  addresses: AddressEntry[];
  /** One line per address of the record that must not be used, with the reason (loopback, unspecified, link-local). */
  refused: string[];
  /** What the relay says (informational: it can lag or lie). Undefined when the relay was not asked or did not say. */
  online?: boolean | undefined;
  lastSeen?: number | null | undefined;
  /** Sequence number and issue time (epoch seconds) of the verified record. */
  seq?: number;
  issuedAt?: number;
}

export interface ResolveOptions {
  /** `--address <host:port>`: connect there, never ask the relay. The caller has validated it. It wins over the pinned addresses. */
  address?: string | undefined;
  /** The addresses pinned for this peer in connections.json: used instead of the relay record (the relay is untrusted, T-33; the user pinned them for a reason). */
  pinned?: AddressEntry[] | undefined;
  /** Epoch seconds. */
  now: number;
  /** Tests only: let a record point to loopback. */
  allowLocal: boolean;
  /** A line for the person (without its `[warn]` marker). */
  warn: (line: string) => void;
  /** Tests only: the relay client (default: the one of relay.json). */
  client?: RelayClient;
  /** A line of information (not a warning) for the person: the use of an address heard on the LAN. */
  info?: (line: string) => void;
}

const MAX_HINTS_TRIED = 2;

/**
 * Addresses of `peer` heard on the LAN (discovered.json, lan-discovery.md 5): fresh (10 minutes), at most 2, newest first, re-checked when read. A hint is only
 * an address to TRY: the TLS pin and the pair proof still decide, it is never written to peer-records.json and never replaces a signed record.
 */
function lanHints(configDir: string, peer: PeerToReach, options: ResolveOptions): AddressEntry[] {
  const nowMs = options.now * 1000;
  const read = readDiscovered(configDir, nowMs);
  for (const problem of read.problems) options.warn(problem);
  const mine = read.hints.filter((h) => h.uuid === peer.peerId).sort((x, y) => y.seenAt - x.seenAt).slice(0, MAX_HINTS_TRIED);
  for (const h of mine) {
    const seconds = Math.max(0, Math.round((nowMs - h.seenAt) / 1000));
    options.info?.(`${peer.name}: ${describeAddress(h)} found on the LAN ${seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`} ago`);
  }
  return mine.map((h) => ({ host: h.host, port: h.port }));
}

const withoutDuplicates = (addresses: AddressEntry[]): AddressEntry[] => addresses.filter((a, i) => addresses.findIndex((b) => b.host === a.host && b.port === a.port) === i);

/** Where to reach `peer`. Throws a `PeerAddressError` whose message says what happened and what to do. */
export async function resolvePeerTarget(configDir: string, peer: PeerToReach, options: ResolveOptions): Promise<PeerTarget> {
  if (options.address) {
    const where = parseAddress(options.address);
    if (!where) {
      throw new PeerAddressError(`invalid --address "${options.address}": expected <host>:<port>, for example 192.168.1.20:47921 or [::1]:47921`);
    }
    return { source: 'override', addresses: [{ host: where.host, port: where.port }], refused: [] };
  }
  const hints = lanHints(configDir, peer, options);
  if (options.pinned !== undefined && options.pinned.length > 0) {
    return { source: 'pinned', addresses: withoutDuplicates([...options.pinned.map((a) => ({ host: a.host, port: a.port })), ...hints]), refused: [] };
  }
  let client = options.client;
  let noRelay: string | undefined;
  if (client === undefined) {
    const relayConfig = readRelayConfig(configDir);
    if (relayConfig === undefined) {
      noRelay = 'no relay is configured on this machine';
    } else {
      client = createRelayClient({ baseUrl: relayConfig.relayUrl, token: relayConfig.token });
    }
  }
  let found;
  try {
    if (client === undefined) {
      throw new RelayUnavailableError(noRelay as string);
    }
    found = await resolvePeerAddresses(configDir, { uuid: peer.peerId, name: peer.name, identityPublicKey: peer.identityPublicKey }, client, options.now, { allowLocal: options.allowLocal });
  } catch (e) {
    // Only an OUTAGE is covered by the memory; a record the relay gave and that does not verify is refused, never replaced (T-33, T-89).
    if (!(e instanceof RelayUnavailableError)) {
      throw e;
    }
    try {
      const remembered = rememberedTarget(configDir, peer, getErrorMessage(e), options);
      return { ...remembered, addresses: withoutDuplicates([...hints, ...remembered.addresses]) };
    } catch (memory) {
      // Nothing signed is known, but the peer announced itself on the LAN: that address is worth one attempt (the TLS pin decides).
      if (hints.length > 0 && memory instanceof PeerAddressError) {
        return { source: 'discovered', addresses: hints, refused: [] };
      }
      throw memory;
    }
  }
  for (const line of found.refused) options.warn(line);
  // What the relay says about presence is information (it can lag or lie): the addresses are tried anyway.
  if (found.online === false) {
    options.warn(`the relay says "${peer.name}" is offline${typeof found.lastSeen === 'number' ? ` (last seen ${whenText(found.lastSeen, options.now)})` : ''}: trying its published addresses anyway`);
  }
  return { source: 'relay', addresses: withoutDuplicates([...hints, ...found.addresses]), refused: found.refused, online: found.online, lastSeen: found.lastSeen, seq: found.seq, issuedAt: found.issuedAt };
}

/**
 * The relay is optional (relay-free.md section 4): when it is not configured or cannot give a record, the last VERIFIED record of the peer
 * (peer-records.json, verified against its registration when it was learned) is used, with ONE warning that says why and where the address
 * comes from. Same destination rules as a fresh record. With no memory the error names the cause and every way out.
 */
function rememberedTarget(configDir: string, peer: PeerToReach, why: string, options: ResolveOptions): PeerTarget {
  const known = readPeerRecords(configDir)[peer.peerId];
  const way = `pass --address <host:port>, pin one with \`machine peer connect ${peer.name} --address <host:port>\`, or configure a relay (\`machine join <relay>\`)`;
  const wayText = `${way.charAt(0).toUpperCase()}${way.slice(1)}`;
  if (known === undefined) {
    const memory = `no address of "${peer.name}" is remembered either (an address is remembered after a verified record of the peer was seen once)`;
    // The relay's own sentence (its cause and fix) stays first when there is one; with no relay at all the sentence is ours.
    throw new PeerAddressError(why.startsWith('no relay is configured') ? `no address known for "${peer.name}": ${why}, and ${memory}. ${wayText}` : `${why} (${memory})`);
  }
  const addresses: AddressEntry[] = [];
  const refused: string[] = [];
  for (const address of known.addresses) {
    const problem = options.allowLocal ? undefined : destinationProblem(address.host);
    if (problem === undefined) {
      addresses.push({ host: address.host, port: address.port });
    } else {
      refused.push(`${describeAddress(address)} refused: ${problem}`);
    }
  }
  if (addresses.length === 0) {
    throw new PeerAddressError(`no address known for "${peer.name}": ${why}, and every remembered address is refused: ${refused.join('; ')}. ${wayText}`);
  }
  options.warn(`${why}: using the address remembered for "${peer.name}" (${addresses.map(describeAddress).join(', ')}, record seq ${known.seq}, last verified ${whenText(known.seenAt, options.now)}); it may be out of date, ${way}`);
  return { source: 'remembered', addresses, refused, seq: known.seq, issuedAt: known.issuedAt };
}

export interface Connected {
  session: PeerSession;
  /** The address that answered. */
  address: AddressEntry;
  /** The addresses tried before it, each with its reason. */
  failures: string[];
}

/**
 * Opens the authenticated channel (TLS handshake, key pinning, pair secret proof) to the first address that answers. Nothing is sent over it.
 * `--address`: one attempt with the transport's own timeout and its raw error. Relay: addresses in order, `CONNECT_TIMEOUT_MS` each, every failure
 * kept (an `AllAddressesFailedError` when none answers). `onAttempt` is called with each address just before it is tried (timing in `machine ping`).
 * `timeoutMs`: the per-address limit of a wake probe (a short one); absent, the normal limit of the source applies.
 */
export async function connectToTarget(
  identity: SigningKeyPair,
  peer: PeerToReach,
  target: PeerTarget,
  onAttempt?: (address: AddressEntry) => void,
  timeoutMs?: number,
  /** Tests only (WakeIo.simulateFailure): a sleeping peer. */
  simulateFailure?: (address: AddressEntry) => ConnectFailureKind | undefined,
): Promise<Connected> {
  const connect = (address: AddressEntry, handshakeTimeoutMs?: number) => {
    onAttempt?.(address);
    const simulated = simulateFailure?.(address);
    if (simulated !== undefined) {
      return Promise.reject(new ConnectError(`cannot reach ${address.host}:${address.port}: simulated ${simulated} (tests only)`, simulated));
    }
    return connectToPeer({
      identity,
      host: address.host,
      port: address.port,
      expectedPeerPublicKey: peer.identityPublicKey,
      pairSecret: peer.pairSecret,
      ...(handshakeTimeoutMs !== undefined ? { handshakeTimeoutMs } : {}),
    });
  };
  if (target.source === 'override') {
    const address = target.addresses[0] as AddressEntry;
    return { session: await connect(address, timeoutMs), address, failures: [] };
  }
  return await connectFirst(target.addresses, (address) => connect(address, timeoutMs ?? CONNECT_TIMEOUT_MS), target.source === 'pinned' ? { pinnedFor: peer.name } : {});
}
