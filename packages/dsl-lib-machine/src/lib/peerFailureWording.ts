// The wording of the machines of the Requests page that did not answer: the cause read from the message of the daemon (`peerFailureKind`, which the strip of the network
// machines turns into its label) and the names of the machines (`joinNames`). Every address, port, timeout, route and command stays out of a line: the strip tooltip holds it.
//
//   cause (read from the message of the daemon)        kind
//   cannot connect / no address known / cannot reach   unreachable
//   a wake signal got no answer                        asleep
//   too old to list its requests                       too-old
//   does not list this machine as a recipient          needs-key
//   the module backend answered with an HTTP error     module
//   anything else                                      other

import { offlineKindOf } from '@wadeck-app/machine-core/src/deliveryFailure.js';
import { isTechnical } from './loadFailure.js';

/** A note a machine reports about its own list: kept as the line when it is short and plain (a cut list), else one line naming the machine and the text in the Details. */
const MAX_NOTE = 80;
export function noteWarning(machine: string, note: string): { line: string; details?: string } {
  if (note.length <= MAX_NOTE && !isTechnical(note)) {
    return { line: `${machine}: ${note}` };
  }
  return { line: `${machine} reports a problem with its list.`, details: note };
}

/** Names a list of machines: all of them, or their count beyond `max`. */
export function joinNames(names: string[], max: number = Number.POSITIVE_INFINITY): string {
  if (names.length > max) {
    return `${names.length} machines`;
  }
  if (names.length === 1) {
    return names[0] as string;
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export type PeerFailureKind = 'unreachable' | 'asleep' | 'too-old' | 'needs-key' | 'module' | 'other';

const HTTP_ANSWER = /^(?:GET|POST|PUT|PATCH|DELETE) \S+ answered \d{3}\b/;
const TOO_OLD = /too old to list|does not know the requests-(?:peek|list) message/;
const NEEDS_KEY = /does not list you/;
const UNREACHABLE = /cannot connect to|no address known|^cannot reach /;

export function peerFailureKind(message: string): PeerFailureKind {
  if (HTTP_ANSWER.test(message)) {
    return 'module';
  }
  if (TOO_OLD.test(message)) {
    return 'too-old';
  }
  if (NEEDS_KEY.test(message)) {
    return 'needs-key';
  }
  // A wake was tried and nothing answered: the only cause that proves a machine asleep or off (a failed connection alone proves nothing).
  if (offlineKindOf(message) === 'asleep') {
    return 'asleep';
  }
  if (UNREACHABLE.test(message)) {
    return 'unreachable';
  }
  return 'other';
}
