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
  /** The other networks that pin an address for this machine (MACH-197): only read when it has no address on the active one. */
  otherNetworks?: string[] | undefined;
}

const head = (m: { name: string; uuid: string; aliases: string[] }): string => `${m.name} (${m.uuid.slice(0, 8)})${m.aliases.length > 0 ? `  aliases: ${m.aliases.join(', ')}` : ''}`;

/** This machine: the mark and its policy mode. */
export const listSelfLine = (self: { name: string; uuid: string; aliases: string[] }, policyMode: PolicyMode): string => `${head(self)}  this machine, policy ${policyMode}`;

/** The address to show: the pinned one, else the first of the relay record or of the remembered ones; `(+n)` when more are known. Undefined: none. */
function addressText(row: ListPeerRow): string | undefined {
  const all = row.pinned !== undefined && row.pinned.length > 0 ? row.pinned : (row.relay?.addresses ?? []);
  const first = all[0];
  if (first === undefined) {
    return undefined;
  }
  return `${describeAddress(first)}${all.length > 1 ? ` (+${all.length - 1})` : ''}`;
}

/** `online`, `offline, last contact 2 h ago`, or nothing when nobody said. The relay is preferred when it answered (same rule as derivePresence). */
function stateText(row: ListPeerRow, now: number): string | undefined {
  const contact = (at: number | null | undefined): string => (typeof at === 'number' ? `, last contact ${relativeText(at, now)}` : '');
  const relay = row.relay;
  if (relay?.source === 'relay' && relay.online !== undefined) {
    return relay.online ? 'online' : `offline${contact(relay.lastSeen)}`;
  }
  if (row.presence !== undefined) {
    return row.presence.online ? 'online' : `offline${contact(row.presence.lastSeenAt)}`;
  }
  return undefined;
}

export function listPeerLine(row: ListPeerRow, now: number): string {
  // No address on the active network, but another network pins one: it is not offline or unknown, it is elsewhere (its state would be a guess).
  if (addressText(row) === undefined && (row.otherNetworks?.length ?? 0) > 0) {
    return [head(row), `not on this network (pinned in: ${(row.otherNetworks as string[]).join(', ')})`].join('  ');
  }
  const state = stateText(row, now);
  return [head(row), addressText(row) ?? 'unknown address', ...(state === undefined ? [] : [state])].join('  ');
}

/** The one Fix line after the list, only when a machine has no address at all. */
export function unknownAddressFix(names: string[]): string | undefined {
  if (names.length === 0) {
    return undefined;
  }
  const one = names.length === 1;
  return `Fix: no address for ${names.join(', ')}: run \`machine startup enable\` on ${one ? 'it' : 'each'} (its daemon then shares its address), or \`machine peer connect ${one ? (names[0] as string) : '<machine>'} --address <host:port>\``;
}

/** The Fix line for machines pinned only in another network: switch to it, or pin the machine on the active one. */
export function notOnNetworkFix(active: string, rows: Array<{ name: string; networks: string[] }>): string | undefined {
  const [first, ...more] = rows;
  if (first === undefined) {
    return undefined;
  }
  if (more.length === 0) {
    const only = first.networks.length === 1 ? first.networks[0] : undefined;
    return `Fix: ${first.name} is not on the active network "${active}": switch with \`machine network use ${only ?? '<name>'}\`, or pin it here with \`machine peer connect ${first.name} --address <host:port>\``;
  }
  const who = rows.map((r) => `${r.name} (pinned in: ${r.networks.join(', ')})`).join(', ');
  return `Fix: ${who} are not on the active network "${active}": switch with \`machine network use <name>\`, or pin them here with \`machine peer connect <machine> --address <host:port>\``;
}
