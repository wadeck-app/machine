import { PEERS_NOT_REPORTED, selfAllowList } from './allowListText.js';
import { aliasesCellText } from './aliasCell.js';
import { nothingRetained, OFFLINE_REASON, offlineNext, offlineReport, retriedAnswer, retryUuid } from './deliveryRetryMock.js';
import type { DistributeAnswer, RouteAnswer, SignedDocumentWire, SignedRegistrationWire } from './routeContracts.js';

// The pure state machine of the Machines page (list, Revoke): what the local daemon of the admin machine holds, and what the four routes of the page answer from it. No
// React, no Node API, no import of another package (the mock of the page runs it in the browser). Every function takes the state and returns a NEW state with the
// answer: nothing is mutated. The refusal texts are the ones of the daemon (machine-cli `revokeFromPage.ts`) and the module backend (`machineRevoke.ts`,
// `index.ts`); what the backend never produces and this machine invents is marked `MOCK` below.

/** A peer this machine trusts, with what the Machines page shows of it. */
export interface PeerEntry {
  registration: SignedRegistrationWire;
  /** The key id of its identity key (fake in a seed). */
  keyId: string;
  /** `direct`: this machine reaches it now; `not-direct`: the probe failed; `unknown`: the probe has not reached it. */
  reachableState: 'direct' | 'not-direct' | 'unknown';
  reachable: string;
  /** Epoch seconds, as the module backend: the check (direct) or the last direct contact (not direct). */
  reachableSeenAt?: number;
  receivesNotices: boolean;
  listHeldText: string;
}

/** What the scenario plans for the delivery of a revocation to the peers that stay. */
export type RevokePlan = 'delivered' | 'partial' | 'offline' | 'failed' | 'relay-unreachable';

/** What the scenario plans for the delivery of a rename or of the network aliases; `mixed`: the first machine takes the documents directly, the others fail (so a retry shows). */
export type DeliveryPlan = RevokePlan | 'mixed';

/** The network aliases the daemon holds, signed (decision 116). */
export interface SignedAliasesWire {
  body: { v: 1; adminKeyId: string; serial: number; issuedAt: number; entries: Array<{ alias: string; uuid: string }> };
  signature: string;
}

/** The list of machines that receive request notices the daemon holds, signed (request-notices.md). Information only, never a right. */
export interface SignedNoticeRecipientsWire {
  body: { v: 1; adminKeyId: string; serial: number; issuedAt: number; recipients: string[] };
  signature: string;
}

export interface MachinesState {
  admin: { uuid: string; name: string; identityPublicKey: string; publicKey: string; keyId: string };
  /** The allow list THIS machine follows (daemon `list`): absent in a seed, read as `admin`. */
  policyMode?: 'admin' | 'local';
  /** MOCK memory of the serial this machine recorded for itself (identity nameSerial): absent in a seed (0), set when the admin machine is renamed (decision 120). */
  adminSerial?: number;
  /** The text of the encrypted admin key file served by `GET /admin-key`. */
  adminKeyFile: string;
  /** The trusted peers (this machine is not in the list). */
  peers: PeerEntry[];
  /** The revocations installed here. */
  revoked: Array<{ uuid: string; serial: number }>;
  /** Version (issuedAt) of the revocation list held here. */
  heldVersion: number;
  plan: DeliveryPlan;
  /** The network aliases held here (signed by the scenario key), or absent/null when none was ever signed. */
  networkAliases?: SignedAliasesWire | null;
  /**
   * The list of notice recipients held here (signed by the scenario key). `null`: none was ever signed (the page says what to run). Absent: the scenario does not model the
   * list, the `receivesNotices` flag of each peer says who receives notices.
   */
  noticeRecipients?: SignedNoticeRecipientsWire | null;
  /** MOCK memory of the daemon for a rename or an aliases delivery that failed (by subject uuid): what a retry delivers. */
  retainedDeliveries?: Record<string, { subject: { uuid: string; name: string }; machines: DeliveryRow[]; retry: string }>;
  /** MOCK memory of the daemon: the answer of a revocation whose delivery failed (by uuid of the revoked machine), so its documents are still to send again. Absent in a seed; set by `POST /revoke`. */
  retained?: Record<string, RevokeApplyAnswer>;
}

