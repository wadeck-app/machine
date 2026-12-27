import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { destinationProblem } from './addressRecord.js';
import { machineNameProblem } from './reference.js';

// LAN discovery (decision 185, lan-discovery.md). Pure: no socket, no clock, no file; the CLI injects them. A datagram only ever yields an ADDRESS
// HINT or an answer; trust stays mutual TLS with pinned keys (hard rule 4).

export const DISCOVERY_PORT = 47921;
export const DISCOVERY_GROUP = '239.255.47.21';
export const MAX_DATAGRAM_BYTES = 256;
/** The fixed size of a scan; its answer is always smaller (no amplification). */
export const SCAN_BYTES = 64;
export const MAX_NAME_BYTES = 32;
export const MAX_CANDIDATES = 16;
const TAG_BYTES = 16;
const TAG_SLOTS = 8;
const MAGIC = Buffer.from('MCHD');
const VERSION = 1;
const HEADER_BYTES = 6;
const WINDOW_SECONDS = 60;
const HINT_LIFE_MS = 10 * 60_000;
const HINTS_PER_PEER = 4;
const NONCE_CACHE = 1024;
const GLOBAL_PER_SECOND = 20;
const SOURCE_PER_SECOND = 5;
const SCAN_ANSWER_GAP_MS = 2000;
const MAX_TABLE = 1024;
const QUERY_ANSWER_GAP_MS = 10_000;

const TYPE = { announce: 1, query: 2, 'scan-answer': 3, scan: 4 } as const;
type TypeName = keyof typeof TYPE;
const NAME_OF_TYPE = new Map<number, TypeName>(Object.entries(TYPE).map(([k, v]) => [v, k as TypeName]));

export interface TaggedDatagram {
  type: 'announce' | 'query';
  window: number;
  nonce: Buffer;
  address: string;
  port: number;
  tags: Buffer[];
}
export interface ScanDatagram {
  type: 'scan';
  nonce: Buffer;
}
export interface ScanAnswerDatagram {
  type: 'scan-answer';
  nonce: Buffer;
  port: number;
  /** The first 16 hex characters of the key id of the answering machine: information only, unauthenticated. */
  keyIdPrefix: string;
  name: string;
}
export type Datagram = TaggedDatagram | ScanDatagram | ScanAnswerDatagram;
export type Decoded = { ok: true; datagram: Datagram } | { ok: false; problem: string };

export interface DiscoveryPeer {
  uuid: string;
  pairSecret: Buffer;
}

const KEY_PREFIX = /^[0-9a-f]{16}$/;

function header(type: TypeName): Buffer {
  return Buffer.concat([MAGIC, Buffer.from([VERSION, TYPE[type]])]);
}

function ipv4Bytes(address: string): Buffer {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    throw new Error(`discovery carries IPv4 addresses only, got ${JSON.stringify(address)}`);
  }
  return Buffer.from(parts);
}

export function encodeScan(nonce: Buffer): Buffer {
  if (nonce.length !== 8) {
    throw new Error('a discovery nonce is 8 bytes');
  }
  return Buffer.concat([header('scan'), nonce, Buffer.alloc(SCAN_BYTES - HEADER_BYTES - 8)]);
}

export function encodeScanAnswer(a: { nonce: Buffer; port: number; keyIdPrefix: string; name: string }): Buffer {
  if (a.nonce.length !== 8) {
    throw new Error('a discovery nonce is 8 bytes');
  }
  if (!KEY_PREFIX.test(a.keyIdPrefix)) {
    throw new Error(`the key id prefix must be 16 lowercase hexadecimal characters, got ${JSON.stringify(a.keyIdPrefix)}`);
  }
  const problem = machineNameProblem(a.name);
  if (problem !== undefined) {
    throw new Error(`cannot announce the machine name ${JSON.stringify(a.name)}: ${problem}`);
  }
  const port = Buffer.alloc(2);
  port.writeUInt16BE(a.port);
  return Buffer.concat([header('scan-answer'), a.nonce, port, Buffer.from(a.keyIdPrefix, 'hex'), Buffer.from([a.name.length]), Buffer.from(a.name, 'ascii')]);
}

export function encodeDatagram(d: Datagram): Buffer {
  if (d.type === 'scan') {
    return encodeScan(d.nonce);
  }
  if (d.type === 'scan-answer') {
    return encodeScanAnswer(d);
  }
  const window = Buffer.alloc(4);
  window.writeUInt32BE(d.window);
  const port = Buffer.alloc(2);
  port.writeUInt16BE(d.port);
  if (d.tags.length !== TAG_SLOTS || d.tags.some((t) => t.length !== TAG_BYTES)) {
    throw new Error(`an announce or query holds exactly ${TAG_SLOTS} tags of ${TAG_BYTES} bytes`);
  }
  return Buffer.concat([header(d.type), window, d.nonce, Buffer.from([4]), ipv4Bytes(d.address), port, ...d.tags]);
}

