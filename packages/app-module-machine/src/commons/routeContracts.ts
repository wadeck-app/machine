// The wire contracts of the Candidacies routes (request and answer of every route the page calls), BROWSER-SAFE: no import at all, so the mock of the page
// (dsl-scenarios) and the page can use them without pulling a Node module. The real types live in Node-only modules of the backend, so they are re-declared here;
// `src/backend/scenarioSeeds/routeContracts.test.ts` proves at compile time (typecheck) that each one is assignable to / from the real type, so they cannot drift.
//
// Not a route: `GET /approval-codes` does not exist in the backend. The kept security codes ride `GET /candidacies` (`approvals`); only `POST /approval-codes` exists.

/** The body of every error answer (backend `errorBody.ts`). `message` repeats `error`: the shell shows `message`. */
export interface ErrorBody {
  status: number;
  kind: string;
  error: string;
  message: string;
}

/** What the relay list proves of one candidacy, after the backend review (backend `candidacies.ts` CandidacyListView). */
export interface CandidacyView {
  id: string;
  name: string;
  hostname: string;
  observedIp: string;
  uuid: string | undefined;
  /** Epoch seconds. */
  createdAt: number | undefined;
  expiresAt: number | undefined;
  relayStatus: string | undefined;
  ageSeconds: number | undefined;
  uuidBound: boolean | undefined;
  boundTokenLabel: string | undefined;
  boundToCandidateToken: boolean | undefined;
  rebind: boolean;
  /** The allow list the candidate says it chose (an unsigned intent, decision 135). Undefined: not declared. */
  policyMode: 'admin' | 'local' | undefined;
  policyModeUnusable: boolean;
  bindingNote: string | undefined;
  /** Recomputed by the backend from the key and random; undefined when it cannot be. */
  code: string | undefined;
  identityPublicKey: string | undefined;
  random: string | undefined;
  problems: string[];
}

/** A row of `GET /candidacies` (backend `index.ts` `candidacyRow`: not exported, so the assignability is checked on the route output, see the test). */
export interface CandidacyRow extends CandidacyView {
  ageText: string;
  bindingText: string;
  statusText: string;
  canDecide: boolean;
  canApprove: boolean;
}

export type TimelineStatus = 'done' | 'current' | 'todo' | 'unrecorded';

export interface TimelineStepRow {
  id: string;
  title: string;
  status: TimelineStatus;
  info: string;
  description?: string;
}

/** The security code of an approval made from the page, kept to be read again (backend `approvalCodes.ts`). */
export interface ApprovalReminder {
  uuid: string;
  name: string;
  code: string;
  ageText: string;
}

export interface CandidaciesAnswer {
  candidacies: CandidacyRow[];
  count: number;
  timeline: TimelineStepRow[];
  timelineNote: string;
  approvals: ApprovalReminder[];
  approvalsProblem: string;
}

/** `GET /admin-key`: the encrypted key file as text (JSON of an `AdminKeyEnvelope`), for the page to unlock. */
export interface AdminKeyAnswer {
  file: string;
}

export interface RegistrationBodyWire {
  v: 1;
  uuid: string;
  name: string;
  identityPublicKey: string;
  serial: number;
  validFrom: number;
  validTo: number;
  adminKeyId: string;
}

export interface SignedRegistrationWire {
  body: RegistrationBodyWire;
  signature: string;
}

/** A signed document the page only forwards (the notice recipients list, an inbox document): opaque here. */
export interface SignedDocumentWire {
  body: object;
  signature: string;
}

/** `GET /approve-context/:uuid` (daemon command `approveContext`). */
export interface ApproveContextAnswer {
  ok: true;
  adminMachine: { uuid: string; name: string; identityPublicKey: string };
  adminPublicKey: string;
  adminKeyId: string;
  candidate: { trusted: boolean; name?: string; identityPublicKey?: string; revokedSerial?: number };
  others: SignedRegistrationWire[];
  noticeRecipients: SignedDocumentWire | null;
  /** The admin-signed network aliases stored on the admin machine (decision 116), or null: the page seals them as they are to the new machine. */
  aliases: SignedDocumentWire | null;
}

/** `POST /candidacies/:id/approve`: what the page signed and sealed (backend `candidacyApprove.ts`). */
export interface ApproveRequest {
  approval: { v: 2; random: string; sealed: string };
  adminImport: Record<string, unknown> | null;
}

export interface ApproveAnswer {
  ok: true;
  id: string;
  message: string;
  imported?: { uuid: string; name: string };
}

export interface RejectAnswer {
  ok: true;
  id: string;
  message: string;
}