export interface MachineRow {
  uuid: string;
  name: string;
  self: boolean;
  role: string;
  aliasesText: string;
  allowList: string;
  allowListText: string;
  reachableState: string;
  reachable: string;
  reachableSeenAt?: number;
  receivesNotices: 'yes' | 'no';
  listHeldText: string;
  /** Named in leftAside of log-settings.json: the pages do not ask it anything by themselves. */
  leftAside?: boolean;
}

export interface MachinesAnswer {
  machines: MachineRow[];
  noticesText: string;
  /** What the daemon says when no list is known (and what to run), or why it cannot tell. */
  noticesNote?: string;
  reachableNote?: string;
  count: number;
  enrolled: boolean;
  /** This machine is alone on the network: what to do next (Markdown). */
  nextStep?: string;
  presenceNote: string;
}

export interface RevokeContextAnswer {
  ok: true;
  adminMachine: { uuid: string; name: string };
  adminPublicKey: string;
  adminKeyId: string;
  revoked: { uuid: string; name: string; serial: number; keyId: string };
  held: { entries: Array<{ uuid: string; serial: number }>; version: number };
  recipients: SignedRegistrationWire[];
  noticeRecipients: SignedDocumentWire | null;
}

export interface RevokeRequest {
  uuid: string;
  signed: Record<string, unknown>;
  documents: Array<Record<string, unknown>>;
  noticeRecipients: Record<string, unknown> | null;
}

export interface DeliveryRow {
  uuid: string;
  name: string;
  state: 'delivered' | 'inbox' | 'offline' | 'failed';
  code: string;
  reason: string;
  next: string;
}

export interface RevokeApplyAnswer {
  ok: true;
  revoked: { uuid: string; name: string };
  failed: boolean;
  report: object;
  text: { out: string; err: string };
  machines: DeliveryRow[];
  retry: string;
}

