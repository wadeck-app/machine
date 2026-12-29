import type { InputDeclaration } from '@wadeck-app/machine-core';
import type { TableRow } from './requestsTableRows.js';

// MACH-329: how the Requests table draws the requests that carry a SAMPLE actor (data scenario only), for an A/B of their display. Nothing here is read, signed or sent.
// A message is an ordinary command line, an actor name and an optional stdin payload: machine checks the command and the stdin rule, nothing of the content.

export type ActorVariant = 'badges' | 'from' | 'columns' | 'viewer' | 'grouped';

export interface ActorMessage {
  actor: string;
  command: string;
  stdin?: { rule: InputDeclaration; payload: string };
}

/** What `machine requests` shows of a held payload: the first 4 KiB (INPUT_DISPLAY_BYTES of machine-core, a node-only file). */
const PREVIEW_CHARS = 4096;

const sizeText = (bytes: number): string => (bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KiB`);

// The sample payloads are ASCII: one character is one byte.
/** "JSON, 38 KiB": the payload this request carries (its size, not the maximum of the rule). */
export const payloadSummary = ({ stdin }: ActorMessage): string => (stdin === undefined ? 'No payload' : `${stdin.rule.format === 'json' ? 'JSON' : 'Text'}, ${sizeText(stdin.payload.length)}`);

/** The start of the payload on one line. */
export const payloadExcerpt = ({ stdin }: ActorMessage): string => (stdin === undefined ? 'No payload' : `stdin: ${stdin.payload.slice(0, 48).replace(/\n/g, ' ')}${stdin.payload.length > 48 ? '...' : ''}`);

/** The payload as read in a block: a whole JSON indented, a text as is, a long one cut with the note that says so. */
export function payloadBlock(stdin: NonNullable<ActorMessage['stdin']>): { text: string; cutNote?: string } {
  const { payload, rule } = stdin;
  if (payload.length > PREVIEW_CHARS) {
    return { text: payload.slice(0, PREVIEW_CHARS), cutNote: `Cut: the first 4 KiB of ${sizeText(payload.length)}.` };
  }
  return { text: rule.format === 'json' ? JSON.stringify(JSON.parse(payload), null, 2) : payload };
}

/** What a sample row stands for: one message, or ("grouped") every message of one actor. */
export interface ActorSampleRow {
  variant: ActorVariant;
  messages: readonly ActorMessage[];
}

/** The messages left ticked in the grouped rows (a command is its own key). */
export const tickedMessages = (messages: readonly ActorMessage[], off: ReadonlySet<string>): ActorMessage[] => messages.filter((m) => !off.has(m.command));

const messageOf = (row: TableRow): ActorMessage | undefined => {
  const held = row.src.kind === 'held' ? row.src.row : undefined;
  if (held?.actorSample === undefined) {
    return undefined;
  }
  const { actor, payload } = held.actorSample;
  const rule = held.inputDecl;
  return { actor, command: held.command, ...(rule !== undefined && payload !== undefined ? { stdin: { rule, payload } } : {}) };
};

/** Whether this row carries actor data. */
export const hasActor = (row: TableRow): boolean => messageOf(row) !== undefined;

// Allow opens a look-alike and Deny is off: nothing of a sample row reaches the daemon.
function sampleRow(row: TableRow, variant: ActorVariant, messages: ActorMessage[], off: ReadonlySet<string>): TableRow {
  const allowable = !row.expired && tickedMessages(messages, off).length > 0;
  return { ...row, sample: { variant, messages }, showAllow: true, showDeny: true, showDismiss: false, canAllow: true, allowable, denyable: false, selectable: allowable, allowOff: '', whyNot: '' };
}

/** The rows of the table with those carrying an actor drawn in `variant`; "grouped" makes one row per actor, sender and target. The other rows are returned as they are. */
export function withActorSamples(rows: readonly TableRow[], variant: ActorVariant, off: ReadonlySet<string>): TableRow[] {
  const groups = new Map<string, { first: TableRow; messages: ActorMessage[] }>();
  const out: TableRow[] = [];
  for (const row of rows) {
    const message = messageOf(row);
    if (message === undefined) {
      out.push(row);
    } else if (variant !== 'grouped') {
      out.push(sampleRow(row, variant, [message], off));
    } else {
      const key = `actor\u0000${row.from}\u0000${row.to}\u0000${message.actor}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, { first: row, messages: [message] });
      } else {
        group.messages.push(message);
      }
    }
  }
  for (const [key, { first, messages }] of groups) {
    const actor = (messages[0] as ActorMessage).actor;
    out.push(sampleRow({ ...first, key, rowId: key, kind: 'set', isSet: true, command: actor, typeLabel: 'Sample: the commands of one actor' }, variant, messages, off));
  }
  return out;
}