export function decodeDatagram(buf: Buffer): Decoded {
  if (buf.length > MAX_DATAGRAM_BYTES) {
    return { ok: false, problem: `datagram of ${buf.length} bytes, the limit is ${MAX_DATAGRAM_BYTES}` };
  }
  if (buf.length < HEADER_BYTES) {
    return { ok: false, problem: 'datagram shorter than its header' };
  }
  if (!buf.subarray(0, 4).equals(MAGIC)) {
    return { ok: false, problem: 'bad magic' };
  }
  if (buf[4] !== VERSION) {
    return { ok: false, problem: `unsupported version ${buf[4]}` };
  }
  const type = NAME_OF_TYPE.get(buf[5] as number);
  if (type === undefined) {
    return { ok: false, problem: `unknown type ${buf[5]}` };
  }
  if (type === 'scan') {
    if (buf.length !== SCAN_BYTES) {
      return { ok: false, problem: `a scan is exactly ${SCAN_BYTES} bytes, got ${buf.length}` };
    }
    if (!buf.subarray(HEADER_BYTES + 8).every((b) => b === 0)) {
      return { ok: false, problem: 'the padding of a scan is not zero' };
    }
    return { ok: true, datagram: { type, nonce: Buffer.from(buf.subarray(HEADER_BYTES, HEADER_BYTES + 8)) } };
  }
  if (type === 'scan-answer') {
    const fixed = HEADER_BYTES + 8 + 2 + 8 + 1;
    if (buf.length < fixed) {
      return { ok: false, problem: 'a scan answer is truncated' };
    }
    const nameLength = buf[fixed - 1] as number;
    if (nameLength < 1 || nameLength > MAX_NAME_BYTES || buf.length !== fixed + nameLength) {
      return { ok: false, problem: 'a scan answer has a wrong name length' };
    }
    // Every byte must be ASCII: a 7-bit decode would silently mask 0xE4 to 'd'.
    if (buf.subarray(fixed).some((b) => b >= 0x80)) {
      return { ok: false, problem: 'a scan answer holds a name with a non-ASCII byte' };
    }
    const name = buf.subarray(fixed).toString('latin1');
    if (machineNameProblem(name) !== undefined) {
      return { ok: false, problem: 'a scan answer holds an invalid machine name' };
    }
    return {
      ok: true,
      datagram: { type, nonce: Buffer.from(buf.subarray(HEADER_BYTES, HEADER_BYTES + 8)), port: buf.readUInt16BE(HEADER_BYTES + 8), keyIdPrefix: buf.subarray(HEADER_BYTES + 10, HEADER_BYTES + 18).toString('hex'), name },
    };
  }
  const size = HEADER_BYTES + 4 + 8 + 1 + 4 + 2 + TAG_SLOTS * TAG_BYTES;
  if (buf.length !== size) {
    return { ok: false, problem: `an announce or query is exactly ${size} bytes, got ${buf.length}` };
  }
  const at = HEADER_BYTES + 4 + 8;
  if (buf[at] !== 4) {
    return { ok: false, problem: `unsupported address family ${buf[at]}` };
  }
  const address = [...buf.subarray(at + 1, at + 5)].join('.');
  const tags = Array.from({ length: TAG_SLOTS }, (_, i) => Buffer.from(buf.subarray(at + 7 + i * TAG_BYTES, at + 7 + (i + 1) * TAG_BYTES)));
  return { ok: true, datagram: { type, window: buf.readUInt32BE(HEADER_BYTES), nonce: Buffer.from(buf.subarray(HEADER_BYTES + 4, at)), address, port: buf.readUInt16BE(at + 5), tags } };
}

const windowOf = (nowMs: number): number => Math.floor(nowMs / 1000 / WINDOW_SECONDS);

/** The tag for recipient R from sender S: HMAC with a key separated from the pair proof (same primitives, no new crypto, decision 47). */
export function discoveryTag(o: { pairSecret: Buffer; type: 'announce' | 'query'; senderUuid: string; recipientUuid: string; window: number; nonce: Buffer; address: string; port: number }): Buffer {
  const key = Buffer.from(hkdfSync('sha256', o.pairSecret, Buffer.alloc(0), 'machine/discovery-key/v1', 32));
  const window = Buffer.alloc(4);
  window.writeUInt32BE(o.window);
  const port = Buffer.alloc(2);
  port.writeUInt16BE(o.port);
  const message = Buffer.concat([Buffer.from('machine/discovery/v1'), Buffer.from([TYPE[o.type]]), Buffer.from(o.senderUuid.toLowerCase()), Buffer.from(o.recipientUuid.toLowerCase()), window, o.nonce, ipv4Bytes(o.address), port]);
  return createHmac('sha256', key).update(message).digest().subarray(0, TAG_BYTES);
}

