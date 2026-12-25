import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppliedCommand, LogApplier, LogService } from './distributeTypes.js';
import { writeFileAtomic } from './fsutil.js';

// Second demo replicated state on the ordered log: topic `tally`, args {op:'incr', by:1..1000} or {op:'reset'}. <configDir>/log/tally.json holds the total AND the
// position (appliedUpTo) in the SAME atomic write. The applier is a pure function of (state, command): no clock, no random, no other file (D-LOG-5).

export const TALLY_TOPIC = 'tally';
export const TALLY_MIN_BY = 1;
export const TALLY_MAX_BY = 1000;

export interface TallyState {
  appliedUpTo: number;
  total: number;
}

export class TallyStateError extends Error {}

export const tallyFile = (configDir: string): string => join(configDir, 'log', 'tally.json');

/** The reason the arguments are refused, or undefined when valid. Used at submit time AND by the applier. */
export function validateTallyArgs(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return 'the tally arguments must be an object {"op": "incr", "by": n} or {"op": "reset"}';
  const a = args as { op?: unknown; by?: unknown };
  if (a.op === 'reset') return Object.keys(args).length === 1 ? undefined : 'tally reset takes no other field';
  if (a.op !== 'incr') return 'the tally op must be "incr" or "reset"';
  if (typeof a.by !== 'number' || !Number.isInteger(a.by) || a.by < TALLY_MIN_BY || a.by > TALLY_MAX_BY) return `tally incr needs a whole "by" from ${TALLY_MIN_BY} to ${TALLY_MAX_BY}`;
  return Object.keys(args).length === 2 ? undefined : 'tally incr takes only "op" and "by"';
}

/** An empty state when the file does not exist; a damaged file is an error naming the file (never replaced by an empty state). */
export function readTally(configDir: string): TallyState {
  const file = tallyFile(configDir);
  if (!existsSync(file)) return { appliedUpTo: 0, total: 0 };
  const damaged = (why: string): TallyStateError => new TallyStateError(`${file} cannot be used (${why}). Fix: restore it from a backup, or delete it so that the node rebuilds it from the log (if the log service replays from the start)`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw damaged(e instanceof SyntaxError ? 'not valid JSON' : (e as Error).message);
  }
  const o = raw as Partial<TallyState> | null;
  if (typeof o !== 'object' || o === null || !Number.isInteger(o.appliedUpTo) || !Number.isInteger(o.total)) throw damaged('fields "appliedUpTo" and "total" are missing');
  return { appliedUpTo: o.appliedUpTo as number, total: o.total as number };
}

/** Pure step: the next state, or the same total with a moved position when the command is invalid; the same object when the index was already applied. */
export function applyTally(state: TallyState, cmd: AppliedCommand): TallyState {
  if (cmd.index <= state.appliedUpTo) return state;
  if (validateTallyArgs(cmd.args) !== undefined) return { appliedUpTo: cmd.index, total: state.total };
  const a = cmd.args as { op: 'incr' | 'reset'; by?: number };
  return { appliedUpTo: cmd.index, total: a.op === 'reset' ? 0 : state.total + (a.by as number) };
}

export function tallyApplier(configDir: string): LogApplier {
  return {
    // State and appliedUpTo are written in one atomic write: a command at an index already applied is skipped, so a second call is harmless.
    idempotent: true,
    apply(cmd) {
      if (cmd.topic !== TALLY_TOPIC) return;
      const before = readTally(configDir);
      const after = applyTally(before, cmd);
      if (after === before) return;
      writeFileAtomic(tallyFile(configDir), `${JSON.stringify(after, null, 2)}\n`, 0o600);
    },
  };
}

export function registerTally(service: LogService, configDir: string): void {
  service.registerApplier(TALLY_TOPIC, tallyApplier(configDir));
}
