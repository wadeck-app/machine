// The wording table of the machines of the Requests page that did not answer, and the names they share with the wait line (remoteWaitLine.ts): one short plain sentence per
// cause, naming the machines and what it means for the person. Every address, port, timeout, route and command stays in `details` (the Details fold of the alert), once.
//
//   cause (read from the message of the daemon)        line
//   cannot connect / no address known / cannot reach   X is unreachable: its requests are not shown.
//   too old to list its requests                       X needs an update: its requests are not shown.
//   does not list this machine as a recipient          X asks for the admin key: its requests are not shown.   (button: Unlock, already on the page)
//   the module backend answered with an HTTP error     X could not be read right now: its requests are not shown.   (button: Retry)
//   anything else                                      X could not be read: its requests are not shown.   (the message is in the Details)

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

export type PeerFailureKind = 'unreachable' | 'too-old' | 'needs-key' | 'module' | 'other';

export interface PeerFailureGroup {
  kind: PeerFailureKind;
  names: string[];
  /** One sentence, nothing technical. */
  line: string;
  /** The whole message(s): `name: message` per machine, or the message once when it is the same for all. */
  details: string;
  /** `retry`: the Retry button reads the machines again; `unlock`: the Unlock button of the page is the fix. */
  action: 'retry' | 'unlock';
}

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
  if (UNREACHABLE.test(message)) {
    return 'unreachable';
  }
  return 'other';
}

function lineOf(kind: PeerFailureKind, names: string[]): string {
  const who = joinNames(names);
  const one = names.length === 1;
  const requests = `${one ? 'its' : 'their'} requests are not shown.`;
  switch (kind) {
    case 'unreachable':
      return `${who} ${one ? 'is' : 'are'} unreachable: ${requests}`;
    case 'too-old':
      return `${who} ${one ? 'needs' : 'need'} an update: ${requests}`;
    case 'needs-key':
      return `${who} ${one ? 'asks' : 'ask'} for the admin key: ${requests}`;
    case 'module':
      return `${who} could not be read right now: ${requests}`;
    case 'other':
      return `${who} could not be read: ${requests}`;
    default:
      throw new Error(`unknown peer failure kind: ${String(kind)}`);
  }
}

/** The failed machines, the same cause merged: one group per cause, in the order the causes came. Unknown messages are grouped by message (never merged into a cause they do not name). */
export function peerFailureGroups(failures: Array<{ name: string; message: string }>): PeerFailureGroup[] {
  const groups = new Map<string, { kind: PeerFailureKind; items: Array<{ name: string; message: string }> }>();
  for (const f of failures) {
    const kind = peerFailureKind(f.message);
    const key = kind === 'other' ? `other:${f.message}` : kind;
    const group = groups.get(key) ?? { kind, items: [] };
    group.items.push(f);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ kind, items }) => {
    const names = items.map((i) => i.name);
    const messages = [...new Set(items.map((i) => i.message))];
    const details = messages.length === 1 ? (messages[0] as string) : items.map((i) => `${i.name}: ${i.message}`).join('\n');
    return { kind, names, line: lineOf(kind, names), details, action: kind === 'needs-key' ? 'unlock' : 'retry' };
  });
}
