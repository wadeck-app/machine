// Named networks of `connections.json` (decision 198): ONE complete connections file per network, in <configDir>. The name becomes part of a file name,
// so it is validated strictly. Pure: the I/O (reading the directory, the active network) is in machine-cli `connectionsStore.ts`.

export const DEFAULT_NETWORK = 'default';
export const NETWORK_NAME_MAX = 24;

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RULE = `a network name is 1 to ${NETWORK_NAME_MAX} lowercase letters, digits and single "-" between them (it becomes the file name connections-<name>.json)`;

/** Undefined when `name` is a usable network name. */
export function networkNameProblem(name: string): string | undefined {
  return name.length >= 1 && name.length <= NETWORK_NAME_MAX && NAME.test(name) ? undefined : `invalid network name ${JSON.stringify(name)}: ${RULE}`;
}

/** The file of a network: `connections.json` for the default one (files written before networks existed), else `connections-<name>.json`. */
export function connectionsFileName(network: string): string {
  const problem = networkNameProblem(network);
  if (problem !== undefined) {
    throw new Error(problem);
  }
  return network === DEFAULT_NETWORK ? 'connections.json' : `connections-${network}.json`;
}

/** The network a file name stands for, or undefined when it is not a connections file (`connections-default.json` is not one: the default is `connections.json`). */
export function networkOfFileName(file: string): string | undefined {
  if (file === 'connections.json') {
    return DEFAULT_NETWORK;
  }
  const match = /^connections-(.+)\.json$/.exec(file);
  const name = match?.[1];
  return name !== undefined && name !== DEFAULT_NETWORK && networkNameProblem(name) === undefined ? name : undefined;
}

/** Every network of a directory listing, sorted; the default one is always known (no file means no settings). */
export function knownNetworks(fileNames: string[]): string[] {
  const names = new Set<string>([DEFAULT_NETWORK]);
  for (const file of fileNames) {
    const name = networkOfFileName(file);
    if (name !== undefined) {
      names.add(name);
    }
  }
  return [...names].sort((a, b) => (a === DEFAULT_NETWORK ? -1 : b === DEFAULT_NETWORK ? 1 : a.localeCompare(b)));
}

export const addNetworkCommand = (network: string): string => `machine peer connect <machine> --network ${network} --address <host:port>`;

/** A network that has no file: the cause, the known names, the way to create it. */
export function unknownNetworkMessage(network: string, known: string[]): string {
  return `unknown network "${network}" (known: ${known.join(', ')}): pick one of them, or create it with \`${addNetworkCommand(network)}\``;
}
