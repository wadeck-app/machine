import { plannedFor, retained } from './machinesActionsState.js';
import type { MachinesState, MachinesStep, SignedNoticeRecipientsWire } from './machinesState.js';
import type { RouteAnswer, SignedRegistrationWire } from './routeContracts.js';
import type { DeliveryRow } from './machinesState.js';

// The list of notice recipients on the Machines page, on mock data (request-notices.md, admin-ui.md): the pure state machine of the two routes
// GET /notice-recipients-context and POST /notice-recipients. Same rules as machinesState.ts: no React, no Node API, no import of another package, every function takes the
// state and returns a NEW state with the answer. The refusal texts are the ones of the daemon (machine-cli `noticeRecipientsFromPage.ts`) where this machine can tell them from
// the seed; the delivery is the one the scenario plans (`state.plan`). MOCK: no signature is checked here (the page's own code signs for real, see scenarioSigning.test.ts), only
// the shape and the rules that need no key. The list is information only, never a right.

/** The key under which the daemon keeps the documents of the list for a retry: the same reserved uuid as machine-core `NOTICE_RECIPIENTS_SUBJECT_UUID` (a test keeps them equal). */
export const NOTICE_RECIPIENTS_SUBJECT_UUID = '00000000-0000-4000-8000-0000000b07ce';
/** Same as machine-core `MAX_NOTICE_RECIPIENTS`. */
export const MAX_NOTICE_RECIPIENTS = 8;

export interface NoticeRecipientsContextAnswer {
  ok: true;
  adminMachine: { uuid: string; name: string };
  adminPublicKey: string;
  adminKeyId: string;
  current: SignedNoticeRecipientsWire | null;
  /** This machine first, then the trusted peers. */
  machines: Array<{ uuid: string; name: string }>;
  /** The registrations of the trusted peers (not this machine). */
  recipients: SignedRegistrationWire[];
  max: number;
}

export interface NoticeRecipientsRequest {
  signed: SignedNoticeRecipientsWire;
  documents: Array<Record<string, unknown>>;
}

export interface NoticeRecipientsApplyAnswer {
  ok: true;
  serial: number;
  recipients: Array<{ uuid: string; name: string }>;
  changed: true;
  failed: boolean;
  report: object;
  text: { out: string; err: string };
  machines: DeliveryRow[];
  retry: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const ok = <T>(body: T): RouteAnswer<T> => ({ status: 200, body });
const refuse = <T>(state: MachinesState, status: number, kind: string, error: string): MachinesStep<T> => ({ state, answer: { status, body: { status, kind, error, message: error } } });

const machinesOf = (state: MachinesState): Array<{ uuid: string; name: string }> => [
  { uuid: state.admin.uuid, name: state.admin.name },
  ...state.peers.map((p) => ({ uuid: p.registration.body.uuid, name: p.registration.body.name })),
];

/** `GET /notice-recipients-context`. */
export function noticeRecipientsContext(state: MachinesState): MachinesStep<NoticeRecipientsContextAnswer> {
  return {
    state,
    answer: ok({
      ok: true,
      adminMachine: { uuid: state.admin.uuid, name: state.admin.name },
      adminPublicKey: state.admin.publicKey,
      adminKeyId: state.admin.keyId,
      current: state.noticeRecipients ?? null,
      machines: machinesOf(state),
      recipients: state.peers.map((p) => p.registration),
      max: MAX_NOTICE_RECIPIENTS,
    }),
  };
}

const RULE = 'expected exactly {"signed": <signed list of notice recipients>, "documents": [<signed inbox document>...]}, nothing else: reload the page and save again';

function problem(body: unknown): string | undefined {
  if (!isObject(body) || Object.keys(body).length !== 2 || !('signed' in body) || !('documents' in body)) {
    return RULE;
  }
  const signed = body['signed'];
  if (!isObject(signed) || !isObject(signed['body']) || !Array.isArray(signed['body']['recipients']) || typeof signed['body']['serial'] !== 'number') {
    return `"signed" must be the signed list of notice recipients: ${RULE}`;
  }
  if (!Array.isArray(body['documents']) || !body['documents'].every(isObject)) {
    return `"documents" must be a list of signed documents: ${RULE}`;
  }
  return undefined;
}

/** `POST /notice-recipients`: the daemon keeps the list the page signed (a higher serial, only this machine and trusted peers), then the planned delivery to the peers. */
export function noticeRecipientsApply(state: MachinesState, body: NoticeRecipientsRequest): MachinesStep<NoticeRecipientsApplyAnswer> {
  const wrong = problem(body);
  if (wrong !== undefined) {
    return refuse(state, 400, 'bad_request', wrong);
  }
  const nothing = 'Nothing was installed or delivered';
  const reload = `${nothing}. Reload the page and save again`;
  const current = state.noticeRecipients ?? null;
  const incoming = body.signed;
  if (current !== null && !(incoming.body.serial > current.body.serial)) {
    return refuse(state, 409, 'stale-notice-recipients', `the list the page signed (serial ${String(incoming.body.serial)}) does not replace the one on this machine (serial ${current.body.serial}): the list of notice recipients changed since the page read it. ${reload}`);
  }
  const machines = machinesOf(state);
  const names = new Map(machines.map((m) => [m.uuid, m.name]));
  const chosen = incoming.body.recipients;
  if (chosen.length > MAX_NOTICE_RECIPIENTS) {
    return refuse(state, 422, 'bad-notice-recipients', `the list of notice recipients is refused (${chosen.length} recipients, at most ${MAX_NOTICE_RECIPIENTS}): choose fewer machines. ${nothing}`);
  }
  const stranger = chosen.find((u) => !names.has(u));
  if (stranger !== undefined) {
    return refuse(state, 422, 'bad-notice-recipients', `the list of notice recipients is refused (${stranger} is not this machine or a trusted peer): the page and this machine disagree about who is trusted here. ${reload}`);
  }
  const told = state.peers.map((p) => ({ uuid: p.registration.body.uuid, name: p.registration.body.name }));
  const seen = new Set<string>();
  for (const document of body.documents) {
    const inner = isObject(document['body']) ? document['body'] : {};
    const to = typeof inner['to'] === 'string' ? inner['to'] : '';
    const kind = typeof inner['kind'] === 'string' ? inner['kind'] : '';
    if (kind !== 'notice-recipients' || !told.some((m) => m.uuid === to)) {
      return refuse(state, 422, 'bad-document', `a document (${kind === '' ? 'no kind' : kind}, for machine ${to === '' ? 'unknown' : to}) is not one this list needs: the page and this machine disagree about who is trusted here, or the document was altered. ${reload}`);
    }
    if (seen.has(to)) {
      return refuse(state, 422, 'bad-document', `a document for machine ${to} was sent twice. ${reload}`);
    }
    seen.add(to);
  }
  const sorted = [...new Set(chosen)];
  const retry = `machine admin notify-to ${sorted.map((u) => names.get(u)).join(' ')}`.trimEnd();
  const delivery = plannedFor(state.plan, told, 'the list of notice recipients', retry, 'notice-recipients');
  const subject = { uuid: NOTICE_RECIPIENTS_SUBJECT_UUID, name: 'the list of notice recipients' };
  const next = retained({ ...state, noticeRecipients: incoming }, subject, { ...delivery, retry });
  return {
    state: next,
    answer: ok({ ok: true, serial: incoming.body.serial, recipients: sorted.map((u) => ({ uuid: u, name: names.get(u) as string })), changed: true, retry, ...delivery }),
  };
}
