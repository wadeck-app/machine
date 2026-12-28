// MACH-329: SAMPLE content of an "actor declaration", for the A/B of its display. The actor feature does not exist: nothing here is read, signed or enforced.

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
  /** Written by the tool: untrusted, always shown as such. */
  description: string;
  fields: ActorField[];
}

export interface Actor {
  name: string;
  wakeCommand: string;
  messages: ActorMessage[];
}

export interface Risk {
  level: 'danger' | 'warning';
  label: string;
}

const BROAD_TEXT_MIN = 500;
const LARGE_INT_MIN = 10000;

export function fieldRisk(type: FieldType): Risk | undefined {
  if (type.kind === 'string' && type.charset === 'any text' && type.max >= BROAD_TEXT_MIN) return { level: 'danger', label: 'Broad free text' };
  if (type.kind === 'int' && type.max >= LARGE_INT_MIN) return { level: 'warning', label: 'Large limit' };
  return undefined;
}

export function typeText(type: FieldType): string {
  const n = (v: number) => v.toLocaleString('en-US');
  if (type.kind === 'string') return `string, ${type.charset}, max ${n(type.max)} chars`;
  if (type.kind === 'int') return `int ${n(type.min)} to ${n(type.max)}`;
  if (type.kind === 'enum') return `one of: ${type.values.join(' | ')}`;
  return 'true or false';
}

export interface RiskyField {
  actor: string;
  message: string;
  field: ActorField;
  risk: Risk;
}

export function riskyFields(actors: Actor[], level: Risk['level']): RiskyField[] {
  return actors.flatMap((a) =>
    a.messages.flatMap((m) =>
      m.fields.flatMap((field) => {
        const risk = fieldRisk(field.type);
        return risk?.level === level ? [{ actor: a.name, message: m.name, field, risk }] : [];
      }),
    ),
  );
}

export const SHAPE_NOTE = 'machine enforces only the shape (message names, field types, limits). It does not check what the actor does with a message.';
export const WAKE_NOTE = 'Runs code on this machine: the daemon runs this command line to wake the actor.';

// @formatter:off
const text = (name: string, charset: string, max: number, required = true): ActorField => ({ name, type: { kind: 'string', charset, max }, required });
const int = (name: string, min: number, max: number, required = false): ActorField => ({ name, type: { kind: 'int', min, max }, required });
const oneOf = (name: string, values: string[], required = true): ActorField => ({ name, type: { kind: 'enum', values }, required });
const bool = (name: string, required = false): ActorField => ({ name, type: { kind: 'bool' }, required });
// @formatter:on

export const SAMPLE_ACTORS: Actor[] = [
  {
    name: 'task',
    wakeCommand: 'task daemon wake --from machine',
    messages: [
      { name: 'create', description: 'Create a task in the current project.', fields: [text('title', 'letters, digits, punctuation', 120), text('details', 'any text', 16000, false), oneOf('priority', ['low', 'normal', 'high'])] },
      { name: 'list', description: 'List tasks. Read-only.', fields: [oneOf('status', ['open', 'done', 'all']), int('limit', 1, 10000)] },
      { name: 'comment', description: 'Add a short note to a task. Harmless.', fields: [text('id', 'a-z 0-9 -', 40), text('note', 'any text', 4000), bool('notify')] },
    ],
  },
  {
    name: 'flow',
    wakeCommand: 'powershell -NoProfile -File C:/Tools/flow/wake.ps1',
    messages: [
      { name: 'start', description: 'Start a saved workflow.', fields: [text('workflow', 'a-z 0-9 -', 64), text('input', 'any text', 64000, false), int('timeoutSec', 1, 86400), bool('dryRun', true)] },
      { name: 'status', description: 'Read the state of a run. Read-only.', fields: [text('runId', '0-9 a-f -', 36), bool('verbose')] },
      { name: 'cancel', description: 'Stop a run.', fields: [text('runId', '0-9 a-f -', 36), text('reason', 'any text', 200, false), bool('force', true)] },
    ],
  },
];
