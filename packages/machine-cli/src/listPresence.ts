import type { AddressEntry, Reachable } from '@wadeck-app/machine-core';
import type { ListAnswer } from './commands.js';
import { whenText } from './humanTime.js';
import { loadNetwork } from './network.js';
import { PeerAddressError, describeAddress, lookupPeerPresence, readPeerRecords, type PeerPresence, type PeerRef, type UseOptions } from './peerAddresses.js';
import { RelayError, createRelayClient, type RelayClient } from './relayClient.js';
import { readRelayConfig } from './relayStore.js';

// What `machine list` adds when this machine has a relay: for each peer the last known addresses and whether the relay says it is online.
// A relay that cannot be reached or a peer record that does not verify is a visible warning, never an error of `list`.

/** The `relay` field of a peer in `machine list --json`. */
export interface PeerRelayInfo {
  source: PeerPresence['source'];
  addresses: AddressEntry[];
  seq?: number;
  /** What the relay says (informational: the relay can lag or lie). */
  online?: boolean;
  lastSeen?: number | null;
  problem?: string;
  /** The addresses are the remembered ones because no relay is configured on this machine (relay-free.md section 4). */
  noRelay?: true;
}

/** Presence derived by dialling (relay-free.md section 10, role 6): the relay is not asked, the peer was reached or not by an authenticated handshake just now. */
export interface DialPresence {
  online: boolean;
  by: 'dial';
  /** Epoch seconds of the handshake attempt. */
  checkedAt: number;
  /** Handshake duration (online only). */
  ms?: number;
  /** Last direct contact (offline only, when there was one). */
  lastSeenAt?: number;
  /** Why the handshake failed (offline only). */
  cause?: string;
}

/**
 * What the probe of the daemon says, as a presence, ONLY where the relay said nothing (no relay, a relay that failed, a peer the relay has no presence for): the relay stays preferred
 * when it answered. Nothing probed yet gives nothing (never an invented state).
 */
export function derivePresence(relay: PeerRelayInfo | undefined, reach: Reachable | undefined, _now: number): DialPresence | undefined {
  if (relay?.source === 'relay' && relay.online !== undefined) return undefined;
  if (reach === undefined || reach.state === 'unknown') return undefined;
  if (reach.state === 'direct') return { online: true, by: 'dial', checkedAt: reach.checkedAt, ms: reach.ms };
  return { online: false, by: 'dial', checkedAt: reach.checkedAt, ...(reach.lastSeenAt !== undefined ? { lastSeenAt: reach.lastSeenAt } : {}), ...(reach.cause !== undefined ? { cause: reach.cause } : {}) };
}