type Random = (n: number) => Buffer;

function build(type: 'announce' | 'query', o: { selfUuid: string; recipients: DiscoveryPeer[]; address: string; port: number; nowMs: number; nonce?: Buffer; random?: Random }): Buffer {
  const random = o.random ?? randomBytes;
  const nonce = o.nonce ?? random(8);
  const window = windowOf(o.nowMs);
  const ordered = [...o.recipients].sort((a, b) => (a.uuid < b.uuid ? -1 : 1));
  // More than 8 peers: a different 8 each window, so every peer is reached within a few windows.
  const start = ordered.length > TAG_SLOTS ? window % ordered.length : 0;
  const chosen = Array.from({ length: Math.min(TAG_SLOTS, ordered.length) }, (_, i) => ordered[(start + i) % ordered.length] as DiscoveryPeer);
  const tags = chosen.map((p) => discoveryTag({ pairSecret: p.pairSecret, type, senderUuid: o.selfUuid, recipientUuid: p.uuid, window, nonce, address: o.address, port: o.port }));
  // Padded with random bytes: the number of peers is not leaked.
  while (tags.length < TAG_SLOTS) tags.push(Buffer.from(random(TAG_BYTES)));
  return encodeDatagram({ type, window, nonce, address: o.address, port: o.port, tags });
}

/** An announce of this machine: `peers` are the trusted, non-revoked peers (each with the pair secret shared with this machine). */
export function buildAnnounce(o: { selfUuid: string; peers: DiscoveryPeer[]; address: string; port: number; nowMs: number; nonce?: Buffer; random?: Random }): Buffer {
  return build('announce', { ...o, recipients: o.peers });
}

/** "I look for `target`": one tag, padded to the size of an announce. */
export function buildQuery(o: { selfUuid: string; target: DiscoveryPeer; address: string; port: number; nowMs: number; nonce?: Buffer; random?: Random }): Buffer {
  return build('query', { ...o, recipients: [o.target] });
}

// ---- the receiver -------------------------------------------------------------------------------------------------------------------------------

export interface Subnet {
  address: string;
  netmask: string;
}
const toInt = (a: string): number => ipv4Bytes(a).readUInt32BE(0);
/**
 * The source is inside the subnet of an active interface AND is a host address: the network address, the directed broadcast and the address of this very
 * machine are never a peer (N6). A /31 or /32 has no such reserved address. The check is by SUBNET, not by interface of arrival (one wildcard socket,
 * `rinfo` carries no interface): `planInterfaces` therefore refuses an active interface whose subnet overlaps a non-active one (N2).
 */
const onLink = (source: string, subnets: readonly Subnet[]): boolean => {
  let s: number;
  try {
    s = toInt(source);
  } catch {
    return false;
  }
  return subnets.some((n) => {
    const mask = toInt(n.netmask);
    const own = toInt(n.address);
    if (((s ^ own) & mask) >>> 0 !== 0) {
      return false;
    }
    if (s === own) {
      return false;
    }
    const hostBits = ~mask >>> 0;
    if (hostBits <= 1) {
      return true;
    }
    return s !== ((own & mask) >>> 0) && s !== (((own & mask) | hostBits) >>> 0);
  });
};

/** A source worth keeping a scan answer from: on-link (N6 included) and a usable destination (T-33). Used by the scan handler before it stores anything (N3). */
export function isUsableScanSource(source: string, localSubnets: readonly Subnet[]): boolean {
  return onLink(source, localSubnets) && destinationProblem(source) === undefined;
}

export type ReceiveOutcome =
  | { kind: 'dropped'; reason: string }
  | { kind: 'hint'; peerUuid: string; host: string; port: number }
  | { kind: 'skew'; peerUuid: string; minutes: number }
  | { kind: 'answer-query'; peerUuid: string; to: string; host: string; port: number }
  | { kind: 'reply'; to: string; payload: Buffer };

export interface ScanAnswerInfo {
  port: number;
  name: string;
  keyIdPrefix: string;
}

export interface DiscoveryReceiverOptions {
  selfUuid: string;
  /** Trusted, non-revoked peers, read at every datagram. */
  peers: () => DiscoveryPeer[];
  localSubnets: () => readonly Subnet[];
  now: () => number;
  /** What to tell a scan, or undefined when discovery is not active (a scan then gets nothing). */
  scanAnswer: () => ScanAnswerInfo | undefined;
  /**
   * The subnets a scan may come from (use B, #399): the scan interfaces of `planScanInterfaces`, a SUBSET of `localSubnets` (never Public). A scan from anywhere else is dropped: the answer to a scan
   * is given only inside an open introduction window, on networks classified private. Empty: no scan is answered. Announces and queries (use A) are not concerned.
   */
  scanSubnets: () => readonly Subnet[];
  random?: Random;
}

