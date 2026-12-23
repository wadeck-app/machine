import { randomUUID } from 'node:crypto';
import { REQUESTS_LIST_MAX_GROUPS } from './requestsList.js';
import { isUuid } from './reference.js';

// The `requests-peek` frame (decision D-requests-peek): a machine of the target's signed notice-recipients list reads the requests of that
// target WITHOUT the admin key. Read-only: nothing is run, nothing is written, no right is widened. The answer is the one of `requests-list`.
//
//   request  { "type": "requests-peek", "id": uuid, "limit": 1..REQUESTS_LIST_MAX_GROUPS }   (no signature)
//
// What authorises it is the CONNECTION (the machine authenticated on it) plus the admin-signed notice-recipients list the target holds: the
// admin chose who may read by signing that list. Allow and Deny of a request keep their own gates (admin signature, recipient list).

export const REQUESTS_PEEK_TYPE = 'requests-peek';
/** Peeks a peer may send per minute on a server: a page polls every 15 s (4 per minute per open page); a peek is a cheap read-only answer. */
export const MAX_REQUESTS_PEEKS_PER_MINUTE = 30;

export interface RequestsPeek {
  type: typeof REQUESTS_PEEK_TYPE;
  id: string;
  limit: number;
}

export function buildRequestsPeek(input: { limit: number }): RequestsPeek {
  return { type: REQUESTS_PEEK_TYPE, id: randomUUID(), limit: input.limit };
}

export type ParsedRequestsPeek = { ok: true; peek: { id: string; limit: number } } | { ok: false; message: string };

export function parseRequestsPeek(message: unknown): ParsedRequestsPeek {
  const fail = (why: string): ParsedRequestsPeek => ({ ok: false, message: `requests-peek: ${why}` });
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return fail('the frame must be an object');
  }
  const m: { [key: string]: unknown } = { ...message };
  for (const key of Object.keys(m)) {
    if (key !== 'type' && key !== 'id' && key !== 'limit') {
      return fail(`unknown field "${key}"`);
    }
  }
  if (m['type'] !== REQUESTS_PEEK_TYPE) {
    return fail(`type must be "${REQUESTS_PEEK_TYPE}"`);
  }
  if (typeof m['id'] !== 'string' || !isUuid(m['id'])) {
    return fail('id must be a uuid');
  }
  const limit = m['limit'];
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > REQUESTS_LIST_MAX_GROUPS) {
    return fail(`limit must be an integer from 1 to ${REQUESTS_LIST_MAX_GROUPS}`);
  }
  return { ok: true, peek: { id: m['id'], limit } };
}

export type RequestsPeekAuthorization = { ok: true } | { ok: false; reason: 'not-a-recipient' | 'recipients-unreadable'; message: string };

/** Whether `peer` (the machine authenticated on the connection) is in the notice-recipients list this machine holds. `recipients` may throw (damaged file). */
/** The fix of a machine that is not a notice recipient: the exact command (the caller by its name when known) and the truth that the list replaces the previous one. */
export function notifyToFix(peerName: string | undefined): string {
  return `on the admin machine run \`machine admin notify-to ${peerName ?? '<this machine>'} <current recipients>\` (the list REPLACES the previous one: repeat the current recipients, \`machine admin notify-to --list\` shows them)`;
}

/** `peerName`: how the directory of this machine names the peer, for the command of the fix. */
export function authorizeRequestsPeek(input: { selfName: string; peer: string; peerName?: string; recipients: () => string[] | undefined }): RequestsPeekAuthorization {
  const { selfName: name } = input;
  let list: string[] | undefined;
  try {
    list = input.recipients();
  } catch (e) {
    return { ok: false, reason: 'recipients-unreadable', message: `${name} cannot read its notice-recipients list (${(e as Error).message}), so it cannot tell whether you may read its requests: fix that file on ${name} (see the message), or unlock the admin key to list them with a signed request` };
  }
  if (list === undefined) {
    return { ok: false, reason: 'not-a-recipient', message: `${name} holds no notice-recipients list, so no machine may read its requests without the admin key: run \`machine admin notify-to <machines>\` then \`machine admin distribute ${name}\` on the admin machine, or unlock the admin key to list them with a signed request` };
  }
  if (!list.includes(input.peer)) {
    return { ok: false, reason: 'not-a-recipient', message: `${name} does not list you as a recipient of its request notices, so you may not read its requests without the admin key: ${notifyToFix(input.peerName)}, or unlock the admin key to list them with a signed request` };
  }
  return { ok: true };
}