function ageText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s <= 120) return `${s} s`;
  if (s < 2 * 3600) return `${Math.round(s / 60)} min`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86_400)} days`;
}

export interface ListWithRelay extends Omit<ListAnswer, 'peers'> {
  peers: Array<ListAnswer['peers'][number] & { relay?: PeerRelayInfo }>;
  /** One line: why the relay information is missing or partial. Absent when everything worked. */
  relayWarning?: string;
}

const info = (p: PeerPresence): PeerRelayInfo => ({
  source: p.source,
  addresses: p.addresses,
  ...(p.seq !== undefined ? { seq: p.seq } : {}),
  ...(p.online !== undefined ? { online: p.online } : {}),
  ...(p.lastSeen !== undefined ? { lastSeen: p.lastSeen } : {}),
  ...(p.problem !== undefined ? { problem: p.problem } : {}),
});

/** No relay configured: the addresses remembered from earlier verified records, no presence (it comes from the relay). Nothing remembered: the answer as it is. */
function withRememberedOnly(configDir: string, answer: ListAnswer): ListWithRelay {
  let remembered: ReturnType<typeof readPeerRecords>;
  try {
    remembered = readPeerRecords(configDir);
  } catch (e) {
    return { ...answer, relayWarning: `the remembered addresses are not shown: ${(e as Error).message}` };
  }
  return {
    ...answer,
    peers: answer.peers.map((p) => {
      const known = remembered[p.uuid];
      return known === undefined ? p : { ...p, relay: { source: 'last-known' as const, addresses: known.addresses, seq: known.seq, noRelay: true as const } };
    }),
  };
}

/** Adds the relay view to the answer of the daemon. Never throws: every problem becomes `relayWarning` or a `problem` on one peer. */
export async function addRelayView(configDir: string, answer: ListAnswer, now: number, injected?: RelayClient, options: UseOptions = {}): Promise<ListWithRelay> {
  if (answer.peers.length === 0) return answer;
  let client: RelayClient;
  try {
    const config = readRelayConfig(configDir);
    if (config === undefined) return withRememberedOnly(configDir, answer);
    client = injected ?? createRelayClient({ baseUrl: config.relayUrl, token: config.token });
  } catch (e) {
    return { ...answer, relayWarning: `the relay information is not shown: ${(e as Error).message}` };
  }
  const network = loadNetwork(configDir, now);
  const refs: PeerRef[] = [];
  for (const p of answer.peers) {
    const found = network.directory.find(p.uuid);
    if (found) refs.push({ uuid: p.uuid, name: p.name, identityPublicKey: found.identityPublicKey });
  }
  let rows: PeerPresence[];
  let relayWarning: string | undefined;
  try {
    rows = await lookupPeerPresence(configDir, refs, client, now, options);
  } catch (e) {
    if (!(e instanceof RelayError) && !(e instanceof PeerAddressError)) throw e;
    relayWarning = `the relay could not be asked, the addresses shown are the last known ones: ${e.message}`;
    let remembered: ReturnType<typeof readPeerRecords> = {};
    try {
      remembered = readPeerRecords(configDir);
    } catch (inner) {
      relayWarning += ` ${(inner as Error).message}`;
    }
    rows = refs.map((ref): PeerPresence => {
      const known = remembered[ref.uuid];
      return known === undefined ? { uuid: ref.uuid, name: ref.name, addresses: [], source: 'none' } : { uuid: ref.uuid, name: ref.name, addresses: known.addresses, source: 'last-known', seq: known.seq };
    });
  }
  const byUuid = new Map(rows.map((r) => [r.uuid, r]));
  return {
    ...answer,
    peers: answer.peers.map((p) => {
      const row = byUuid.get(p.uuid);
      return row === undefined ? p : { ...p, relay: info(row) };
    }),
    ...(relayWarning !== undefined ? { relayWarning } : {}),
  };
}

/** The text of one peer under its line: what the relay says, or why it says nothing. */
export function relayLines(relay: PeerRelayInfo | undefined, nowSeconds: number, presence?: DialPresence): string[] {
  const dial = presence === undefined ? [] : [presenceLine(presence, nowSeconds)];
  if (relay === undefined) return dial;
  const addresses = relay.addresses.map(describeAddress).join(', ');
  const lines: string[] = [];
  if (relay.source === 'relay') {
    const presence = relay.online === undefined ? 'presence unknown' : relay.online ? 'online' : `offline${typeof relay.lastSeen === 'number' ? `, last seen ${whenText(relay.lastSeen, nowSeconds)}` : ''}`;
    lines.push(`  relay: ${presence}, ${addresses}`);
  } else if (relay.source === 'last-known') {
    lines.push(relay.noRelay === true ? `  remembered addresses (no relay is configured${presence === undefined ? ', presence unknown' : ''}, not confirmed now): ${addresses}` : `  relay: last known addresses (not confirmed now): ${addresses}`);
  }
  if (relay.problem !== undefined) lines.push(`  relay: ${relay.problem}`);
  return [...lines, ...dial];
}

function presenceLine(p: DialPresence, nowSeconds: number): string {
  const checked = `checked ${ageText(nowSeconds - p.checkedAt)} ago`;
  if (p.online) return `  presence: online (dialled, handshake ${p.ms ?? 0} ms, ${checked})`;
  const seen = p.lastSeenAt === undefined ? 'never seen directly' : `last seen ${ageText(nowSeconds - p.lastSeenAt)} ago`;
  return `  presence: offline (dialled, ${checked}, ${seen}${p.cause !== undefined ? `: ${p.cause}` : ''})`;
}