export interface DiscoveryReceiver {
  handle(datagram: Buffer, source: string): ReceiveOutcome;
  /** Datagrams dropped so far (for the once-a-minute log line). */
  drops(): number;
  /** Sizes of the bounded tables (tests, and the proof they stay bounded). */
  tableSizes(): { sources: number; scanAnswers: number; queryAnswers: number };
}

class Bucket {
  private tokens: number;
  private at: number;
  constructor(
    private readonly perSecond: number,
    now: number,
  ) {
    this.tokens = perSecond;
    this.at = now;
  }
  take(now: number): boolean {
    this.tokens = Math.min(this.perSecond, this.tokens + ((now - this.at) / 1000) * this.perSecond);
    this.at = now;
    if (this.tokens < 1) {
      return false;
    }
    this.tokens -= 1;
    return true;
  }
}

export function createDiscoveryReceiver(options: DiscoveryReceiverOptions): DiscoveryReceiver {
  let drops = 0;
  const global = new Bucket(GLOBAL_PER_SECOND, options.now());
  const perSource = new Map<string, Bucket>();
  const seen = new Set<string>();
  const lastScanAnswer = new Map<string, number>();
  const lastQueryAnswer = new Map<string, number>();
  const drop = (reason: string): ReceiveOutcome => {
    drops++;
    return { kind: 'dropped', reason };
  };
  // Bounded tables: the oldest entry goes first (a Map keeps insertion order), never a wholesale clear that would reset every limit.
  const remember = <V>(map: Map<string, V>, key: string, value: V): void => {
    map.delete(key);
    map.set(key, value);
    while (map.size > MAX_TABLE) map.delete(map.keys().next().value as string);
  };
  return {
    drops: () => drops,
    tableSizes: () => ({ sources: perSource.size, scanAnswers: lastScanAnswer.size, queryAnswers: lastQueryAnswer.size }),
    handle(buf, source) {
      const now = options.now();
      // Cheapest checks first, and nothing spends a rate token before it passed them: an off-link or malformed flood must not drain the buckets of real peers.
      if (buf.length > MAX_DATAGRAM_BYTES) {
        return drop(`datagram of ${buf.length} bytes`);
      }
      if (!onLink(source, options.localSubnets())) {
        return drop(`source ${source} is not on-link (not inside a subnet of an active interface)`);
      }
      if (buf.length < HEADER_BYTES || !buf.subarray(0, 4).equals(MAGIC)) {
        return drop('bad magic or too short');
      }
      // The per-source bucket first (N4): a source that floods is stopped by its own bucket and spends nothing of the global one, which real announces share.
      let bucket = perSource.get(source);
      if (bucket === undefined) {
        bucket = new Bucket(SOURCE_PER_SECOND, now);
        remember(perSource, source, bucket);
      }
      if (!bucket.take(now)) {
        return drop(`rate limit (source ${source})`);
      }
      if (!global.take(now)) {
        return drop('rate limit (all sources)');
      }
      const decoded = decodeDatagram(buf);
      if (!decoded.ok) {
        return drop(decoded.problem);
      }
      const d = decoded.datagram;
      if (d.type === 'scan-answer') {
        return drop('a scan answer is for the CLI scan, not for a daemon');
      }
      if (d.type === 'scan') {
        const info = options.scanAnswer();
        if (info === undefined) {
          return drop('discovery is not active');
        }
        if (!onLink(source, options.scanSubnets())) {
          return drop(`scan from ${source}: the join scan is answered only while an introduction window is open and only on a private network of this machine`);
        }
        const last = lastScanAnswer.get(source);
        if (last !== undefined && now - last < SCAN_ANSWER_GAP_MS) {
          return drop(`scan from ${source} answered less than 2 s ago`);
        }
        remember(lastScanAnswer, source, now);
        return { kind: 'reply', to: source, payload: encodeScanAnswer({ nonce: d.nonce, ...info }) };
      }
      if (d.address !== source) {
        return drop(`the address in the datagram (${d.address}) is not its source (${source})`);
      }
      const nonceKey = d.nonce.toString('hex');
      if (seen.has(nonceKey)) {
        return drop('replay: nonce already seen');
      }
      const mine = options.selfUuid;
      let sender: DiscoveryPeer | undefined;
      for (const peer of options.peers()) {
        const expected = discoveryTag({ pairSecret: peer.pairSecret, type: d.type, senderUuid: peer.uuid, recipientUuid: mine, window: d.window, nonce: d.nonce, address: d.address, port: d.port });
        if (d.tags.some((t) => timingSafeEqual(t, expected))) {
          sender = peer;
          break;
        }
      }
      if (sender === undefined) {
        return drop('no tag verifies for a trusted peer');
      }
      const minutes = d.window - windowOf(now);
      if (Math.abs(minutes) > 1) {
        return { kind: 'skew', peerUuid: sender.uuid, minutes };
      }
      seen.add(nonceKey);
      if (seen.size > NONCE_CACHE) {
        seen.delete(seen.values().next().value as string);
      }
      if (d.type === 'query') {
        const last = lastQueryAnswer.get(source);
        if (last !== undefined && now - last < QUERY_ANSWER_GAP_MS) {
          return drop(`query from ${source} answered less than 10 s ago`);
        }
        remember(lastQueryAnswer, source, now);
        return { kind: 'answer-query', peerUuid: sender.uuid, to: source, host: d.address, port: d.port };
      }
      return { kind: 'hint', peerUuid: sender.uuid, host: d.address, port: d.port };
    },
  };
}

