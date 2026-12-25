import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppliedCommand, LogApplier, LogService } from './distributeTypes.js';
import { writeFileAtomic } from './fsutil.js';

// Demo replicated state on the ordered log: topic `note`, args {op:'add', text}. The state file <configDir>/log/notes.json holds the notes AND the position
// (appliedUpTo) in the SAME atomic write (wrapper-contract.md section 3). The applier is a pure function of (state, command): the number is `notes.length + 1`
// (section 4, never chosen by the proposer), the id is derived from the proposalId, the time is the `at` of the command. No clock, no random, no other file.

export const NOTE_TOPIC = 'note';
export const NOTE_MIN_CHARS = 1;
export const NOTE_MAX_CHARS = 500;

export interface Note {
  n: number;
  id: string;
  text: string;
  origin: string;
  at: number;
}

export interface NotesState {
  appliedUpTo: number;
  notes: Note[];
}

export class NotesStateError extends Error {}

export const notesFile = (configDir: string): string => join(configDir, 'log', 'notes.json');

/** Stable under retries and the same on every node: a hash of the proposalId and a fixed label. */
export const noteIdOf = (proposalId: string): string => createHash('sha256').update(`note:${proposalId}`).digest('hex').slice(0, 16);

// Printable: no control, format or line/paragraph separator character. Counted in code points.
const PRINTABLE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cn}\p{Co}\p{Cs}]*$/u;

/** The reason a note text is refused, or undefined when it is valid. Used at submit time AND by the applier. */
export function validateNoteText(text: unknown): string | undefined {
  if (typeof text !== 'string') return 'the note text must be a string';
  const length = [...text].length;
  if (length < NOTE_MIN_CHARS || length > NOTE_MAX_CHARS) return `the note text must be ${NOTE_MIN_CHARS} to ${NOTE_MAX_CHARS} characters, got ${length}`;
  if (!PRINTABLE.test(text)) return 'the note text must hold printable characters only (no line break, tab or control character)';
  return undefined;
}

/** An empty state when the file does not exist; a damaged file is an error naming the file (never replaced by an empty state). */
export function readNotes(configDir: string): NotesState {
  const file = notesFile(configDir);
  if (!existsSync(file)) return { appliedUpTo: 0, notes: [] };
  const damaged = (why: string): NotesStateError => new NotesStateError(`${file} cannot be used (${why}). Fix: restore it from a backup, or delete it so that the node rebuilds it from the log (if the log service replays from the start)`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw damaged(e instanceof SyntaxError ? 'not valid JSON' : (e as Error).message);
  }
  const o = raw as Partial<NotesState> | null;
  if (typeof o !== 'object' || o === null || !Number.isInteger(o.appliedUpTo) || !Array.isArray(o.notes)) throw damaged('fields "appliedUpTo" and "notes" are missing');
  return { appliedUpTo: o.appliedUpTo as number, notes: o.notes as Note[] };
}

/** Pure step: the next state for one command, or the same notes with a moved position when the command is skipped. */
export function applyNote(state: NotesState, cmd: AppliedCommand): NotesState {
  if (cmd.index <= state.appliedUpTo) return state;
  const advanced: NotesState = { appliedUpTo: cmd.index, notes: state.notes };
  const args = cmd.args as { op?: unknown; text?: unknown } | null;
  if (typeof args !== 'object' || args === null || args.op !== 'add' || validateNoteText(args.text) !== undefined) return advanced;
  const id = noteIdOf(cmd.proposalId);
  if (state.notes.some((n) => n.id === id)) return advanced;
  return { appliedUpTo: cmd.index, notes: [...state.notes, { n: state.notes.length + 1, id, text: args.text as string, origin: cmd.origin, at: cmd.at }] };
}

export function notesApplier(configDir: string): LogApplier {
  return {
    // idempotent: the state file holds the position (appliedUpTo) and the note id derived from the proposalId in the same atomic write, so a second call for an applied index is a no-op
    idempotent: true,
    apply(cmd) {
      if (cmd.topic !== NOTE_TOPIC) return;
      const before = readNotes(configDir);
      const after = applyNote(before, cmd);
      if (after === before) return;
      writeFileAtomic(notesFile(configDir), `${JSON.stringify(after, null, 2)}\n`, 0o600);
    },
  };
}

/** The one line the daemon wiring calls once the log service exists. */
export function registerNotes(service: LogService, configDir: string): void {
  service.registerApplier(NOTE_TOPIC, notesApplier(configDir));
}