/** `POST /approve-distribute`. */
export interface DistributeRequest {
  candidateUuid: string;
  documents: Array<Record<string, unknown>>;
  noticeRecipients: Record<string, unknown> | null;
  /** The id of the machine of the acceptance window ("Add a machine"): its documents ride its introduction session. Absent for a relay candidacy. */
  introductionId?: string;
}

/** `offline`: no relay keeps the documents and the machine cannot be reached now: signed and recorded here, not delivered yet; Retry delivery (or the command) delivers it while it is online. */
export type DeliveryState = 'delivered' | 'inbox' | 'offline' | 'failed';

export interface DeliveryMachineWire {
  uuid: string;
  name: string;
  state: DeliveryState;
  code: string;
  reason: string;
  /** The cause when the machine ANSWERED with a refusal (refused, older build, incompatible answer) or a document was not stored: one line, 200 characters at most. */
  cause?: string;
  next: string;
}

/** The answer of the daemon command `approveDistribute` when it ran (machine-cli `approveDistribute.ts`). `report` is the raw CLI report: the page does not read it. */
export interface DistributeAnswer {
  ok: true;
  subject: { uuid: string; name: string };
  failed: boolean;
  report: object;
  text: { out: string; err: string };
  machines: DeliveryMachineWire[];
  retry: string;
}

/**
 * The answer of `POST /delivery-retry`: a `DistributeAnswer`, plus `stillOffline` (present only when not empty) naming the machines that this retry could not reach either: nothing was delivered to them,
 * their entry in `machines` says "still offline" and the retained documents wait for the next retry (#279).
 */
export interface RetryDeliveryAnswerWire extends DistributeAnswer {
  stillOffline?: Array<{ uuid: string; name: string }>;
}

/**
 * `POST /delivery-retry`: sends again the documents an approval or a revocation could not store, without a passphrase. `uuid` is the machine the approval or the
 * revocation was about (`DistributeAnswer.subject.uuid`). The answer is a `DistributeAnswer` (same shape, ALL the machines told: one delivered earlier stays delivered).
 * Refusals (`ErrorBody.kind` is the daemon reason; the message names cause and fix): 400 `bad-payload`, 409 `nothing-retained` (the daemon keeps the documents in memory
 * only: lost after a restart and after a success; the CLI `machine admin distribute <uuid>` asks the passphrase), 409 `no-admin-key`, 409 `no-admin-token`,
 * 409 `not-initialized`, 422 `bad-document` (a kept document expired: use the CLI).
 */
export interface RetryDeliveryRequest {
  uuid: string;
}

/**
 * `POST /admin-action-failed` (decision 125): the page reports an admin action that failed in the browser (derivation, signature) or when posted, so that it leaves ONE line in the
 * audit log of this machine, labelled `reported by the page`. Bounded text only: never a passphrase, a key, a signature or a signed document (an unknown field is a 400). `via` is set by
 * the module. Refusals (`ErrorBody.kind` is the daemon reason): 400 `bad-payload`, 429 `rate-limited` (20 a minute), 503 `audit-unavailable` (the audit log cannot take the line).
 */
export interface AdminActionFailedRequest {
  action: string;
  stage: 'derive' | 'sign' | 'send' | 'apply' | 'unknown';
  reason: string;
  message: string;
  target?: { uuid?: string; name?: string };
  shell?: string;
  command?: string;
}

/** `POST /approval-codes`: the page hands over the code it just showed. */
export interface ApprovalCodeRequest {
  uuid: string;
  name: string;
  code: string;
}

export interface OkAnswer {
  ok: true;
}

/** A signed document as the page and the mock carry it (the real type is `SignedPolicy`: the page verifies it against the pinned admin key before it builds on it). */
export interface SignedPolicyLoose {
  body: { target: string; version: number; baseVersion: number; defaults: unknown[] };
  signature: string;
}

/** `POST /policy-read` (MACH-174): the read the page signed with the admin key IN THE BROWSER, for the machine to read. */
export interface PolicyReadRequest {
  machine: string;
  request: { body: Record<string, unknown>; signature: string };
}

/** `POST /policy-read`: a verified base (`read: true`), or a target that cannot answer (`read: false`: a STATE with the fix and the copy held here, never an error). */
export type PolicyReadAnswerWire =
  | { ok: true; read: true; target: { uuid: string; name: string }; version: number; highestSeen: number; current: SignedPolicyLoose | null; notes: string[]; cache: { change: string } }
  | { ok: true; read: false; target: { uuid: string; name: string }; reason: 'unreachable' | 'peer-too-old'; message: string; fix: string; notes: string[]; copy: { version: number; current: SignedPolicyLoose | null } };

/** What a route answers: a status and a body (the success body, or an `ErrorBody` for any 4xx or 5xx). */
export interface RouteAnswer<T> {
  status: number;
  body: T | ErrorBody;
}

