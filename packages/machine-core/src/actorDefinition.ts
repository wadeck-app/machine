import { isRecord } from './isRecord.js';

// The definition of an actor (MACH-331): a name and the command that starts it. A LOCAL, unsigned setting of each machine (<configDir>/actors.json, decision 207): only
// the messages an actor may receive are part of the admin-signed policy (`actor` of an entry). Pure, no I/O; imported by path by machine-webcrypto.

export interface ActorDefinition {
  name: string;
  /** Program then arguments, run without a shell. */
  command: string[];
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const ACTOR_MAX_COUNT = 16;
export const ACTOR_MAX_ARGS = 32;
export const ACTOR_ARG_MAX = 1024;
/** The test actor built into machine: it needs no definition. It answers claim and applied, and writes nothing. */
export const TEST_ACTOR_NAME = 'machine-test';
/** The start command the daemon resolves for TEST_ACTOR_NAME: it starts it with its own node. */
export const TEST_ACTOR_COMMAND = 'machine:test-actor';
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

export function actorNameProblem(name: unknown): string | undefined {
  return typeof name === 'string' && NAME.test(name) ? undefined : `invalid actor name ${JSON.stringify(name)}: use 1 to 64 characters among a-z, 0-9, "-" and "_", starting with a letter or a digit`;
}

export function actorCommandProblem(command: unknown): string | undefined {
  const ok = Array.isArray(command) && command.length >= 1 && command.length <= ACTOR_MAX_ARGS && command.every((a) => typeof a === 'string' && a.length <= ACTOR_ARG_MAX && PRINTABLE_ASCII.test(a));
  return ok ? undefined : `the start command of an actor is a list of 1 to ${ACTOR_MAX_ARGS} strings (program then arguments), each 1 to ${ACTOR_ARG_MAX} printable ASCII characters`;
}

/** What an entry with `actor` does, as the screens that show it before and after a signature say it (the web page and the signing window). */
export function actorEntryText(actor: string): string {
  const program = actor === TEST_ACTOR_NAME ? 'the test actor built into machine' : 'its program is set locally on the target machine (machine actor set)';
  return `message to actor "${actor}" (not run in a shell), ${program}`;
}

/** Why a definition is refused, or undefined. */
function definitionProblem(name: unknown, command: unknown): string | undefined {
  if (name === TEST_ACTOR_NAME) {
    return `the actor "${TEST_ACTOR_NAME}" is built into machine and cannot be defined`;
  }
  return actorNameProblem(name) ?? actorCommandProblem(command);
}

/** The content of actors.json: {"v": 1, "actors": [{name, command}]}, strict. Throws with what is wrong. */
export function parseActors(value: unknown): ActorDefinition[] {
  if (!isRecord(value) || value['v'] !== 1) {
    throw new Error('"v" must be 1');
  }
  const extra = Object.keys(value).find((k) => k !== 'v' && k !== 'actors');
  if (extra !== undefined) {
    throw new Error(`unknown field "${extra}"`);
  }
  const actors = value['actors'];
  if (!Array.isArray(actors)) {
    throw new Error('"actors" must be a list');
  }
  if (actors.length > ACTOR_MAX_COUNT) {
    throw new Error(`"actors" has ${actors.length} definitions, the limit is ${ACTOR_MAX_COUNT}`);
  }
  const seen = new Set<string>();
  return (actors as unknown[]).map((a) => {
    if (!isRecord(a)) {
      throw new Error('every actor definition must be an object { name, command }');
    }
    const unknown = Object.keys(a).find((k) => k !== 'name' && k !== 'command');
    if (unknown !== undefined) {
      throw new Error(`unknown field "${unknown}" in an actor definition`);
    }
    const problem = definitionProblem(a['name'], a['command']);
    if (problem !== undefined) {
      throw new Error(problem);
    }
    const name = a['name'] as string;
    if (seen.has(name)) {
      throw new Error(`the actor "${name}" is defined twice`);
    }
    seen.add(name);
    return { name, command: a['command'] as string[] };
  });
}

/** The definitions with `name` defined as `command` (removed when `command` is undefined), sorted by name. Throws when the definition is refused. */
export function withActor(actors: readonly ActorDefinition[], name: string, command: readonly string[] | undefined): ActorDefinition[] {
  const others = actors.filter((a) => a.name !== name);
  if (command === undefined) {
    return others;
  }
  const problem = definitionProblem(name, command) ?? (others.length >= ACTOR_MAX_COUNT ? `the limit of ${ACTOR_MAX_COUNT} actors is reached: remove one first` : undefined);
  if (problem !== undefined) {
    throw new Error(problem);
  }
  return [...others, { name, command: [...command] }].sort((a, b) => (a.name < b.name ? -1 : 1));
}
