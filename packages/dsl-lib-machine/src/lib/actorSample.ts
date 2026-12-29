import type { InputDeclaration } from '@wadeck-app/machine-core';
import type { TableRow } from './requestsTableRows.js';

// MACH-329: how the Requests table draws the requests that carry a SAMPLE actor (data scenario only), for an A/B of their display. Nothing here is read, signed or sent.
// The field lists are DISPLAY data of this sample: machine does not know them and enforces none of them yet.

export type ActorVariant = 'chips' | 'line' | 'column' | 'dialog' | 'grouped';

export type FieldType =
  | { kind: 'enum'; values: readonly string[] }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'name' | 'uuid' | 'hexid' | 'duration' | 'port' }
  | { kind: 'text'; max: number }
  | { kind: 'list'; max: number; fields: readonly SampleField[] };

export interface SampleField {
  key: string;
  type: FieldType;
  optional?: boolean;
}

/** A closed field list (empty: no payload), or an open stdin: free text, or a JSON with no declared fields. */
export type SampleStdin = readonly SampleField[] | 'text' | 'json';

// @formatter:off
const name = { kind: 'name' } as const;
const priority = { kind: 'enum', values: ['low', 'normal', 'high'] } as const;
const title = { kind: 'text', max: 120 } as const;
const taskFields: readonly SampleField[] = [{ key: 'title', type: title }, { key: 'priority', type: priority }, { key: 'project', type: name }];

const SAMPLES: Record<string, SampleStdin> = {
  'task create': taskFields,
  'task status': [{ key: 'key', type: name }, { key: 'status', type: { kind: 'enum', values: ['todo', 'doing', 'done'] } }, { key: 'assignee', type: { kind: 'uuid' }, optional: true }],
  'task import': [{ key: 'tasks', type: { kind: 'list', max: 50, fields: taskFields } }],
  'task comment 42': 'text',
  'task update': [
    { key: 'key', type: name },
    { key: 'title', type: title, optional: true },
    { key: 'status', type: { kind: 'enum', values: ['todo', 'doing', 'done'] }, optional: true },
    { key: 'priority', type: priority, optional: true },
    { key: 'project', type: name, optional: true },
    { key: 'assignee', type: { kind: 'uuid' }, optional: true },
    { key: 'reviewer', type: { kind: 'uuid' }, optional: true },
    { key: 'estimate', type: { kind: 'duration' }, optional: true },
    { key: 'spent', type: { kind: 'duration' }, optional: true },
    { key: 'branch', type: name, optional: true },
    { key: 'commit', type: { kind: 'hexid' }, optional: true },
    { key: 'milestone', type: name, optional: true },
    { key: 'severity', type: { kind: 'enum', values: ['minor', 'major', 'critical'] }, optional: true },
    { key: 'order', type: { kind: 'int', min: 0, max: 999 }, optional: true },
    { key: 'note', type: title, optional: true },
  ],
  // Not JSON: machine only knows text and json, so a CSV is free text.
  'queue import': 'text',
  'flow report': [{ key: 'run', type: { kind: 'hexid' } }, { key: 'step', type: name }, { key: 'result', type: { kind: 'enum', values: ['passed', 'failed', 'skipped'] } }, { key: 'duration', type: { kind: 'duration' } }],
  'flow status': [],
  'flow event r81': 'json',
  'queue push': [{ key: 'queue', type: name }, { key: 'priority', type: { kind: 'int', min: 0, max: 9 } }, { key: 'delay', type: { kind: 'duration' }, optional: true }],
  'queue listen': [{ key: 'queue', type: name }, { key: 'port', type: { kind: 'port' } }],
};

/** One stable badge hue per sample actor. */
const HUES: Record<string, number> = { task: 215, flow: 285, queue: 35 };

const PATTERNS = {
  name: /^[a-z0-9][a-z0-9._-]{0,63}$/i,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  hexid: /^[0-9a-f]{4,64}$/,
  duration: /^(\d+[smhd])+$/,
};
// @formatter:on

export function sampleFields(command: string): SampleStdin {
  const found = SAMPLES[command];
  if (found === undefined) {
    throw new Error(`no sample field list for "${command}": add it to SAMPLES in dsl-lib-machine/src/lib/actorSample.ts`);
  }
  return found;
}

