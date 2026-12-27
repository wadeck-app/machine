import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_NETWORK, addNetworkCommand, connectionsFileName, knownNetworks, networkNameProblem, parseConnections, serializeConnections, type Connections, type PeerConnection } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// <configDir>/connections.json (decision 62): how THIS machine reaches each peer. Public data (no secret), unsigned, local to the caller.

// Named networks (decision 198): ONE complete connections file per network (`connections.json` = "default", else `connections-<name>.json`) and ONE
// local parameter, `active-network.json`, saying which one every command reads. Nothing is merged and nothing falls back to another file.

/** The file of a network (it may not exist). */
export const connectionsFileOf = (configDir: string, network: string): string => join(configDir, connectionsFileName(network));

export const activeNetworkFile = (configDir: string): string => join(configDir, 'active-network.json');

/** The file cannot be read as it is: the message names the path, the cause and the way out. */
export class ConnectionsError extends Error {}

/** The active network: "default" when nobody chose one (a configuration written before networks existed). */
export function readActiveNetwork(configDir: string): string {
  const file = activeNetworkFile(configDir);
  if (!existsSync(file)) {
    return DEFAULT_NETWORK;
  }
  const bad = (why: string): ConnectionsError => new ConnectionsError(`${file} cannot be used (${why}): it holds the name of the active network. Choose one with \`machine network use <name>\` (\`machine network list\` shows them), or delete the file to use the default network (connections.json)`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw bad('not valid JSON');
  }
  const o = raw as { v?: unknown; network?: unknown } | null;
  if (typeof o !== 'object' || o === null || o.v !== 1 || typeof o.network !== 'string') {
    throw bad('expected { "v": 1, "network": "<name>" }');
  }
  const problem = networkNameProblem(o.network);
  if (problem !== undefined) {
    throw bad(problem);
  }
  return o.network;
}

export function writeActiveNetwork(configDir: string, network: string): void {
  const problem = networkNameProblem(network);
  if (problem !== undefined) {
    throw new ConnectionsError(problem);
  }
  writeFileAtomic(activeNetworkFile(configDir), `${JSON.stringify({ v: 1, network }, null, 2)}\n`, 0o644);
}

/** Every network that has a file, sorted, "default" first and always present. */
export function listNetworks(configDir: string): string[] {
  return knownNetworks(existsSync(configDir) ? readdirSync(configDir) : []);
}

/** THE file every command reads and writes: the one of the active network. */
export const connectionsFile = (configDir: string): string => connectionsFileOf(configDir, readActiveNetwork(configDir));

const missingActive = (network: string, configDir: string): ConnectionsError =>
  new ConnectionsError(
    `the active network "${network}" has no file ${connectionsFileName(network)} in ${configDir} (known: ${listNetworks(configDir).join(', ')}): switch with \`machine network use <name>\` or create it with \`${addNetworkCommand(network)}\``,
  );

/** A network to act on: the one asked for (`explicit`, its file may not exist yet), else the active one (its file must exist, except the default). */
function target(configDir: string, explicit: string | undefined): { network: string; file: string; explicit: boolean } {
  const network = explicit ?? readActiveNetwork(configDir);
  return { network, file: connectionsFileOf(configDir, network), explicit: explicit !== undefined };
}

const unusable = (file: string, why: string): ConnectionsError =>
  new ConnectionsError(
    `${file} cannot be used (${why}): it holds how this machine reaches each peer (pinned addresses, wake settings), nothing secret. Edit it to fix the field named above, or delete it to go back to the addresses of the relay (the pinned addresses and wake settings are then lost)`,
  );

/** A missing file is an empty configuration: every peer is reached directly. A file that does not validate stops the command. */
export function readConnections(configDir: string, network?: string): Connections {
  const { network: name, file, explicit } = target(configDir, network);
  if (!existsSync(file)) {
    if (name !== DEFAULT_NETWORK && !explicit) {
      throw missingActive(name, configDir);
    }
    return { v: 1, peers: {} };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw unusable(file, 'not valid JSON');
  }
  try {
    return parseConnections(raw);
  } catch (e) {
    throw unusable(file, (e as Error).message);
  }
}

/**
 * One locked read-modify-write of one peer's entry. `change` gets the current entry (or undefined) and returns the new one; the result is
 * validated before anything is written, so an invalid change leaves the file as it was.
 */
export function updateConnection(configDir: string, uuid: string, change: (current: PeerConnection | undefined) => PeerConnection, network?: string): PeerConnection {
  const { file } = target(configDir, network);
  return withFileLock(file, () => {
    const all = readConnections(configDir, network);
    const next = change(all.peers[uuid]);
    // The same validation as reading: what is written can always be read back.
    const checked = parseConnections({ v: 1, peers: { ...all.peers, [uuid]: next } });
    writeFileAtomic(file, serializeConnections(checked), 0o644);
    return checked.peers[uuid] as PeerConnection;
  });
}

/** True when there was an entry to remove. */
export function removeConnection(configDir: string, uuid: string, network?: string): boolean {
  const { file } = target(configDir, network);
  return withFileLock(file, () => {
    const all = readConnections(configDir, network);
    if (!(uuid in all.peers)) {
      return false;
    }
    const { [uuid]: _removed, ...rest } = all.peers;
    writeFileAtomic(file, serializeConnections({ v: 1, peers: rest }), 0o644);
    return true;
  });
}

/** The networks OTHER than `except` whose file holds an entry for the peer (a file that cannot be read is skipped: `machine network list` reports it). */
export function networksWithPeer(configDir: string, uuid: string, except: string): string[] {
  const found: string[] = [];
  for (const network of listNetworks(configDir)) {
    if (network === except) {
      continue;
    }
    try {
      if (uuid in readConnections(configDir, network).peers) {
        found.push(network);
      }
    } catch {
      // reported by `machine network list`
    }
  }
  return found;
}
