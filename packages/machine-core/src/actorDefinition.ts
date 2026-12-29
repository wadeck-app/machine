import { isRecord } from './isRecord.js';

// The definition of an actor (MACH-331): a name and the command that starts it, part of the admin-signed policy body of the TARGET (`actors`), because it runs code.
// Pure, no I/O; imported by path by machine-webcrypto, so the two policy readers cannot disagree.

export interface ActorDefinition {
  name: string;
  /** Program then arguments, run without a shell. */
  command: string[];
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const ACTOR_MAX_COUNT = 16;
export const ACTOR_MAX_ARGS = 32;
export const ACTOR_ARG_MAX = 1024;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

export function actorNameProblem(name: unknown): string | undefined {
  return typeof name === 'string' && NAME.test(name) ? undefined : `invalid actor name ${JSON.stringify(name)}: use 1 to 64 characters among a-z, 0-9, "-" and "_", starting with a letter or a digit`;
}

export function actorCommandProblem(command: unknown): string | undefined {
  const ok = Array.isArray(command) && command.length >= 1 && command.length <= ACTOR_MAX_ARGS && command.every((a) => typeof a === 'string' && a.length <= ACTOR_ARG_MAX && PRINTABLE_ASCII.test(a));
  return ok ? undefined : `the start command of an actor is a list of 1 to ${ACTOR_MAX_ARGS} strings (program then arguments), each 1 to ${ACTOR_ARG_MAX} printable ASCII characters`;
}

/** Why the `actors` table of a policy body is refused, or undefined: not empty, sorted by name, unique. */
export function actorTableProblem(actors: unknown): string | undefined {
  if (!Array.isArray(actors)) return 'actors must be a list (omit the field when none is defined)';
  if (actors.length === 0) return 'actors is empty: omit the field';
  if (actors.length > ACTOR_MAX_COUNT) return `actors has ${actors.length} definitions, the limit is ${ACTOR_MAX_COUNT}`;
  let previous = '';
  for (const a of actors as unknown[]) {
    if (!isRecord(a)) return 'every actor definition must be an object { name, command }';
    const unknown = Object.keys(a).find((k) => k !== 'name' && k !== 'command');
    if (unknown !== undefined) return `unknown field "${unknown}" in an actor definition`;
    const problem = actorNameProblem(a['name']) ?? actorCommandProblem(a['command']);
    if (problem !== undefined) return problem;
    if ((a['name'] as string) <= previous) return 'actors must be sorted by name, each name once';
    previous = a['name'] as string;
  }
  return undefined;
}
