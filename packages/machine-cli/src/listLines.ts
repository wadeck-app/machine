import type { AddressEntry, PolicyMode } from '@wadeck-app/machine-core';
import { relativeText } from './humanTime.js';
import type { DialPresence, PeerRelayInfo } from './listPresence.js';
import { describeAddress } from './peerAddresses.js';

// The words of `machine list`: ONE line per machine, `name (uuid prefix)  [aliases]  address  state`. The relay is never named: it is one
// source of the address and of the presence among others (a pinned address, the remembered one, the dial of the daemon). A machine with
// no address at all says `unknown address`, and ONE Fix line after the list tells what to do. Facts for the log (record problems,
// revocation versions) never reach these lines.

export interface ListPeerRow {
  name: string;
  uuid: string;
  aliases: string[];
  /** What the relay or the remembered records say (`machine list --json` field `relay`). */
  relay?: PeerRelayInfo | undefined;
  /** What the dial of the daemon says, where the relay said nothing. */
  presence?: DialPresence | undefined;
  /** The addresses pinned by `machine peer connect --address`: they win. */
  pinned?: AddressEntry[] | undefined;
}

const head = (m: { name: string; uuid: string; aliases: string[] }): string => `${m.name} (${m.uuid.slice(0, 8)})${m.aliases.length > 0 ? `  aliases: ${m.aliases.join(', ')}` : ''}`;

/** This machine: the mark and its policy mode. */
export const listSelfLine = (self: { name: string; uuid: string; aliases: string[] }, policyMode: PolicyMode): string => `${head(self)}  this machine, policy ${policyMode}`;

/** The address to show: the pinned one, else the first of the relay record or of the remembered ones; `(+n)` when more are known. Undefined: none. */
function addressText(row: ListPeerRow): string | undefined {
  const all = row.pinned !== undefined && row.pinned.length > 0 ? row.pinned : (row.relay?.addresses ?? []);
  const first = all[0];
  if (first === undefined) return undefined;
  return `${describeAddress(first)}${all.length > 1 ? ` (+${all.length - 1})` : ''}`;
}

/** `online`, `offline, last contact 2 h ago`, or nothing when nobody said. The relay is preferred when it answered (same rule as derivePresence). */
function stateText(row: ListPeerRow, now: number): string | undefined {
  const contact = (at: number | null | undefined): string => (typeof at === 'number' ? `, last contact ${relativeText(at, now)}` : '');
  const relay = row.relay;
  if (relay?.source === 'relay' && relay.online !== undefined) return relay.online ? 'online' : `offline${contact(relay.lastSeen)}`;
  if (row.presence !== undefined) return row.presence.online ? 'online' : `offline${contact(row.presence.lastSeenAt)}`;
  return undefined;
}

export function listPeerLine(row: ListPeerRow, now: number): string {
  const state = stateText(row, now);
  return [head(row), addressText(row) ?? 'unknown address', ...(state === undefined ? [] : [state])].join('  ');
}

/** The one Fix line after the list, only when a machine has no address at all. */
export function unknownAddressFix(names: string[]): string | undefined {
  if (names.length === 0) return undefined;
  const one = names.length === 1;
  return `Fix: no address for ${names.join(', ')}: run \`machine startup enable\` on ${one ? 'it' : 'each'} (its daemon then shares its address), or \`machine peer connect ${one ? (names[0] as string) : '<machine>'} --address <host:port>\``;
}