// ---- hints (use A) ------------------------------------------------------------------------------------------------------------------------------

export interface Hint {
  host: string;
  port: number;
  seenAt: number;
}

/** At most 4 addresses per peer, 10 minutes of life, destination rules of T-33. A hint never replaces a signed record. */
export class HintTable {
  private readonly byPeer = new Map<string, Hint[]>();

  record(peerUuid: string, host: string, port: number, nowMs: number): void {
    const problem = destinationProblem(host);
    if (problem !== undefined) {
      throw new Error(`refused a discovered address: ${problem}`);
    }
    const kept = (this.byPeer.get(peerUuid) ?? []).filter((h) => !(h.host === host && h.port === port));
    kept.unshift({ host, port, seenAt: nowMs });
    this.byPeer.set(peerUuid, kept.slice(0, HINTS_PER_PEER));
  }

  /** Newest first, only those heard in the last 10 minutes. */
  get(peerUuid: string, nowMs: number): Hint[] {
    return (this.byPeer.get(peerUuid) ?? []).filter((h) => nowMs - h.seenAt <= HINT_LIFE_MS);
  }

  /** Peers heard in the last 10 minutes. */
  heard(nowMs: number): string[] {
    return [...this.byPeer.keys()].filter((uuid) => this.get(uuid, nowMs).length > 0);
  }
}

// ---- the scan list (use B) ----------------------------------------------------------------------------------------------------------------------

/** The ONE short form of a key id shown to a person, by the `join` list and by `admin invite`: 8 hex characters, uppercase, two groups of 4. Information only, never typed. */
export function formatKeyFingerprint(keyId: string): string {
  if (!/^[0-9a-fA-F]{8,}$/.test(keyId)) {
    throw new Error(`a key fingerprint needs at least 8 hexadecimal characters, got ${JSON.stringify(keyId.slice(0, 20))}`);
  }
  const head = keyId.slice(0, 8).toUpperCase();
  return `${head.slice(0, 4)}-${head.slice(4)}`;
}

/**
 * The FULL fingerprint of the key a host presents in TLS (decision #396), compared by a human before the PIN is typed: the whole key id (SHA-256 of the raw key, first 16 bytes = 32 hex characters = 128 bits),
 * uppercase, 8 groups of 4. Not the 8-character form of the scan list: 32 bits can be ground in minutes by a host that wants to look like the admin machine; 64 bits is a long grind against a key that never changes;
 * 128 bits needs no argument at all, and 8 groups of 4 is as long as a person is willing to compare. Anything that is not exactly the 32 hex characters of a key id is refused.
 */
export function formatFullKeyFingerprint(keyId: string): string {
  if (!/^[0-9a-fA-F]{32}$/.test(keyId)) {
    throw new Error(`a full key fingerprint needs the 32 hexadecimal characters of a key id, got ${JSON.stringify(keyId.slice(0, 40))}`);
  }
  return keyId.toUpperCase().match(/.{4}/g)!.join('-');
}

export interface Candidate {
  name: string;
  host: string;
  port: number;
  /** `ABCD-EF01`, as announced and NOT verified: shown for information only (see `formatKeyFingerprint`). */
  fingerprint: string;
}

const MAX_PER_SOURCE = 2;

/**
 * Keeps the answers to THIS scan (same nonce) that come from an on-link source with a usable address (destination rules of T-33), one per `ip:port`.
 * Caps: 2 per source IP, 16 shown by name (no per-range cap: a real LAN holds every machine in one /24; a host spoofing 8 on-link addresses can still fill the list, accepted, `--via` remains). The FIRST answer of every source is placed before
 * the second answer of any source, in order of arrival. `omitted` counts the valid answers that did not fit, so the caller can say "N more answered"
 * instead of cutting silently.
 */
