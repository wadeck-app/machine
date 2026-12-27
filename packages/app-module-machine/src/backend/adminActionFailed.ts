import { parseAdminActionFailed } from '@wadeck-app/machine-core';
import { callDaemon } from './daemonClient.js';
import { errorBody, type ErrorBody } from './errorBody.js';
import { checkModuleHeader } from './guard.js';

// A failed admin action reported by the page (decision 125, threat-model.md "Failed admin actions"). The refusal of a derivation or a signature happens in the browser, before any
// daemon route: this route is how the daemon of the admin machine learns of it and writes ONE line in its audit log, labelled as reported by the page (the daemon did not see it).
// The body is a bounded report, never a passphrase, a key, a signature or a signed document: an unknown field is refused. `via` is set HERE (the page cannot claim another origin),
// the daemon validates the report again and limits what the page may write per minute. `sensitive` (app-core PIN) and the module header, like every admin route.

interface ReplyLike {
  code(status: number): ReplyLike;
  send(body: unknown): unknown;
}

interface RouteContext {
  registerRoute(method: string, subPath: string, handler: (req: unknown, reply: ReplyLike) => unknown, options?: { effect: 'read' | 'write' | 'sensitive' }): void;
}

export interface AdminActionFailedDeps {
  configDir: () => string;
  /** The mapping of the module to an error answer (daemon unreachable, ...). */
  failureOf: (err: unknown) => ErrorBody;
}

/** A report is a few hundred bytes of text: far above what the page sends (command 2048 + message 1000), far below an abusive body. */
const MAX_BODY_BYTES = 64 * 1024;

/** The HTTP status of a refusal of the daemon command `adminActionFailed` (anything not listed is 502). */
const STATUS: Record<string, number> = { 'bad-payload': 400, 'rate-limited': 429, 'audit-unavailable': 503 };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function registerAdminActionFailedRoute(ctx: RouteContext, deps: AdminActionFailedDeps): void {
  ctx.registerRoute('POST', '/admin-action-failed', async (req, reply) => {
    const refusal = checkModuleHeader(req);
    if (refusal !== undefined) {
      return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
    }
    const body = isObject(req) ? req['body'] : undefined;
    if (isObject(body) && JSON.stringify(body).length > MAX_BODY_BYTES) {
      return reply.code(400).send(errorBody(400, 'bad_request', `the report is too large (more than ${MAX_BODY_BYTES / 1024} KiB): a report holds the command and the message of the refusal, nothing else`));
    }
    // `via` is the route's to set: a page that sends one is refused (it would be claiming to be the CLI).
    if (isObject(body) && 'via' in body) {
      return reply.code(400).send(errorBody(400, 'bad_request', '"via" is set by the module, not by the page: remove it from the report'));
    }
    const report = isObject(body) ? { ...body, via: 'page' } : body;
    const parsed = parseAdminActionFailed(report, { via: ['page'] });
    if (!parsed.ok) {
      return reply.code(400).send(errorBody(400, 'bad_request', parsed.message));
    }
    try {
      const answer = (await callDaemon(deps.configDir(), 'adminActionFailed', undefined, report)) as Record<string, unknown>;
      if (isObject(answer) && answer['ok'] === false) {
        const reason = typeof answer['reason'] === 'string' ? answer['reason'] : 'refused';
        const status = STATUS[reason] ?? 502;
        return reply.code(status).send(errorBody(status, reason, typeof answer['message'] === 'string' ? answer['message'] : 'the daemon refused the adminActionFailed command'));
      }
      return reply.code(200).send({ ok: true });
    } catch (err) {
      const failure = deps.failureOf(err);
      return reply.code(failure.status).send(failure);
    }
  }, { effect: 'sensitive' });
}
