export interface RemoteWaitInput {
  /** The other machines the pull asks. */
  peers: Array<{ uuid: string; name: string }>;
  /** The uuids of the peers that have already answered in the running pull. */
  answered: string[];
  /** The time text of the last result (HH:MM:SS), null while nothing was read yet (the first load). */
  loadedAt: string | null;
  pulling: boolean;
  /** The running pull was asked for by the person (Refresh, Unlock). */
  asked: boolean;
  /** The running pull has lasted longer than the page waits before telling it is slow (told whoever asked for it). */
  slow: boolean;
  /** The last pull failed as a whole (told by its own notice) and no result exists. */
  failed: boolean;
}

/** Up to this many machines are named; beyond, they are counted. */
const MAX_NAMED = 3;

function who(names: string[], count: (n: number) => string): string {
  if (names.length > MAX_NAMED) {
    return count(names.length);
  }
  if (names.length === 1) {
    return names[0] as string;
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The one muted line about the other machines, only while something is pending: what is being read and from which of them, or which one is still awaited when it is slow.
 * Null in the steady state (the time of the last read is the tooltip of the Refresh button), with no other machine, or after a failed first read that its own notice tells.
 */
export function remoteWaitLine(input: RemoteWaitInput): string | null {
  if (input.peers.length === 0) {
    return null;
  }
  const reading = input.loadedAt === null || (input.pulling && (input.asked || input.slow));
  if (!reading || (input.loadedAt === null && !input.pulling && input.failed)) {
    return null;
  }
  const awaited = input.peers.filter((p) => !input.answered.includes(p.uuid)).map((p) => p.name);
  // Every peer answered, the result is being stored: nothing left to wait for.
  if (awaited.length === 0) {
    return null;
  }
  return input.slow && input.pulling
    ? `Still waiting for ${who(awaited, (n) => `${n} machines`)} (slow or unreachable).`
    : `Reading the requests held on ${who(awaited, (n) => `${n} other machines`)}...`;
}
