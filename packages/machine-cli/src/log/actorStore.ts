import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getErrorMessage, isRecord, parseActors, parseAttachments, parseJsonObject,withActor, type ActorDefinition, type ActorQueueState } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from '../fsutil.js';

// The queue of each actor, one file per actor: <configDir>/actors/<actor>.json. Written atomically; read strictly (same rule as logStores.ts):
// a damaged file stops its actor and is never replaced by an empty queue.

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const actorsDir = (configDir: string): string => join(configDir, 'actors');

export function actorFile(configDir: string, actor: string): string {
  if (!NAME.test(actor)) {
    throw new Error(`invalid actor name ${JSON.stringify(actor)}. Fix: use 1 to 64 characters among a-z, 0-9, "-" and "_", starting with a letter or a digit`);
  }
  return join(actorsDir(configDir), `${actor}.json`);
}

// The definitions (name, start program) of this machine: <configDir>/actors.json. A local, unsigned setting (decision 207), written by `machine actor` or by hand only;
// read at each use, so a change needs no restart.
export const actorsFile = (configDir: string): string => join(configDir, 'actors.json');

export function readActors(configDir: string): ActorDefinition[] {
  const file = actorsFile(configDir);
  if (!existsSync(file)) {
    return [];
  }
  try {
    return parseActors(JSON.parse(readFileSync(file, 'utf8')));
  } catch (e) {
    throw new Error(`${file} cannot be used (${getErrorMessage(e)}). Expected {"v": 1, "actors": [{"name": "task", "command": ["<program>", "<arg>"]}]}: fix it, or delete it and define the actors again with \`machine actor set <name> -- <program> <args>\``);
  }
}

/** Defines `name` as `command`, or removes it when `command` is undefined. A damaged file is never overwritten. */
export function updateActor(configDir: string, name: string, command: readonly string[] | undefined): void {
  const file = actorsFile(configDir);
  withFileLock(file, () => writeFileAtomic(file, `${JSON.stringify({ v: 1, actors: withActor(readActors(configDir), name, command) }, null, 2)}\n`, 0o600));
}

/** The actors that have a queue file. */
export function listActors(configDir: string): string[] {
  const dir = actorsDir(configDir);
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .map((n) => n.slice(0, -'.json'.length))
    .sort();
}

export function writeActorState(configDir: string, state: ActorQueueState): void {
  const file = actorFile(configDir, state.actor);
  withFileLock(file, () => writeFileAtomic(file, `${JSON.stringify(state)}\n`, 0o600));
}

function ensure(ok: boolean, what: string): void {
  if (!ok) {
    throw new Error(what);
  }
}

function object(value: unknown, keys: string[], what: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${what} is not an object`);
  }
  const unknown = Object.keys(value).find((k) => !keys.includes(k));
  ensure(unknown === undefined, `unknown key "${unknown}" in ${what}`);
  return value;
}

const isText = (v: unknown): boolean => typeof v === 'string';
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isOptional = (v: unknown, type: 'string' | 'boolean'): boolean => v === undefined || typeof v === type;

const PHASES = ['queued', 'delivering', 'unavailable', 'blocked'];
const BLOCK_CODES = ['failed', 'attempts-exhausted', 'actor-undefined', 'not-allowed', 'attachments'];

function checkState(raw: unknown, actor: string): ActorQueueState {
  const state = object(raw, ['v', 'actor', 'lastIndex', 'items', 'head'], 'the state');
  ensure(state['v'] === 1, '"v" must be 1');
  ensure(state['actor'] === actor, `"actor" must be "${actor}", the name of the file`);
  const lastIndex = state['lastIndex'];
  ensure(isCount(lastIndex), '"lastIndex" must be a whole number');
  const items = state['items'];
  if (!Array.isArray(items)) {
    throw new Error('"items" is not a list');
  }
  let previous = -1;
  for (const [i, value] of items.entries()) {
    const m = object(value, ['id', 'index', 'command', 'stdin', 'at', 'author', 'catchup', 'attachments'], `items[${i}]`);
    const valid = isText(m['id']) && isText(m['command']) && isOptional(m['stdin'], 'string') && typeof m['at'] === 'number' && isText(m['author']) && typeof m['catchup'] === 'boolean' && (m['attachments'] === undefined || parseAttachments(m['attachments']).ok);
    ensure(valid, `items[${i}] is not { id, index, command, stdin?, at, author, catchup, attachments? }`);
    const index = m['index'];
    ensure(isCount(index) && index > previous && index <= (lastIndex as number), `items[${i}].index must increase and not exceed "lastIndex"`);
    previous = index as number;
  }
  const head = object(state['head'], ['phase', 'attempts', 'interrupted', 'redelivery', 'claimed', 'unavailableReason', 'block'], '"head"');
  ensure(PHASES.includes(head['phase'] as string), `"head.phase" must be one of ${PHASES.join(', ')}`);
  ensure(isCount(head['attempts']) && isCount(head['interrupted']) && typeof head['redelivery'] === 'boolean', '"head" needs the numbers "attempts", "interrupted" and the boolean "redelivery"');
  ensure(isOptional(head['claimed'], 'boolean') && isOptional(head['unavailableReason'], 'string'), '"head.claimed" or "head.unavailableReason" has the wrong type');
  ensure(items.length > 0 || head['phase'] === 'queued', 'an empty queue cannot have a head in another phase than "queued"');
  ensure((head['phase'] === 'blocked') === (head['block'] !== undefined), '"head.block" goes with the phase "blocked" and only with it');
  if (head['block'] !== undefined) {
    const block = object(head['block'], ['code', 'reason'], '"head.block"');
    ensure(BLOCK_CODES.includes(block['code'] as string) && isText(block['reason']), `"head.block" is not { code: ${BLOCK_CODES.join('|')}, reason }`);
  }
  return raw as ActorQueueState;
}

/** undefined when the actor has no queue yet; throws, naming the file and the fix, when the file cannot be used. */
export function readActorState(configDir: string, actor: string): ActorQueueState | undefined {
  const file = actorFile(configDir, actor);
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    return checkState(parseJsonObject(readFileSync(file, 'utf8'), 'the file'), actor);
  } catch (e) {
    throw new Error(`${file} is corrupt or invalid (${getErrorMessage(e)}): it holds the message queue of actor "${actor}" and is NOT replaced by an empty one. Fix: repair the named field, or move it aside once you accept to lose the queued messages`);
  }
}