export function collectCandidates(nonce: Buffer, answers: { from: string; answer: ScanAnswerDatagram }[], localSubnets: readonly Subnet[]): { candidates: Candidate[]; omitted: number } {
  const byAddress = new Map<string, Candidate>();
  const valid: { from: string; answer: ScanAnswerDatagram; key: string }[] = [];
  const seenKeys = new Set<string>();
  for (const { from, answer } of answers) {
    if (!answer.nonce.equals(nonce) || !isUsableScanSource(from, localSubnets)) {
      continue;
    }
    const key = `${from}:${answer.port}`;
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    valid.push({ from, answer, key });
  }
  const perSource = new Map<string, number>();
  for (const pass of [0, 1]) {
    for (const { from, answer, key } of valid) {
      if (byAddress.has(key) || (perSource.get(from) ?? 0) !== pass) {
        continue;
      }
      if (byAddress.size >= MAX_CANDIDATES) {
        continue;
      }
      perSource.set(from, pass + 1);
      byAddress.set(key, { name: answer.name, host: from, port: answer.port, fingerprint: formatKeyFingerprint(answer.keyIdPrefix) });
    }
  }
  return { candidates: [...byAddress.values()].sort((x, y) => x.name.localeCompare(y.name) || x.host.localeCompare(y.host)), omitted: valid.length - byAddress.size };
}

// ---- which interfaces are active ----------------------------------------------------------------------------------------------------------------

export type DiscoveryMode = 'auto' | 'on' | 'off';

export interface NetworkInterfaceLike {
  address: string;
  netmask: string;
  family: string | number;
  internal: boolean;
  mac?: string;
}
export type NetworkInterfacesShape = Record<string, NetworkInterfaceLike[] | undefined>;

/** Windows `Get-NetConnectionProfile` read: by InterfaceAlias, 0 Public, 1 Private, 2 DomainAuthenticated. */
export type CategoryRead = { kind: 'known'; byAlias: Map<string, number> } | { kind: 'unknown'; cause: string } | { kind: 'undetectable' };

export interface PlannedInterface {
  name: string;
  address: string;
  netmask: string;
}
export interface SkippedInterface {
  name: string;
  address: string;
  netmask?: string;
  reason: string;
  /** Not worth telling a person (a virtual adapter, a link-local address, discovery off): left out of `scanPublicNote`. */
  quiet?: boolean;
}
export interface InterfacePlan {
  active: PlannedInterface[];
  skipped: SkippedInterface[];
}

// The same name heuristic as the address ordering of the daemon (addressDiscovery.ts), plus the 'tailscale' and 'wg' VPN adapters.
const VIRTUAL_NAME = /^(docker|veth|br-|virbr|vmnet|vboxnet|vethernet|lxc|lxd|cni|flannel|cali|kube|podman|tun|tap|utun|wg|zt|tailscale|ham|hyper-v)/i;

// Hypervisor and container MAC prefixes (OUI), a SECOND signal next to the name: an adapter renamed to "Ethernet 2" is still caught. Still a heuristic, not a proof
// (a physical card can be bridged, a VM can use another prefix): the printed list names every interface used so that a person can see a wrong one.
const VIRTUAL_MAC = /^(00:15:5d|00:50:56|00:0c:29|00:05:69|08:00:27|02:42):/i;

export function planInterfaces(o: { mode: DiscoveryMode; platform: NodeJS.Platform; interfaces: NetworkInterfacesShape; categories: CategoryRead; windowOpen: boolean }): InterfacePlan {
  const plan: InterfacePlan = { active: [], skipped: [] };
  for (const [name, infos] of Object.entries(o.interfaces)) {
    for (const info of infos ?? []) {
      if (info.internal || (info.family !== 'IPv4' && info.family !== 4)) {
        continue;
      }
      const skip = (reason: string): void => void plan.skipped.push({ name, address: info.address, netmask: info.netmask, reason });
      if (o.mode === 'off') {
        skip('discovery is off (machine discovery enable turns it on)');
        continue;
      }
      if (info.address.startsWith('169.254.')) {
        skip('link-local address (no network)');
        continue;
      }
      if (VIRTUAL_NAME.test(name)) {
        skip('virtual or VPN adapter (decided by the interface name)');
        continue;
      }
      if (info.mac !== undefined && VIRTUAL_MAC.test(info.mac)) {
        skip('virtual adapter (decided by its MAC prefix: Hyper-V, VMware, VirtualBox or Docker)');
        continue;
      }
      const activate = (): void => void plan.active.push({ name, address: info.address, netmask: info.netmask });
      if (o.windowOpen || o.mode === 'on') {
        activate();
        continue;
      }
      if (o.platform !== 'win32') {
        skip('category: not detectable on this OS; active only while an introduction window is open or after machine discovery enable');
        continue;
      }
      if (o.categories.kind === 'unknown') {
        skip(`category unknown: ${o.categories.cause}`);
      } else if (o.categories.kind === 'undetectable') {
        skip('category unknown: not detectable');
      } else {
        const category = o.categories.byAlias.get(name);
        if (category === undefined) {
          skip('category unknown: no profile for this interface');
        } else if (category === 1 || category === 2) {
          activate();
        } else {
          skip(`category ${category === 0 ? 'Public' : category}: set the network to Private in the Windows settings, or run machine discovery enable`);
        }
      }
    }
  }
  if (o.mode !== 'off') {
    refuseOverlaps(plan);
  }
  return plan;
}

