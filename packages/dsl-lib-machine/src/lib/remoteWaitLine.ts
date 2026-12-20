import { joinNames } from './peerFailureWording.js';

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

const who = (names: string[]): string => joinNames(names, MAX_NAMED);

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
  // The same names and verbs as the failure lines (peerFailureWording.ts): the page speaks with one voice.
  return input.slow && input.pulling ? `${who(awaited)} ${awaited.length === 1 ? 'is' : 'are'} slow to answer.` : `Reading ${who(awaited)}...`;
}

/**
 * The line about the machines the timer did not ask because the page knows them offline (asking costs about 12 s each time): says so and that Refresh tries them.
 * Null when none was held back.
 */
export function skippedLine(skipped: Array<{ name: string }>): string | null {
  if (skipped.length === 0) {
    return null;
  }
  const names = who(skipped.map((p) => p.name));
  return `${names} ${skipped.length === 1 ? 'is' : 'are'} offline, not asked automatically: Refresh tries ${skipped.length === 1 ? 'it' : 'them'}.`;
}
