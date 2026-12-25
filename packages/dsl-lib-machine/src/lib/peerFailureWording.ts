// The wording of the machines of the Requests page that did not answer: the cause read from the message of the daemon (`peerFailureKind`, which the strip of the network
// machines turns into its label) and the names of the machines (`joinNames`). Every address, port, timeout, route and command stays out of a line: the strip tooltip holds it.
//
//   cause (read from the message of the daemon)        kind
//   cannot connect / no address known / cannot reach   unreachable
//   a wake signal got no answer                        asleep
//   too old to list its requests                       too-old
//   does not list this machine as a recipient          needs-key
//   the app-core PIN was not entered                   pin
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

export type PeerFailureKind = 'unreachable' | 'asleep' | 'too-old' | 'needs-key' | 'pin' | 'module' | 'other';

const HTTP_ANSWER = /^(?:GET|POST|PUT|PATCH|DELETE) \S+ answered \d{3}\b/;
const TOO_OLD = /too old to list|does not know the requests-(?:peek|list) message/;
const NEEDS_KEY = /does not list you/;
const PIN_REFUSED = /Sensitive action|PIN not entered/;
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
  if (PIN_REFUSED.test(message)) {
    return 'pin';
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

/** The answer of a server that has no route for the Wake action (app-core's generic "not-found"): the server of the page is older than the page. Never shown raw. */
const UNKNOWN_ROUTE = /^(?:not-found|404(?: not found)?)$/i;

/** What the person reads after a wake that failed with `message`: the message itself, except the answer of a server that does not know the action (cause and fix in plain words). */
export function wakeFailureText(message: string): string {
  if (UNKNOWN_ROUTE.test(message.trim())) {
    return 'The server that shows this page does not know the Wake action yet (it is older than this page). Restart app-core, then reload this page and press Wake again.';
  }
  return message;
}