const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/;

/**
 * The interfaces on which a `machine join` scan (use B) is answered (#399, D-discovery-join-invite-only): ONLY while an introduction window is open, NEVER on an interface
 * classified Public. Windows: the category must be read and be Private or Domain (an unreadable category is not "private"). macOS and Linux have no such category: only RFC 1918
 * addresses qualify. Virtual adapters and link-local addresses never do. Even `mode on` does not widen it: the person who chose it chose discovery between enrolled peers (use A), not
 * to answer strangers on a public network. A scan interface whose subnet overlaps a skipped one is refused (the gate is the source address, not the interface of arrival).
 */
export function planScanInterfaces(o: { mode: DiscoveryMode; platform: NodeJS.Platform; interfaces: NetworkInterfacesShape; categories: CategoryRead; windowOpen: boolean }): InterfacePlan {
  const plan: InterfacePlan = { active: [], skipped: [] };
  if (o.mode === 'off' || !o.windowOpen) {
    return plan;
  }
  const via = ': on the new machine use `machine join --via <address>`';
  for (const [name, infos] of Object.entries(o.interfaces)) {
    for (const info of infos ?? []) {
      if (info.internal || (info.family !== 'IPv4' && info.family !== 4)) {
        continue;
      }
      const skip = (reason: string, quiet = false): void => void plan.skipped.push({ name, address: info.address, netmask: info.netmask, reason, ...(quiet ? { quiet: true } : {}) });
      if (info.address.startsWith('169.254.')) {
        skip('link-local address (no network)', true);
      } else if (VIRTUAL_NAME.test(name)) {
        skip('virtual or VPN adapter (decided by the interface name)', true);
      } else if (info.mac !== undefined && VIRTUAL_MAC.test(info.mac)) {
        skip('virtual adapter (decided by its MAC prefix: Hyper-V, VMware, VirtualBox or Docker)', true);
      } else if (o.platform === 'win32') {
        if (o.categories.kind === 'unknown') {
          skip(`category unknown: ${o.categories.cause}${via}`);
        } else if (o.categories.kind === 'undetectable') {
          skip(`category unknown: not detectable${via}`);
        } else {
          const category = o.categories.byAlias.get(name);
          if (category === undefined) {
            skip(`category unknown: no profile for this interface${via}`);
          } else if (category === 1 || category === 2) {
            plan.active.push({ name, address: info.address, netmask: info.netmask });
          } else {
            skip(`category ${category === 0 ? 'Public' : category}: the join scan is never answered there${via}`);
          }
        }
      } else if (PRIVATE_V4.test(info.address)) {
        plan.active.push({ name, address: info.address, netmask: info.netmask });
      } else {
        skip(`not a private address (RFC 1918): the category of this network cannot be read on this OS, so the join scan is not answered there${via}`);
      }
    }
  }
  refuseOverlaps(plan);
  return plan;
}

/** What `machine admin invite` says when a real network of this machine is not scanned: which one, and what to do instead. Undefined: nothing worth saying. */
export function scanPublicNote(plan: InterfacePlan): string | undefined {
  const named = plan.skipped.filter((k) => k.quiet !== true);
  if (named.length === 0) {
    return undefined;
  }
  return `public network: this machine does not answer the join scan on ${named.map((k) => `${k.name} (${k.address}: ${k.reason.startsWith('its subnet') ? 'its subnet overlaps a network that is not scanned' : k.reason.replace(/: on the new machine use .*$/, '')})`).join('; ')}: on the new machine run \`machine join --via <address>\` with the address printed here`;
}

const prefixLength = (mask: string): number => toInt(mask).toString(2).replace(/0/g, '').length;
const networkOf = (address: string, mask: string): string => [...ipv4Bytes(address)].map((b, i) => b & (ipv4Bytes(mask)[i] as number)).join('.');

/**
 * N2: the one wildcard socket gates answers by the SOURCE SUBNET of the active interfaces, not by the interface of arrival. An active interface whose subnet
 * overlaps the subnet of an interface that is NOT active (Public Wi-Fi, a VPN, a virtual adapter) would answer hosts of that other network: it is skipped
 * instead, with the reason. Two active interfaces on one subnet are the same trust level and stay.
 */
