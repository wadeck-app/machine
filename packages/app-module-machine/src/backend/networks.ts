import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { connectionsFileName, DEFAULT_NETWORK, knownNetworks, networkNameProblem, parseConnections, retryRename, unknownNetworkMessage, type AddressEntry } from '@wadeck-app/machine-core';

// The named networks of this machine (MACH-163, MACH-197): ONE connections file per network (`connections.json` = "default", else `connections-<name>.json`) and ONE
// local parameter, `active-network.json`, saying which one every command and the daemon read (at each use: no restart). This file reads them for the Networks page and
// switches the active one. It does the same as `machine network list|use` (machine-cli connectionsStore.ts, which this module does not import): same files, same
// `{ "v": 1, "network": "<name>" }` format. Creating a network and editing pins stay in the CLI.

/** A network file or the active-network file cannot be used, or the request cannot be done: the message names the cause and the fix. `kind` is the `kind` of the answer. */
export class NetworksError extends Error {
  constructor(
    readonly status: number,
    readonly kind: string,
    message: string,
  ) {
    super(message);
    this.name = 'NetworksError';
  }
}

export interface NetworkPeer {
  uuid: string;
  addresses: string[];
}

export interface NetworkRow {
  name: string;
  /** Base name only (`connections-home.json`). */
  file: string;
  active: boolean;
  exists: boolean;
  /** The file cannot be read: the cause and the fix. The network is listed, never hidden. */
  problem?: string;
  /** Peers with at least one pinned address (a peer with only a shell or wake setting pins no address). */
  peers: NetworkPeer[];
}

export interface NetworksRead {
  active: string;
  networks: NetworkRow[];
}

const describeAddress = (a: AddressEntry): string => (a.host.includes(':') ? `[${a.host}]:${a.port}` : `${a.host}:${a.port}`);

const activeFile = (configDir: string): string => join(configDir, 'active-network.json');

/** The active network: "default" when nobody chose one. A file that cannot be used stops the page with the fix (the CLI does the same). */
export function readActive(configDir: string): string {
  const file = activeFile(configDir);
  if (!existsSync(file)) {
    return DEFAULT_NETWORK;
  }
  const bad = (why: string): NetworksError =>
    new NetworksError(500, 'active_network_unusable', `${file} cannot be used (${why}): it holds the name of the active network. Choose one with \`machine network use <name>\` (\`machine network list\` shows them), or delete the file to use the default network (connections.json)`);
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

const listNames = (configDir: string): string[] => knownNetworks(existsSync(configDir) ? readdirSync(configDir) : []);

function readRow(configDir: string, name: string, active: string): NetworkRow {
  const fileName = connectionsFileName(name);
  const file = join(configDir, fileName);
  const row: NetworkRow = { name, file: fileName, active: name === active, exists: existsSync(file), peers: [] };
  if (!row.exists) {
    return row;
  }
  try {
    const parsed = parseConnections(JSON.parse(readFileSync(file, 'utf8')));
    for (const [uuid, c] of Object.entries(parsed.peers)) {
      if ((c.addresses ?? []).length > 0) {
        row.peers.push({ uuid, addresses: (c.addresses ?? []).map(describeAddress) });
      }
    }
  } catch (e) {
    row.problem = `${file} cannot be used (${e instanceof SyntaxError ? 'not valid JSON' : (e as Error).message}): it holds how this machine reaches each peer, nothing secret. Edit it to fix the field named, or delete it to go back to the addresses of the relay (its pins are then lost)`;
  }
  return row;
}

/** Every network with a file ("default" always), the active one first named. A damaged network file is a `problem` of that row; a damaged active-network.json throws. */
export function readNetworks(configDir: string): NetworksRead {
  const active = readActive(configDir);
  const names = listNames(configDir);
  // The active network may have no file (the CLI refuses to run then, and says so): it is listed, so the page shows what is active and why it holds nothing.
  if (!names.includes(active)) {
    names.push(active);
  }
  const networks = names.map((name) => readRow(configDir, name, active));
  const activeRow = networks.find((n) => n.active);
  if (activeRow !== undefined && !activeRow.exists && active !== DEFAULT_NETWORK) {
    activeRow.problem = `the active network "${active}" has no file ${activeRow.file} in ${configDir}: switch with the button of another network, or create it with \`machine peer connect <machine> --network ${active} --address <host:port>\``;
  }
  return { active, networks };
}

export interface SwitchResult {
  active: string;
  was: string;
  /** False when `network` was already active (nothing was written). */
  changed: boolean;
}

/**
 * Makes `network` the active one. `from` is the network the page believed active: when another tool changed it meanwhile, nothing is written and the page is told to
 * look again (a Switch is never applied on a state the person did not see).
 */
export function switchNetwork(configDir: string, network: string, from: string): SwitchResult {
  const problem = networkNameProblem(network);
  if (problem !== undefined) {
    throw new NetworksError(400, 'bad_network', problem);
  }
  const known = listNames(configDir);
  if (!known.includes(network)) {
    throw new NetworksError(404, 'unknown_network', unknownNetworkMessage(network, known));
  }
  const was = readActive(configDir);
  if (was !== from) {
    throw new NetworksError(409, 'active_changed', `the active network is now "${was}", not "${from}" (changed by another window or \`machine network use\` since this page was read): reload the page and choose again`);
  }
  if (was === network) {
    return { active: network, was, changed: false };
  }
  // The CLI would refuse to run on a network file that cannot be read: the switch is refused with the file's own cause and fix, nothing is written.
  const target = readRow(configDir, network, was);
  if (target.problem !== undefined) {
    throw new NetworksError(409, 'network_unusable', `cannot switch to "${network}": ${target.problem}`);
  }
  mkdirSync(configDir, { recursive: true });
  const file = activeFile(configDir);
  // Same atomic write as the CLI: a reader never sees half a file.
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify({ v: 1, network }, null, 2)}\n`, { mode: 0o644 });
    retryRename(renameSync, temp, file);
  } catch (e) {
    throw new NetworksError(500, 'write_failed', `cannot write ${basename(file)} in ${configDir} (${(e as Error).message}): check that the folder is writable, or switch with \`machine network use ${network}\``);
  }
  return { active: network, was, changed: true };
}
