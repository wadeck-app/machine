import type { TableRow } from './requestsTableRows.js';

// MACH-329: SAMPLE "actor declarations", shown as rows of the Requests table for an A/B of their display. The actor feature does not exist: nothing here is read, signed or enforced.

export type FieldType =
  | { kind: 'string'; charset: string; max: number }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'enum'; values: string[] }
  | { kind: 'bool' };

export interface ActorField {
  name: string;
  type: FieldType;
  required: boolean;
}

export interface ActorMessage {
  name: string;
  fields: ActorField[];
}

export interface Actor {
  name: string;
  shell: string;
  /** The command line the daemon runs to start the actor as its child process. */
  startCommand: string;
  messages: ActorMessage[];
}

export interface Risk {
  variant: 'danger' | 'warning';
  label: string;
}

const BROAD_TEXT_MIN = 500;
const LARGE_INT_MIN = 10000;

export function fieldRisk(type: FieldType): Risk | undefined {
  if (type.kind === 'string' && type.charset === 'any text' && type.max >= BROAD_TEXT_MIN) return { variant: 'danger', label: 'Any text' };
  if (type.kind === 'int' && type.max >= LARGE_INT_MIN) return { variant: 'warning', label: 'Large limit' };
  return undefined;
}

/** The distinct risks of the fields of these messages, the broad ones first. */
export function risksOf(messages: readonly ActorMessage[]): Risk[] {
  const all = messages.flatMap((m) => m.fields.flatMap((f) => fieldRisk(f.type) ?? []));
  return [...new Map(all.map((r) => [r.label, r])).values()].sort((a, b) => a.variant.localeCompare(b.variant));
}

/** One field in a few words: "details? any text <= 16,000" ("?": optional). */
export function fieldText({ name, required, type }: ActorField): string {
  const n = (v: number) => v.toLocaleString('en-US');
  const head = `${name}${required ? '' : '?'}`;
  if (type.kind === 'string') return `${head} ${type.charset} <= ${n(type.max)}`;
  if (type.kind === 'int') return `${head} ${n(type.min)}..${n(type.max)}`;
  if (type.kind === 'enum') return `${head} ${type.values.join('|')}`;
  return `${head} true|false`;
}

// @formatter:off
const text = (name: string, charset: string, max: number, required = true): ActorField => ({ name, type: { kind: 'string', charset, max }, required });
const int = (name: string, min: number, max: number, required = false): ActorField => ({ name, type: { kind: 'int', min, max }, required });
const oneOf = (name: string, values: string[], required = true): ActorField => ({ name, type: { kind: 'enum', values }, required });
const bool = (name: string, required = false): ActorField => ({ name, type: { kind: 'bool' }, required });
// @formatter:on

export const SAMPLE_ACTORS: Actor[] = [
  {
    name: 'task',
    shell: 'bash',
    startCommand: 'task daemon run --stdio',
    messages: [
      { name: 'create', fields: [text('title', 'a-z 0-9 .,', 120), text('details', 'any text', 16000, false), oneOf('priority', ['low', 'normal', 'high'])] },
      { name: 'list', fields: [oneOf('status', ['open', 'done', 'all']), int('limit', 1, 10000)] },
      { name: 'comment', fields: [text('id', 'a-z 0-9 -', 40), text('note', 'any text', 4000), bool('notify')] },
    ],
  },
  {
    name: 'flow',
    shell: 'powershell',
    startCommand: 'pwsh C:/flow/actor.ps1',
    messages: [
      { name: 'start', fields: [text('workflow', 'a-z 0-9 -', 64), text('input', 'any text', 64000, false), int('timeoutSec', 1, 86400)] },
      { name: 'status', fields: [text('runId', '0-9 a-f -', 36), bool('verbose')] },
      { name: 'cancel', fields: [text('runId', '0-9 a-f -', 36), text('reason', 'any text', 200, false)] },
    ],
  },
];

/** How the declarations are cut into rows: one per actor (single or batch look), one per message type, or one for everything. */
export type ActorRowShape = 'actor' | 'batch' | 'message' | 'all';

/** What a sample row stands for. `actors` holds only the messages of this row. */
export interface ActorSampleRow {
  typeLabel: 'Actor' | 'Batch';
  actors: Actor[];
}

const rowsOfShape = (shape: ActorRowShape): Array<{ command: string; actors: Actor[] }> => {
  if (shape === 'all') return [{ command: `${SAMPLE_ACTORS.map((a) => a.name).join(' + ')}`, actors: SAMPLE_ACTORS }];
  if (shape === 'message') return SAMPLE_ACTORS.flatMap((a) => a.messages.map((m) => ({ command: `${a.name}.${m.name}`, actors: [{ ...a, messages: [m] }] })));
  return SAMPLE_ACTORS.map((a) => ({ command: shape === 'batch' ? `${a.name} actor` : a.startCommand, actors: [a] }));
};

/** The sample declarations as rows of the Requests table: waiting requests from the tool toward `to`. */
export function actorSampleRows(shape: ActorRowShape, to: string, askedAtMs: number): TableRow[] {
  return rowsOfShape(shape).map(({ command, actors }, i): TableRow => {
    const id = `actor-sample\u0000${command}`;
    const first = actors[0] as Actor;
    const from = shape === 'all' ? 'tools' : first.name;
    const left = 23 * 3600;
    return {
      key: id,
      rowId: id,
      kind: 'single',
      state: 'waiting',
      from,
      to,
      shell: first.shell,
      command,
      searchText: [command, ...actors.map((a) => a.startCommand)].join('\n'),
      timesText: '1 time',
      askedAtMs,
      askedFallback: '',
      canAllow: true,
      // Keeps the order of the samples under the descending "Asked" sort.
      asked: askedAtMs - i,
      stateRank: 0,
      typeLabel: 'Sample actor declaration: nothing is real',
      expired: false,
      showAllow: true,
      showDeny: true,
      showDismiss: false,
      allowable: true,
      allowOff: '',
      denyable: false,
      isSet: false,
      selectable: true,
      whyNot: '',
      // The State and From cells read a held row: a minimal one, never posted anywhere.
      src: { kind: 'held', row: { id, peerText: from, peer: id, shell: first.shell, command, secondsLeft: left, askedText: '', countText: '', nextCommand: '', nextWhere: '' }, target: undefined, left, answered: false },
      sample: { typeLabel: shape === 'batch' || shape === 'all' ? 'Batch' : 'Actor', actors },
    };
  });
}