function refuseOverlaps(plan: InterfacePlan): void {
  const kept: PlannedInterface[] = [];
  for (const a of plan.active) {
    const other = plan.skipped.find((k) => k.netmask !== undefined && ((toInt(a.address) ^ toInt(k.address)) & toInt(a.netmask) & toInt(k.netmask)) >>> 0 === 0);
    if (other === undefined || other.netmask === undefined) {
      kept.push(a);
      continue;
    }
    const mine = `${networkOf(a.address, a.netmask)}/${prefixLength(a.netmask)}`;
    plan.skipped.push({
      name: a.name,
      address: a.address,
      netmask: a.netmask,
      reason: `its subnet ${mine} overlaps the subnet ${networkOf(other.address, other.netmask)}/${prefixLength(other.netmask)} of "${other.name}" (${other.address}), which is not active (${other.reason}): datagrams are told apart by their source address, not by the interface they arrive on, so a host of "${other.name}" would be answered. Fix: give the two networks different subnets, set "${other.name}" to Private, or run machine discovery enable to accept it`,
    });
  }
  plan.active = kept;
}

/** The JSON of `Get-NetConnectionProfile | Select InterfaceAlias,NetworkCategory | ConvertTo-Json -Compress`: one object, an array, or nothing. Loud on anything else. */
export function parseConnectionProfiles(text: string): Map<string, number> {
  const out = new Map<string, number>();
  if (text.trim() === '') {
    return out;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error(`the output of Get-NetConnectionProfile is not JSON (${(e as Error).message}): the network category cannot be read`);
  }
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
    const record = item as { InterfaceAlias?: unknown; NetworkCategory?: unknown } | null;
    if (typeof record?.InterfaceAlias !== 'string') {
      throw new Error('Get-NetConnectionProfile: an entry has no string InterfaceAlias');
    }
    if (typeof record.NetworkCategory !== 'number') {
      throw new Error(`Get-NetConnectionProfile: ${JSON.stringify(record.InterfaceAlias)} has no numeric NetworkCategory`);
    }
    out.set(record.InterfaceAlias, record.NetworkCategory);
  }
  return out;
}

// ---- the status line ----------------------------------------------------------------------------------------------------------------------------

export interface DiscoveryStatusInput {
  mode: DiscoveryMode;
  platform: NodeJS.Platform;
  active: { name: string; address: string }[];
  skipped: { name: string; reason: string }[];
  windowOpen: boolean;
  port: number;
  bindError: string | undefined;
  heard: number;
  peers: number;
  /** Peers that answer on TCP yet were never heard on discovery. */
  reachableButSilent: string[];
}

/** One line, the same words in `machine status`, `--json` and the daemon log. */
export function discoveryStatusLine(s: DiscoveryStatusInput): string {
  if (s.mode === 'off') {
    return 'discovery: off (enable it: machine discovery enable)';
  }
  if (s.active.length === 0) {
    const why = s.platform === 'win32' ? `no Private or Domain network${s.skipped.length > 0 ? `: ${s.skipped.map((k) => `${k.name} ${k.reason}`).join('; ')}` : ''}` : 'only while an introduction window is open';
    return `discovery: ${s.mode}, nothing active (${why}; machine discovery enable to force it)`;
  }
  if (s.bindError !== undefined) {
    return `discovery: ACTIVE BUT NOT LISTENING: ${s.bindError} (free UDP port ${s.port}, or run machine discovery disable)`;
  }
  const where = s.active.map((a) => `${a.address} (${a.name})`).join(', ');
  let line = `discovery: ${s.mode}, UDP ${s.port} on ${where}`;
  if (s.peers === 0) {
    line += '; no peer enrolled yet';
  } else if (s.heard === 0) {
    line += `; nobody heard in 10 min (cannot tell nobody announces from a firewall dropping inbound UDP ${s.port} or Wi-Fi client isolation)`;
    for (const name of s.reachableButSilent) line += `; ${name}: reachable by TCP but silent on discovery: inactive on that machine, or UDP ${s.port} blocked on one side`;
  } else {
    line += `; heard ${s.heard} of ${s.peers} peers in the last 10 min`;
  }
  if (s.windowOpen) {
    line += '; introduction window open: every interface is active until it closes';
  }
  return line;
}

/** The directed broadcast address of `address` in `netmask` (255.255.255.0 on 192.168.1.20 gives 192.168.1.255). */
export function broadcastOf(address: string, netmask: string): string {
  const a = ipv4Bytes(address);
  const m = ipv4Bytes(netmask);
  return [0, 1, 2, 3].map((i) => (a[i] as number) | (~(m[i] as number) & 255)).join('.');
}
