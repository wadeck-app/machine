// The Networks page (MACH-197): what the named networks of this machine are, what a Switch does (said BEFORE the click) and what it did (said AFTER). Pure: the
// component asks `GET /networks` and POSTs `/networks/switch`; every sentence is built here so that it is tested. The types are the wire of the module
// (app-module-machine commons/routeContracts.ts, proved against the backend by routeContracts.test.ts); they are re-declared because this package does not import the module.

export interface NetworkPeerData {
  uuid: string;
  name: string;
  addresses: string[];
}

export interface NetworkData {
  name: string;
  file: string;
  active: boolean;
  exists: boolean;
  problem?: string;
  peers: NetworkPeerData[];
}

export interface PeerReachData {
  uuid: string;
  name: string;
  state: string;
  text: string;
  checkedAt?: number;
}

export interface NetworksData {
  active: string;
  networks: NetworkData[];
  reachability: { known: boolean; peers: PeerReachData[]; note?: string };
  commands: { copy: string; pin: string };
  now: number;
}

export interface SwitchData {
  ok: true;
  active: string;
  was: string;
  changed: boolean;
  switchedAt: number;
}

const RELAY_ADDRESS = 'the address the relay gives';

const quoted = (name: string): string => `"${name}"`;

/** The command that pins a peer in this network (the module's command with the name filled in). */
export const pinCommand = (commands: NetworksData['commands'], network: string): string => commands.pin.replace('<name>', network);

/**
 * What a click on Switch does, as sentences, said before the click. `target` is a network that is not the active one. A network whose file cannot be read gets no
 * Switch (the CLI would refuse to run on it): the one sentence says so.
 */
export function effectLines(data: NetworksData, target: NetworkData): string[] {
  if (target.problem !== undefined) {
    return [`No Switch to ${quoted(target.name)} until its file is fixed or deleted (see above): the CLI refuses to run on a network file it cannot read.`];
  }
  const current = data.networks.find((n) => n.name === data.active);
  const lines: string[] = [];
  if (target.peers.length === 0) {
    lines.push(`${quoted(target.name)} pins no address: from now on every machine is reached with ${RELAY_ADDRESS}.`);
  } else {
    const used = target.peers.map((p) => `${p.name} at ${p.addresses.join(', ')}`).join('; ');
    lines.push(`From now on this machine connects to ${used} (the addresses pinned in ${quoted(target.name)} win over ${RELAY_ADDRESS}).`);
  }
  const inTarget = new Set(target.peers.map((p) => p.uuid));
  for (const p of current?.peers ?? []) {
    if (inTarget.has(p.uuid)) {
      continue;
    }
    lines.push(`${p.name} is pinned only in ${quoted(data.active)} (${p.addresses.join(', ')}): it is reached with ${RELAY_ADDRESS}, until you pin it in ${quoted(target.name)}. Its pin stays in ${quoted(data.active)}.`);
  }
  lines.push('Takes effect at the next connection, with no restart. Nothing is deleted or copied: switch back at any time.');
  return lines;
}

/** A network with no pinned peer: it says so and gives the exact command that pins one (never a dead end). */
export function emptyNetworkLines(network: NetworkData, commands: NetworksData['commands']): string[] {
  return [`No peer is pinned in ${quoted(network.name)}: its machines are reached with ${RELAY_ADDRESS}.`, `Pin one: \`${pinCommand(commands, network.name)}\``];
}

/** The daemon checked this machine at or after the switch: its state was measured with the addresses of the new active network. */
export function checkedAfter(peer: PeerReachData, switchedAt: number): boolean {
  return peer.checkedAt !== undefined && peer.checkedAt >= switchedAt;
}

export interface ResultRow {
  uuid: string;
  name: string;
  /** The address used now: the pinned one of the active network, else the one of the relay. */
  via: string;
  /** The daemon's state once checked after the switch, else `pending`. */
  state: string;
  text: string;
  checked: boolean;
}

export interface ResultSummary {
  title: string;
  rows: ResultRow[];
  /** At least one machine has not been checked since the switch (the page reads again). */
  pending: boolean;
  /** Why there is no row (the daemon cannot say). */
  note?: string;
}

/** The result of a switch: the active network and, per machine, the address now used and the state the daemon measured after the switch. */
export function resultSummary(data: NetworksData, switchedAt: number): ResultSummary {
  const title = `Active network: ${data.active}`;
  if (!data.reachability.known) {
    return { title, rows: [], pending: false, ...(data.reachability.note === undefined ? {} : { note: data.reachability.note }) };
  }
  const active = data.networks.find((n) => n.name === data.active);
  const off = notOnNetwork(data);
  const rows = data.reachability.peers.map((p): ResultRow => {
    const pinned = active?.peers.find((x) => x.uuid === p.uuid)?.addresses;
    const via = pinned !== undefined && pinned.length > 0 ? pinned.join(', ') : RELAY_ADDRESS;
    const away = off.find((o) => o.uuid === p.uuid);
    if (away !== undefined) {
      return { uuid: p.uuid, name: p.name, via: `no address pinned in ${quoted(data.active)}`, state: p.state, text: away.text, checked: true };
    }
    const checked = checkedAfter(p, switchedAt);
    return { uuid: p.uuid, name: p.name, via, state: checked ? p.state : 'pending', text: checked ? p.text : 'waiting for the daemon to check again', checked };
  });
  return { title, rows, pending: rows.some((r) => !r.checked) };
}

export interface OffNetworkPeer {
  uuid: string;
  name: string;
  pinnedIn: string[];
  text: string;
  /** What to do, as a sentence that ends with a colon: the command follows. */
  fix: string;
  command: string;
}

/**
 * The machines this machine knows (the daemon's list) that have no pinned address in the ACTIVE network, are pinned in another one and are not reachable now: they are
 * elsewhere, not offline. A machine pinned nowhere is reached through the relay (not listed), a reachable one is fine whatever its pins.
 */
export function notOnNetwork(data: NetworksData): OffNetworkPeer[] {
  if (!data.reachability.known) {
    return [];
  }
  const active = data.networks.find((n) => n.name === data.active);
  const here = new Set((active?.peers ?? []).map((p) => p.uuid));
  const found: OffNetworkPeer[] = [];
  for (const p of data.reachability.peers) {
    if (p.state === 'direct' || here.has(p.uuid)) {
      continue;
    }
    const pinnedIn = data.networks.filter((n) => n.name !== data.active && n.peers.some((x) => x.uuid === p.uuid)).map((n) => n.name);
    if (pinnedIn.length === 0) {
      continue;
    }
    const switchTo = pinnedIn.length === 1 ? quoted(pinnedIn[0] as string) : `one of ${pinnedIn.map(quoted).join(', ')}`;
    found.push({ uuid: p.uuid, name: p.name, pinnedIn, text: `not on this network (pinned in: ${pinnedIn.join(', ')})`, fix: `Switch to ${switchTo}, or pin it here with:`, command: pinCommand(data.commands, data.active).replace('<machine>', p.name) });
  }
  return found;
}
