import { joinNames } from './peerFailureWording.js';

/** Up to this many machines are named; beyond, they are counted. */
const MAX_NAMED = 3;

const who = (names: string[]): string => joinNames(names, MAX_NAMED);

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
