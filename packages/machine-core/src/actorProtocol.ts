import type { Attachment } from './attachments.js';
import { getErrorMessage } from './errors.js';
import { parseJsonObject } from './isRecord.js';

// The lines between `machine` and an actor child process, one JSON object per line (actor-delivery plan, "Protocol, child process"). Pure.

export const ACTOR_RESULTS = ['applied', 'refused', 'failed', 'unavailable', 'ignored'] as const;
export type ActorResult = (typeof ACTOR_RESULTS)[number];

/** machine to actor: the message to handle. */
export interface ActorDeliveryLine {
  v: 1;
  id: string;
  /** Log index: unique and increasing, so it orders the messages (several can share `at`, which is in seconds). */
  index: number;
  actor: string;
  command: string;
  stdin?: string;
  at: number;
  author: string;
  attempt: number;
  redelivery: boolean;
  catchup: boolean;
  /** Files of the message, verified, read-only: copy what must survive before writing `done` (the store purges them). Absent without files. */
  attachments?: (Attachment & { path: string })[];
}

/** actor to machine: the two lines it may write. */
export type ActorLine = { kind: 'claim'; id: string } | { kind: 'done'; id: string; result: ActorResult; reason?: string };

const FIX = 'an actor writes only {"v":1,"claim":"<id>"} or {"v":1,"done":"<id>","result":"..."} on stdout, one per line; its logs go to stderr';

const refuse = (cause: string): never => {
  throw new Error(`invalid actor line: ${cause}. Fix: ${FIX}`);
};

const isResult = (value: unknown): value is ActorResult => ACTOR_RESULTS.some((r) => r === value);

/** Parses one stdout line of an actor; throws on anything that is not exactly one of the two protocol lines. */
export function parseActorLine(line: string): ActorLine {
  let body: Record<string, unknown>;
  try {
    body = parseJsonObject(line, 'the line');
  } catch (e) {
    return refuse(e instanceof SyntaxError ? `not JSON (${getErrorMessage(e)})` : getErrorMessage(e));
  }
  if (body['v'] !== 1) {
    refuse('"v" must be 1');
  }
  const isDone = 'done' in body;
  const allowed = isDone ? ['v', 'done', 'result', 'reason'] : ['v', 'claim'];
  const unknown = Object.keys(body).find((k) => !allowed.includes(k));
  if (unknown !== undefined) {
    refuse(`unknown key "${unknown}"`);
  }
  const key = isDone ? 'done' : 'claim';
  const id = body[key];
  if (typeof id !== 'string' || id === '') {
    return refuse(`"${key}" must be the message id (a non-empty string)`);
  }
  if (!isDone) {
    return { kind: 'claim', id };
  }
  const { result, reason } = body;
  if (!isResult(result)) {
    return refuse(`"result" must be one of ${ACTOR_RESULTS.join(', ')}`);
  }
  if (reason !== undefined && typeof reason !== 'string') {
    return refuse('"reason" must be a string');
  }
  return { kind: 'done', id, result, ...(reason !== undefined ? { reason } : {}) };
}