export interface MachinesStep<T> {
  state: MachinesState;
  answer: RouteAnswer<T>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const fail = (status: number, kind: string, error: string): RouteAnswer<never> => ({ status, body: { status, kind, error, message: error } });
const ok = <T>(body: T): RouteAnswer<T> => ({ status: 200, body });
const refuse = <T>(state: MachinesState, status: number, kind: string, error: string): MachinesStep<T> => ({ state, answer: fail(status, kind, error) });

const retryOf = (uuid: string): string => `machine admin resend ${uuid}`;
const PRESENCE_NOTE = 'Presence and addresses are not shown on this page: run machine list for the relay view.';
/** What the page says when this machine is alone on the network (Markdown: the command is code). The same text as the real route (backend/index.ts). */
export const NEXT_STEP = 'No other machine yet. Run `machine join` on the new machine, then approve it on the Candidacies page.';

/** The Aliases cell of a machine, as the daemon list builds it: the network aliases (admin-signed) that point to it, plain (`aliasesCellText`). */
function aliasesOf(state: MachinesState, uuid: string): string {
  return aliasesCellText((state.networkAliases?.body.entries ?? []).filter((e) => e.uuid === uuid).map((e) => e.alias));
}

/** The wording of the daemon when it holds no list of notice recipients (machine-cli `noticeHolders`, admin machine). */
const NO_LIST_NOTE = 'no list of request-notice recipients is signed here yet: run `machine admin notify-to <machine>...` (or any `machine admin allow`) on this machine';

/** `GET /machines`. */
export function listMachines(state: MachinesState): MachinesStep<MachinesAnswer> {
  const held = state.noticeRecipients;
  // A scenario that models the list (`noticeRecipients` set, or null for none): the list says who receives. Else the flag of each peer does (this machine always).
  const receives = (uuid: string, flag: boolean): 'yes' | 'no' => ((held === undefined ? flag : held !== null && held.body.recipients.includes(uuid)) ? 'yes' : 'no');
  const own = selfAllowList(state.policyMode ?? 'admin');
  const self: MachineRow = { uuid: state.admin.uuid, name: state.admin.name, self: true, role: 'this machine', aliasesText: aliasesOf(state, state.admin.uuid), allowList: own.cell, allowListText: own.text, reachableState: 'self', reachable: 'this machine', receivesNotices: receives(state.admin.uuid, true), listHeldText: 'holds the list' };
  const peers = state.peers.map((p): MachineRow => ({
    uuid: p.registration.body.uuid,
    name: p.registration.body.name,
    self: false,
    role: 'peer',
    aliasesText: aliasesOf(state, p.registration.body.uuid),
    allowList: PEERS_NOT_REPORTED.cell,
    allowListText: `${PEERS_NOT_REPORTED.cell}: ${PEERS_NOT_REPORTED.reason}`,
    reachableState: p.reachableState,
    reachable: p.reachable,
    ...(p.reachableSeenAt !== undefined ? { reachableSeenAt: p.reachableSeenAt } : {}),
    receivesNotices: receives(p.registration.body.uuid, p.receivesNotices),
    listHeldText: p.listHeldText,
  }));
  const receivers = [self, ...peers].filter((m) => m.receivesNotices === 'yes').map((m) => m.name);
  const serial = held === undefined || held === null ? 1 : held.body.serial;
  return {
    state,
    answer: ok({
      machines: [self, ...peers],
      noticesText: held === null ? '' : `Request notices go to ${receivers.length === 0 ? 'nobody (the list is empty)' : receivers.join(', ')} (list serial ${serial}).`,
      ...(held === null ? { noticesNote: NO_LIST_NOTE } : {}),
      count: peers.length + 1,
      enrolled: true,
      ...(peers.length === 0 ? { nextStep: NEXT_STEP } : {}),
      presenceNote: PRESENCE_NOTE,
    }),
  };
}

/** `GET /admin-key`. */
export function machinesAdminKey(state: MachinesState): MachinesStep<{ file: string }> {
  return { state, answer: ok({ file: state.adminKeyFile }) };
}

/** `GET /admin-identity` (pairing the signer extension): the pinned admin key, whatever the policy mode of this machine (MACH-242). */
export function machinesAdminIdentity(state: MachinesState): MachinesStep<{ adminKeyId: string; adminPublicKey: string }> {
  return { state, answer: ok({ adminKeyId: state.admin.keyId, adminPublicKey: state.admin.publicKey }) };
}

/** Why a machine this one does not trust cannot be revoked: already revoked here, or not a peer at all (daemon `untrusted`). */
function untrusted<T>(state: MachinesState, uuid: string, nothing: string): MachinesStep<T> {
  const entry = state.revoked.find((e) => e.uuid === uuid);
  if (entry !== undefined) {
    return refuse(state, 409, 'not-trusted', `machine ${uuid} is already revoked on this machine (serial ${entry.serial}), so there is nothing to sign. To send the revocation to the other machines again, run \`${retryOf(uuid)}\` in a terminal`);
  }
  return refuse(state, 409, 'not-trusted', `machine ${uuid} is not a trusted peer of this machine (see the Machines page, or \`machine status\`): only a machine this one trusts can be revoked. ${nothing}`);
}

/** `GET /revoke-context/:uuid`. */
export function revokeContext(state: MachinesState, uuid: string): MachinesStep<RevokeContextAnswer> {
  if (!UUID.test(uuid)) {
    return refuse(state, 400, 'bad_request', 'expected the uuid of the machine to revoke in the path: /revoke-context/<uuid>');
  }
  if (uuid === state.admin.uuid) {
    return refuse(state, 409, 'self', `"${state.admin.name}" is the admin machine itself: it cannot revoke itself from this page (the network would lose its admin machine). Nothing was signed`);
  }
  const peer = state.peers.find((p) => p.registration.body.uuid === uuid);
  if (peer === undefined) {
    return untrusted(state, uuid, 'Nothing was signed');
  }
  return {
    state,
    answer: ok({
      ok: true,
      adminMachine: { uuid: state.admin.uuid, name: state.admin.name },
      adminPublicKey: state.admin.publicKey,
      adminKeyId: state.admin.keyId,
      revoked: { uuid, name: peer.registration.body.name, serial: peer.registration.body.serial, keyId: peer.keyId },
      held: { entries: state.revoked.map((e) => ({ ...e })), version: state.heldVersion },
      recipients: state.peers.filter((p) => p.registration.body.uuid !== uuid).map((p) => p.registration),
      // MOCK: the seeds hold no list of notice recipients; the page then signs `[this machine]`.
      noticeRecipients: null,
    }),
  };
}

const APPLY_RULE = 'expected exactly {"uuid": "<uuid>", "signed": <signed revocation list>, "documents": [<signed inbox document>...], "noticeRecipients": <signed list, or null>}, nothing else: reload the page and revoke again';

/** The sentence that says why `body` is not a revocation to apply (module backend `machineRevoke.ts` parseApply), or undefined. */
function applyProblem(body: unknown): string | undefined {
  if (!isObject(body) || Object.keys(body).length !== 4 || !('uuid' in body) || !('signed' in body) || !('documents' in body) || !('noticeRecipients' in body)) {
    return APPLY_RULE;
  }
  if (typeof body['uuid'] !== 'string' || !UUID.test(body['uuid'])) {
    return `"uuid" is not the uuid of the machine to revoke: ${APPLY_RULE}`;
  }
  if (!isObject(body['signed'])) {
    return `"signed" must be the signed revocation list: ${APPLY_RULE}`;
  }
  if (!Array.isArray(body['documents']) || !body['documents'].every(isObject)) {
    return `"documents" must be a list of signed documents: ${APPLY_RULE}`;
  }
  if (body['noticeRecipients'] !== null && !isObject(body['noticeRecipients'])) {
    return `"noticeRecipients" must be a signed list or null: ${APPLY_RULE}`;
  }
  return undefined;
}

/** The report of the delivery the scenario plans for the peers that stay (`stay`) once `revoked` is removed. MOCK: the daemon's CLI texts, hand-written. */
function planned(plan: RevokePlan, revoked: PeerEntry, stay: PeerEntry[]): Omit<RevokeApplyAnswer, 'ok' | 'revoked' | 'retry'> {
  const uuid = revoked.registration.body.uuid;
  const retry = retryOf(uuid);
  const row = (p: PeerEntry, state: DeliveryRow['state'], code: string, reason: string, next: string): DeliveryRow => ({ uuid: p.registration.body.uuid, name: p.registration.body.name, state, code, reason, next });
  const names = stay.map((p) => p.registration.body.name);
  const stands = `[warn] the revocation stands: nothing was undone. The machines above do not know it yet (they learn it when the document reaches them). Run \`${retry}\` to send what is missing; it is safe to run again`;
  if (plan === 'delivered' || stay.length === 0 && plan !== 'relay-unreachable') {
    return {
      failed: false,
      report: {},
      text: { out: stay.length === 0 ? '[ok] no other peer to inform\n' : `${names.map((n) => `[ok] Delivered directly to ${n} (installed, 0.1 s)`).join('\n')}\n`, err: '' },
      machines: stay.map((p) => row(p, 'delivered', 'direct', 'took the documents directly', 'nothing to do')),
    };
  }
  if (plan === 'offline') {
    // No relay: the peers that stay cannot be reached, the revocation stands here, nobody keeps the document for them.
    const offline = offlineReport(stay.map((p) => ({ name: p.registration.body.name, kind: 'revocation' })), 'the revocation', retry);
    return { failed: false, report: {}, text: { out: '', err: offline.err }, machines: stay.map((p) => row(p, 'offline', 'unreachable', OFFLINE_REASON, offlineNext(p.registration.body.name, retry))) };
  }
  if (plan === 'partial') {
    return {
      failed: false,
      report: {},
      text: { out: `[ok] ${stay.length} document(s) stored by the relay for ${stay.length} machine(s)\n`, err: '' },
      machines: stay.map((p) => row(p, 'inbox', 'unreachable', 'offline', 'installs by itself when it is back, nothing to do')),
    };
  }
  const why = plan === 'failed' ? 'the relay refused the document' : 'the relay is unreachable';
  const lines = [...stay.map((p) => `[error] ${p.registration.body.name} (${p.registration.body.uuid}): revocation document not stored: ${why}`), ...(plan === 'relay-unreachable' ? [`[error] ${revoked.registration.body.name} (${uuid}): not removed from the relay: ${why}`] : []), stands];
  return {
    failed: true,
    report: {},
    text: { out: '', err: `${lines.join('\n')}\n` },
    machines: [
      ...stay.map((p) => row(p, 'failed', 'not-stored', 'documents not stored', `run \`${retry}\``)),
      ...(plan === 'relay-unreachable' ? [row(revoked, 'failed', 'not-stored', 'not removed from the relay', `run \`${retry}\``)] : []),
    ],
  };
}

/** `POST /revoke`: the daemon installs the list (the peer is no longer trusted here), then the planned delivery. */
export function revokeApply(state: MachinesState, body: RevokeRequest): MachinesStep<RevokeApplyAnswer> {
  const problem = applyProblem(body);
  if (problem !== undefined) {
    return refuse(state, 400, 'bad_request', problem);
  }
  if (body.uuid === state.admin.uuid) {
    return refuse(state, 409, 'self', `"${state.admin.name}" is the admin machine itself: it cannot be revoked from this page. Nothing was installed`);
  }
  const peer = state.peers.find((p) => p.registration.body.uuid === body.uuid);
  if (peer === undefined) {
    return untrusted(state, body.uuid, 'Nothing was installed');
  }
  const stay = state.peers.filter((p) => p.registration.body.uuid !== body.uuid);
  const next: MachinesState = {
    ...state,
    peers: stay,
    revoked: [...state.revoked, { uuid: body.uuid, serial: peer.registration.body.serial }],
    heldVersion: state.heldVersion + 1,
  };
  const answer: RevokeApplyAnswer = { ok: true, revoked: { uuid: body.uuid, name: peer.registration.body.name }, retry: retryOf(body.uuid), ...planned(state.plan === 'mixed' ? 'failed' : state.plan, peer, stay) };
  // The daemon keeps the documents of a delivery that failed (in memory) for the retry; a delivery that did not fail leaves nothing.
  const { [body.uuid]: _forgotten, ...others } = state.retained ?? {};
  return { state: { ...next, retained: answer.failed || answer.machines.some((m) => m.state === 'offline') ? { ...others, [body.uuid]: answer } : others }, answer: ok(answer) };
}

/** `POST /delivery-retry`: the first retry after a failed revocation delivers everything and removes the revoked machine from the relay; with nothing retained the daemon refuses (409, same words). */
export function retryDelivery(state: MachinesState, body: unknown): MachinesStep<DistributeAnswer> {
  const parsed = retryUuid(body);
  if (!('uuid' in parsed)) {
    return { state, answer: parsed };
  }
  const other = state.retainedDeliveries?.[parsed.uuid];
  if (other !== undefined) {
    const { [parsed.uuid]: _done, ...left } = state.retainedDeliveries ?? {};
    return { state: { ...state, retainedDeliveries: left }, answer: ok(retriedAnswer(other)) };
  }
  const first = state.retained?.[parsed.uuid];
  if (first === undefined) {
    return { state, answer: nothingRetained(parsed.uuid) };
  }
  const { [parsed.uuid]: _delivered, ...rest } = state.retained ?? {};
  return { state: { ...state, retained: rest }, answer: ok(retriedAnswer({ subject: first.revoked, machines: first.machines, retry: first.retry }, parsed.uuid)) };
}
