import { checkDenyReason } from '@wadeck-app/machine-core';
import { callDaemon } from './daemonClient.js';
import { errorBody, type ErrorBody } from './errorBody.js';
import { checkModuleHeader } from './guard.js';

// The Deny and the "mark declined" of a SET of commands, from the Requests page (allow-set-request.md, slice 3). RESTRICTING only (hard rule 4): the body carries a set id,
// entry numbers or a Deny with its reason; never a policy, a signature, a key or a passphrase. The policy that allows the picked entries is signed in the browser and posted to
// `POST /allow` like any Allow; this route is what runs AFTER it (the entries not picked are marked declined) or instead of it (Deny). `sensitive` (the app-core PIN): it answers the
// caller of a set, like the Deny of a held request. This machine's own sets are resolved through the daemon command `allowSetLocal`, another machine's through
// `allowSetResolveRemote` (the target accepts it only from a machine of its notice-recipients list).

interface ReplyLike {
  code(status: number): ReplyLike;
  send(body: unknown): unknown;
}

interface RouteContext {
  registerRoute(method: string, subPath: string, handler: (req: unknown, reply: ReplyLike) => unknown, options?: { effect: 'read' | 'write' | 'sensitive' }): void;
}

export interface AllowSetResolveDeps {
  configDir: () => string;
  failureOf: (err: unknown) => ErrorBody;
}

/** Connecting to the target (3 s per address, plus the address lookup) and its answer (10 s). */
const RESOLVE_TIMEOUT_MS = 30_000;

/** The HTTP status of a refusal (the reason of the daemon or of the target; anything not listed is 502). The body carries the sentence of whoever refused. */
const RESOLVE_STATUS: Record<string, number> = {
  'bad-payload': 400,
  'bad-resolve': 400,
  ambiguous: 400,
  'bad-entry': 400,
  'unknown-set': 404,
  'unknown-peer': 404,
  'set-closed': 409,
  'recipients-unreadable': 409,
  'not-a-recipient': 403,
  'audit-unavailable': 503,
  'peer-too-old': 502,
  unreachable: 502,
  'no-answer': 504,
};

const SET_ID = /^[0-9a-f][0-9a-f-]{7,35}$/;
const MAX_ENTRIES = 50;
const EXPECTED = 'expected {"id": "<set id>", "machine": "<the machine that holds it, when it is not this one>", "declined": [<entry numbers>]} or {"id": "<set id>", "machine": "...", "deny": true, "reason": "<optional text>"}';

type Parsed = { ok: true; id: string; machine: string | undefined; declined: number[] | undefined; deny: boolean; reason: string | undefined } | { ok: false; problem: string };

function parseBody(body: unknown): Parsed {
  const no = (problem: string): Parsed => ({ ok: false, problem });
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return no(EXPECTED);
  }
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(body));
  const extra = Object.keys(record).find((k) => !['id', 'machine', 'declined', 'deny', 'reason'].includes(k));
  if (extra !== undefined) {
    return no(`the field "${extra.slice(0, 40)}" is not accepted: resolving a set only restricts, this route never takes a policy, a signature or a passphrase (${EXPECTED})`);
  }
  const { id, machine, declined, deny, reason } = record;
  if (typeof id !== 'string' || !SET_ID.test(id)) {
    return no(`"id" must be the id of the set, or its first 8 or more characters (0-9, a-f and "-"; the card of the set shows it); ${EXPECTED}`);
  }
  if (machine !== undefined && (typeof machine !== 'string' || machine.length === 0 || machine.length > 64)) {
    return no(`"machine" must be the name, alias or uuid of the machine that holds the set, 1 to 64 characters; ${EXPECTED}`);
  }
  if (deny !== undefined && deny !== true) {
    return no(`"deny" can only be true; ${EXPECTED}`);
  }
  if ((deny === true) === (declined !== undefined)) {
    return no(`say what to resolve: "deny": true ends the whole set, "declined" marks entries the owner did not pick; not both and not neither; ${EXPECTED}`);
  }
  if (declined !== undefined) {
    if (!Array.isArray(declined) || declined.length === 0 || declined.length > MAX_ENTRIES || !declined.every((n) => Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= MAX_ENTRIES) || new Set(declined).size !== declined.length) {
      return no(`"declined" must be a list of 1 to ${MAX_ENTRIES} different entry numbers, each from 1 to ${MAX_ENTRIES}; ${EXPECTED}`);
    }
    if (reason !== undefined) {
      return no(`"reason" is the text of a Deny: it needs "deny": true; ${EXPECTED}`);
    }
    return { ok: true, id, machine, declined: [...(declined as number[])].sort((a, b) => a - b), deny: false, reason: undefined };
  }
  if (reason === undefined) {
    return { ok: true, id, machine, declined: undefined, deny: true, reason: undefined };
  }
  if (typeof reason !== 'string') {
    return no(`"reason" must be text; ${EXPECTED}`);
  }
  // The ONE whitelist of the CLI, the daemon and the Deny of a held request (machine-core checkDenyReason).
  const checked = checkDenyReason(reason);
  if (!checked.ok) {
    return no(checked.message);
  }
  return { ok: true, id, machine, declined: undefined, deny: true, reason: checked.reason };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function registerAllowSetResolveRoute(ctx: RouteContext, deps: AllowSetResolveDeps): void {
  ctx.registerRoute(
    'POST',
    '/allow-sets/resolve',
    async (req, reply) => {
      const refusal = checkModuleHeader(req);
      if (refusal !== undefined) {
        return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
      }
      const parsed = parseBody(isObject(req) ? req['body'] : undefined);
      if (!parsed.ok) {
        return reply.code(400).send(errorBody(400, 'bad_request', parsed.problem));
      }
      // Only these fields go to the daemon, re-built here: nothing else of the request can travel with them.
      const rest = { id: parsed.id, ...(parsed.declined !== undefined ? { declined: parsed.declined } : {}), ...(parsed.deny ? { deny: true } : {}), ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}) };
      try {
        const answer = (await (parsed.machine === undefined
          ? callDaemon(deps.configDir(), 'allowSetLocal', RESOLVE_TIMEOUT_MS, { op: 'resolve', ...rest })
          : callDaemon(deps.configDir(), 'allowSetResolveRemote', RESOLVE_TIMEOUT_MS, { peer: parsed.machine, ...rest }))) as Record<string, unknown>;
        if (!isObject(answer) || answer['ok'] !== true) {
          const reason = isObject(answer) && typeof answer['reason'] === 'string' ? answer['reason'] : 'refused';
          const status = RESOLVE_STATUS[reason] ?? 502;
          return reply.code(status).send(errorBody(status, reason, isObject(answer) && typeof answer['message'] === 'string' ? answer['message'] : 'the machine refused to resolve the set'));
        }
        const ack = answer['ack'];
        if (!isObject(ack) || typeof ack['id'] !== 'string' || typeof ack['name'] !== 'string' || typeof ack['state'] !== 'string' || !Array.isArray(ack['declined'])) {
          return reply.code(502).send(errorBody(502, 'unexpected-answer', 'the machine answered something that is not an acknowledgement of the resolve: it runs another version; run `machine cli update` on both machines'));
        }
        return reply.code(200).send({ ok: true, id: ack['id'], name: ack['name'], state: ack['state'], declined: ack['declined'], ...(typeof answer['auditWarning'] === 'string' ? { auditWarning: answer['auditWarning'] } : {}) });
      } catch (err) {
        const failure = deps.failureOf(err);
        return reply.code(failure.status).send(failure);
      }
    },
    { effect: 'sensitive' },
  );
}
