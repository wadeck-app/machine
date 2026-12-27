import { ConnectionsError, listNetworks, readActiveNetwork, readConnections } from './connectionsStore.js';

// MACH-197: which OTHER named networks pin an address for each peer. `machine list` uses it for a machine that has no address on the active network: it is not offline,
// it is on another network. Read only; a network file that cannot be read is skipped (`machine network list` reports it).

export interface OtherNetworkPins {
  active: string;
  /** peer uuid -> the other networks that pin at least one address for it, in listing order. */
  byPeer: Map<string, string[]>;
}

export function otherNetworkPins(configDir: string): OtherNetworkPins | undefined {
  let active: string;
  try {
    active = readActiveNetwork(configDir);
  } catch (e) {
    if (e instanceof ConnectionsError) {
      return undefined;
    }
    throw e;
  }
  const byPeer = new Map<string, string[]>();
  for (const network of listNetworks(configDir)) {
    if (network === active) {
      continue;
    }
    try {
      for (const [uuid, c] of Object.entries(readConnections(configDir, network).peers)) {
        if ((c.addresses ?? []).length > 0) {
          byPeer.set(uuid, [...(byPeer.get(uuid) ?? []), network]);
        }
      }
    } catch (e) {
      if (!(e instanceof ConnectionsError)) {
        throw e;
      }
    }
  }
  return { active, byPeer };
}
