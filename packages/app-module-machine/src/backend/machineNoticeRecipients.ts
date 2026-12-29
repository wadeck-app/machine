import { callDaemon, daemonObject } from './daemonClient.js';
import { errorBody, type ErrorBody } from './errorBody.js';
import { checkModuleHeader } from './guard.js';

// The list of machines that receive request notices, from the page (request-notices.md, decisions 83 and 84; admin-ui.md). The admin passphrase and the unlocked key exist
// ONLY in the browser: it signs the new list and the documents for the machines. These routes carry what is already signed and sealed; they sign nothing and see no
// passphrase. `sensitive` (app-core PIN: it decides who is told about the requests of every machine, and it spends the relay admin token) and they need the module header (the
// page component sends it; a DSL action could not). The list is information only, never a right.

interface ReplyLike {
  code(status: number): ReplyLike;
  send(body: unknown): unknown;
}

interface RouteContext {
  registerRoute(method: string, subPath: string, handler: (req: unknown, reply: ReplyLike) => unknown, options?: { effect: 'read' | 'write' | 'sensitive' }): void;
}

export interface NoticeRecipientsDeps {
  configDir: () => string;
  /** The mapping of the module to an error answer (daemon unreachable, ...). */
  failureOf: (err: unknown) => ErrorBody;
}

// Delivery tries each machine directly first (a few seconds each when it is asleep) then the relay inbox.
const APPLY_TIMEOUT_MS = 90_000;
// A document is at most 16 KiB; far above what a network of a few machines needs, far below an abusive body.
const MAX_BODY_BYTES = 1024 * 1024;
const APPLY_RULE = 'expected exactly {"signed": <signed list of notice recipients>, "documents": [<signed inbox document>...]}, nothing else: reload the page and save again';

/** The HTTP status of a refusal of the daemon commands `noticeRecipientsContext` and `noticeRecipientsApply` (anything not listed is 502). */
const NOTICE_STATUS: Record<string, number> = {
  'bad-payload': 400,
  'no-admin-key': 409,
  'not-initialized': 409,
  'notice-recipients-invalid': 409,
  'stale-notice-recipients': 409,
  refused: 409,
  'bad-notice-recipients': 422,
  'bad-document': 422,
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function parseApply(body: unknown): { signed: Record<string, unknown>; documents: unknown[] } | string {
  if (!isObject(body) || Object.keys(body).length !== 2 || !('signed' in body) || !('documents' in body)) {
    return APPLY_RULE;
  }
  const { signed, documents } = body;
  if (!isObject(signed)) {
    return `"signed" must be the signed list of notice recipients: ${APPLY_RULE}`;
  }
  if (!Array.isArray(documents) || !documents.every(isObject)) {
    return `"documents" must be a list of signed documents: ${APPLY_RULE}`;
  }
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) {
    return 'the documents are too large (more than 1 MiB for one list): nothing was installed or delivered. Choose the recipients from the terminal instead (`machine admin notify-to <machine>...`)';
  }
  return { signed, documents };
}

export function registerNoticeRecipientsRoutes(ctx: RouteContext, deps: NoticeRecipientsDeps): void {
  const SENSITIVE = { effect: 'sensitive' } as const;

  const daemon = async (command: string, payload: unknown, timeoutMs?: number): Promise<{ ok: true; answer: Record<string, unknown> } | { ok: false; failure: ErrorBody }> => {
    const answer = await callDaemon(deps.configDir(), command, timeoutMs, payload);
    if (isObject(answer) && answer['ok'] === false) {
      const reason = typeof answer['reason'] === 'string' ? answer['reason'] : 'refused';
      const status = NOTICE_STATUS[reason] ?? 502;
      return { ok: false, failure: errorBody(status, reason, typeof answer['message'] === 'string' ? answer['message'] : `the daemon refused the ${command} command`) };
    }
    return { ok: true, answer: daemonObject(answer, command) };
  };

  ctx.registerRoute('GET', '/notice-recipients-context', async (req, reply) => {
    const refusal = checkModuleHeader(req);
    if (refusal !== undefined) {
      return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
    }
    try {
      const out = await daemon('noticeRecipientsContext', {});
      return out.ok ? reply.code(200).send(out.answer) : reply.code(out.failure.status).send(out.failure);
    } catch (err) {
      const failure = deps.failureOf(err);
      return reply.code(failure.status).send(failure);
    }
  }, SENSITIVE);

  // The page signed the list and the documents with the key it unlocked for this one change. They are signed and sealed: this route cannot read, change or sign them, it
  // hands them to the daemon of the admin machine, which verifies them against the pinned key and what it trusts, installs the list, then delivers.
  ctx.registerRoute('POST', '/notice-recipients', async (req, reply) => {
    const refusal = checkModuleHeader(req);
    if (refusal !== undefined) {
      return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
    }
    const parsed = parseApply(isObject(req) ? req['body'] : undefined);
    if (typeof parsed === 'string') {
      return reply.code(400).send(errorBody(400, 'bad_request', parsed));
    }
    try {
      const out = await daemon('noticeRecipientsApply', parsed, APPLY_TIMEOUT_MS);
      return out.ok ? reply.code(200).send(out.answer) : reply.code(out.failure.status).send(out.failure);
    } catch (err) {
      const failure = deps.failureOf(err);
      return reply.code(failure.status).send(failure);
    }
  }, SENSITIVE);
}