export function actorHue(actor: string): number {
  const hue = HUES[actor];
  if (hue === undefined) {
    throw new Error(`no badge colour for the sample actor "${actor}": add it to HUES in dsl-lib-machine/src/lib/actorSample.ts`);
  }
  return hue;
}

export function ruleText(type: FieldType): string {
  switch (type.kind) {
    case 'enum':
      return type.values.join(' | ');
    case 'int':
      return `int ${type.min}..${type.max}`;
    case 'text':
      return `text <=${type.max}`;
    case 'list':
      return `list <=${type.max}`;
    case 'hexid':
      return 'hex id';
    default:
      return type.kind;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function fits(value: unknown, type: FieldType): boolean {
  switch (type.kind) {
    case 'enum':
      return type.values.includes(value as string);
    case 'int':
    case 'port': {
      const [min, max] = type.kind === 'int' ? [type.min, type.max] : [1, 65535];
      return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
    }
    case 'text':
      return typeof value === 'string' && value.length <= type.max;
    case 'list':
      return Array.isArray(value) && value.length <= type.max;
    default:
      return typeof value === 'string' && PATTERNS[type.kind].test(value);
  }
}

/** What `value` breaks of a closed field list; empty: it satisfies it. */
export function fieldProblems(fields: SampleStdin, value: unknown, path = ''): string[] {
  if (typeof fields === 'string') {
    throw new Error('an open stdin has no field list to check');
  }
  if (!isObject(value)) {
    return [`${path === '' ? 'payload' : path}: not an object`];
  }
  const problems = Object.keys(value)
    .filter((k) => !fields.some((f) => f.key === k))
    .map((k) => `${path}${k}: unknown key`);
  for (const { key, type, optional } of fields) {
    const v = value[key];
    if (v === undefined) {
      if (optional !== true) {
        problems.push(`${path}${key}: required`);
      }
    } else if (!fits(v, type)) {
      problems.push(`${path}${key}: not ${ruleText(type)}`);
    } else if (type.kind === 'list') {
      (v as unknown[]).forEach((item, i) => problems.push(...fieldProblems(type.fields, item, `${path}${key}[${i}].`)));
    }
  }
  return problems;
}

/** One field as the owner reads it; the fields of a list item follow their list. */
export interface FieldLine extends Record<string, unknown> {
  key: string;
  rule: string;
  optional: boolean;
  /** This message's value, "-" when an optional field is absent. */
  value: string;
}

export function fieldLines(fields: readonly SampleField[], values: ReadonlyArray<Record<string, unknown>> = [], prefix = ''): FieldLine[] {
  return fields.flatMap(({ key, type, optional }) => {
    const sent = values.map((v) => v[key]).filter((v) => v !== undefined);
    const items = type.kind === 'list' ? (sent.flat() as Array<Record<string, unknown>>) : [];
    const value = sent.length === 0 ? '-' : type.kind === 'list' ? `${items.length} items` : sent.join('; ');
    const line = { key: `${prefix}${key}`, rule: ruleText(type), optional: optional === true, value };
    return type.kind === 'list' ? [line, ...fieldLines(type.fields, items, `${prefix}${key}[].`)] : [line];
  });
}

/** "delay?: duration": one field in the compact displays ("?" marks an optional one). */
export const compactRule = ({ key, optional, rule }: FieldLine): string => `${key}${optional ? '?' : ''}: ${rule}`;

/** The fields a row has room for; the open row and the dialog show them all. */
export const ROW_FIELDS = 4;

export interface ActorMessage {
  actor: string;
  command: string;
  stdin: SampleStdin;
  /** The stdin of this request. */
  payload?: string;
  /** The rule on stdin that machine does enforce. */
  decl?: InputDeclaration;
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
  return { actor, command: held.command, stdin: sampleFields(held.command), ...(payload !== undefined ? { payload } : {}), ...(held.inputDecl !== undefined ? { decl: held.inputDecl } : {}) };
};

/** Whether this row carries actor data. */
export const hasActor = (row: TableRow): boolean => row.src.kind === 'held' && row.src.row.actorSample !== undefined;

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
    out.push(sampleRow({ ...first, key, rowId: key, command: messages.map((m) => m.command).join(', ') }, variant, messages, off));
  }
  return out;
}