/** Every route of the Candidacies page: its request (path parameter, body) and its success answer. */
export interface RouteContracts {
  'GET /candidacies': { request: Record<string, never>; answer: CandidaciesAnswer };
  'GET /admin-key': { request: Record<string, never>; answer: AdminKeyAnswer };
  'GET /approve-context/:uuid': { request: { uuid: string }; answer: ApproveContextAnswer };
  'POST /candidacies/:id/approve': { request: { id: string; body: ApproveRequest }; answer: ApproveAnswer };
  'POST /candidacies/:id/reject': { request: { id: string; name?: string }; answer: RejectAnswer };
  'POST /approve-distribute': { request: { body: DistributeRequest }; answer: DistributeAnswer };
  'POST /approval-codes': { request: { body: ApprovalCodeRequest }; answer: OkAnswer };
  'POST /delivery-retry': { request: { body: RetryDeliveryRequest }; answer: RetryDeliveryAnswerWire };
  'POST /admin-action-failed': { request: { body: AdminActionFailedRequest }; answer: OkAnswer };
  // Not the Candidacies page: the Allow flow of the Requests page, listed here because its mock answer is guarded against the real one in routeContracts.test.ts.
  'POST /policy-read': { request: { body: PolicyReadRequest }; answer: PolicyReadAnswerWire };
  'GET /networks': { request: Record<string, never>; answer: NetworksAnswer };
  'POST /networks/switch': { request: { body: SwitchNetworkRequest }; answer: SwitchNetworkAnswer };
}

export type RouteKey = keyof RouteContracts;

/** One peer pinned in a network (`GET /networks`; backend `networks.ts` NetworkPeer plus the name the daemon knows, else the uuid). */
export interface NetworkPeerWire {
  uuid: string;
  name: string;
  addresses: string[];
}

export interface NetworkWire {
  name: string;
  /** Base name of the file (`connections-home.json`). */
  file: string;
  active: boolean;
  exists: boolean;
  /** The file cannot be read (the cause and the fix); the network is listed anyway. */
  problem?: string;
  peers: NetworkPeerWire[];
}

export interface NetworkReachabilityWire {
  uuid: string;
  name: string;
  state: string;
  text: string;
  /** Epoch seconds of the last check by the daemon. */
  checkedAt?: number;
}

/** `GET /networks`: the networks of this machine, the reachability the daemon knows now (or why it does not say), and the two things done in the CLI. */
export interface NetworksAnswer {
  active: string;
  networks: NetworkWire[];
  reachability: { known: boolean; peers: NetworkReachabilityWire[]; note?: string };
  commands: { copy: string; pin: string };
  /** Epoch seconds, the clock of the module. */
  now: number;
}

/** `POST /networks/switch`: `from` is the network the page showed as active (a stale page is refused with 409). */
export interface SwitchNetworkRequest {
  network: string;
  from: string;
}

export interface SwitchNetworkAnswer {
  ok: true;
  active: string;
  was: string;
  changed: boolean;
  /** Epoch seconds: a reachability checked before it was made with the old addresses. */
  switchedAt: number;
}

/**
 * `GET /extension-install`: where the signer extension lives and what the module can do about it. `expectedVersion` is the build of the repository, else the prebuilt one that ships
 * with the module (`versionProblem` when neither). `installedVersion` is the build the folder holds now. `canRefresh` false comes with `refreshProblem` (cause and fix).
 */
export interface ExtensionInstallAnswer {
  outFolder: string;
  repoRoot?: string;
  expectedVersion?: string;
  versionProblem?: string;
  installedVersion?: string;
  installedProblem?: string;
  canRefresh: boolean;
  refreshProblem?: string;
}

/**
 * `POST /extension-refresh` (the "Update the extension" button): body `{ origin }` (the address of the page), rewrites the extension folder. Refusals (`ErrorBody.kind`): 400 `bad_origin`,
 * 403 `module_header`, 409 `no_extension_build`, 500 `prebuilt_damaged`, `build_failed`, `write_failed`. The extension still has to be reloaded at chrome://extensions.
 */
export interface ExtensionRefreshAnswer {
  ok: true;
  folder: string;
  version: string;
  previousVersion?: string;
  source: 'prebuilt' | 'repository';
}

/**
 * `GET /extension-open` (the "Open chrome://extensions" link, a real anchor): starts Chrome on the machine where the module runs on `chrome://extensions/?id=<signer id>`. NO input: the
 * address is built by the module. Served only when the request header `Sec-Fetch-Site` is `same-origin` or `none`; any other value, or none, is a 403 and nothing starts. The answer is an
 * HTML page (what a new tab shows): one line when Chrome was asked, otherwise the reason and the steps to do it by hand (404 chrome_not_found, 501 unsupported_os, 502 launch_failed, 403).
 */
export type ExtensionOpenAnswer = string;
