import type { InputDeclaration } from '@wadeck-app/machine-core';
import type { TableRow } from './requestsTableRows.js';

// MACH-329: SAMPLE commands carrying an actor, shown as rows of the Requests table for an A/B of their display (dev server only). Nothing here is read, signed or sent.
// A message is an ordinary command line, an actor name and an optional stdin payload: machine checks the command and the stdin rule, nothing of the content.

export type ActorVariant = 'badges' | 'from' | 'columns' | 'viewer' | 'grouped';

export interface ActorMessage {
  actor: string;
  command: string;
  stdin?: { rule: InputDeclaration; payload: string };
}

/** What `machine requests` shows of a held payload: the first 4 KiB (INPUT_DISPLAY_BYTES of machine-core, a node-only file). */
const PREVIEW_CHARS = 4096;

const task = (i: number) => ({ title: `Migrate page ${i}`, details: 'move the old view to the new component and keep the same tests', priority: 'normal' });
const paragraph = (i: number) => `Run ${i}: the build passed, 12 steps done, no step was retried. Next: publish the package.`;

// The samples are ASCII: one character is one byte.
export const SAMPLE_MESSAGES: readonly ActorMessage[] = [
  {
    actor: 'task',
    command: 'task create',
    stdin: { rule: { format: 'json', maxBytes: 4 * 1024, chars: ['letters', 'digits', 'space', 'json'] }, payload: JSON.stringify({ title: 'Fix the login page', priority: 'high' }) },
  },
  {
    actor: 'task',
    command: 'task import',
    stdin: { rule: { format: 'json', maxBytes: 64 * 1024, chars: ['letters', 'digits', 'space', 'json'] }, payload: JSON.stringify(Array.from({ length: 300 }, (_, i) => task(i + 1))) },
  },
  {
    actor: 'task',
    command: 'task comment 42',
    stdin: { rule: { format: 'text', maxBytes: 4 * 1024, chars: ['letters', 'digits', 'space'] }, payload: 'Reproduced on the second machine\nThe fix is ready for review' },
  },
  {
    actor: 'flow',
    command: 'flow report r81',
    stdin: { rule: { format: 'text', maxBytes: 64 * 1024, chars: ['letters', 'digits', 'space', 'punct'] }, payload: Array.from({ length: 260 }, (_, i) => paragraph(i + 1)).join('\n') },
  },
  { actor: 'flow', command: 'flow status r81' },
];

const sizeText = (bytes: number): string => (bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KiB`);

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

/** The samples as rows of the Requests table: waiting requests of a peer toward `to`. */
export function actorSampleRows(variant: ActorVariant, to: string, askedAtMs: number, off: ReadonlySet<string>): TableRow[] {
  const grouped = variant === 'grouped';
  const actors = [...new Set(SAMPLE_MESSAGES.map((m) => m.actor))];
  const groups = grouped ? actors.map((a) => SAMPLE_MESSAGES.filter((m) => m.actor === a)) : SAMPLE_MESSAGES.map((m) => [m]);
  return groups.map((messages, i): TableRow => {
    const first = messages[0] as ActorMessage;
    const command = grouped ? first.actor : first.command;
    const id = `actor-sample\u0000${command}`;
    const from = 'laptop';
    const left = 23 * 3600;
    const allowable = tickedMessages(messages, off).length > 0;
    return {
      key: id,
      rowId: id,
      kind: grouped ? 'set' : 'single',
      state: 'waiting',
      from,
      to,
      shell: 'bash',
      command,
      searchText: [...messages.map((m) => m.command), first.actor].join('\n'),
      timesText: '1 time',
      askedAtMs,
      askedFallback: '',
      canAllow: true,
      // Keeps the order of the samples under the descending "Asked" sort.
      asked: askedAtMs - i,
      stateRank: 0,
      typeLabel: grouped ? 'Sample: the commands of one actor' : 'One command',
      expired: false,
      showAllow: true,
      showDeny: true,
      showDismiss: false,
      allowable,
      allowOff: '',
      denyable: false,
      isSet: grouped,
      selectable: allowable,
      whyNot: '',
      // The State and Asked cells read a held row: a minimal one, never posted anywhere.
      src: { kind: 'held', row: { id, peerText: from, peer: id, shell: 'bash', command, secondsLeft: left, askedText: '', countText: '', nextCommand: '', nextWhere: '' }, target: undefined, left, answered: false },
      sample: { variant, messages },
    };
  });
}
