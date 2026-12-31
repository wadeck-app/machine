import { machinesAdminKey, listMachines, type MachinesState } from './machinesState.js';
import { allowedKeys, emptySetsState, resolveSetStep, setRowsOf, type SetSeed, type SetsState } from './machinesRequestsSets.js';
import { nothingRetained, offlineNext, OFFLINE_REASON, retryUuid } from './deliveryRetryMock.js';
import type { ErrorBody, PolicyReadAnswerWire, RetryDeliveryAnswerWire } from './routeContracts.js';
import readBases from './scenarioSeeds/policy-read-bases.json';

// The Requests page on mock data (dev-only scenarios, decision 74): this machine (midgard2, the admin machine) and its two trusted peers, each holding requests that
// other machines asked it to run. The pure state machine behind GET /requests, POST /requests/remote, POST /deny, GET /allow/:machine and POST /allow. It answers what
// the real routes answer (the page parses the same shapes: proved in machinesRequestsMock.test.ts). BROWSER-SAFE: no import of another package, no Node API.

export type PeerMode = 'answers' | 'unreachable' | 'too-old';

/** One field of a closed list, same shape as `InputField` of machine-core (the actor mock test checks every seed with the real rules). */
export interface SeedField {
  key: string;
  type: { kind: string; values?: string[]; min?: number; max?: number; fields?: SeedField[] };
  optional?: true;
}

export interface HeldSeed {
  id: string;
  /** The machine that asked. */
  peerUuid: string;
  peerName: string;
  shell: string;
  command: string;
  /** Seconds the hold lasts from the start of the scenario. */
  ttlSeconds: number;
  askedSecondsAgo: number;
  /** The stdin the caller declared for the request (same shape as the wire `inputDecl`): the cards, the dialog and the bars say the Allow accepts it. */
  inputDecl?: { format: 'text' | 'json'; maxBytes: number; chars: string[]; fields?: SeedField[] };
  /** MACH-329: a sample actor and stdin payload (no real request has them): the page marks the row as sample and signs nothing of it. */
  actorSample?: { actor: string; payload?: string };
}

export interface PendingSeed {
  peerUuid: string;
  peerName: string;
  shell: string;
  command: string;
  count: number;
  /** Seconds before the start of the scenario at which it was last refused (default 240: "4 min ago"). */
  lastSeenAgoSeconds?: number;
}

export interface RequestsMachineSeed {
  mode: PeerMode;
  /** The policy mode the machine reports (default admin). In local the machine manages its own allow list: the rows tell to run the command ON it (MACH-161). */
  policyMode?: 'admin' | 'local';
  held: HeldSeed[];
  pending: PendingSeed[];
  /** More refused groups than `pending` (the answer is cut): `pendingTotal` > `pending.length` says so. */
  pendingTotal?: number;
  /** The sets of commands this machine holds (allow-set-request.md); none by default. */
  sets?: SetSeed[];
  /** The machine could not read its sets (the sentence it reports); empty by default. */
  setsError?: string;
  /**
   * The machine answers the list of its requests but cannot be reached when an Allow is delivered (it went offline meanwhile; no relay keeps the policy). `retries`: what each
   * Retry delivery finds, in order (the last one repeats); `nothing-retained`: the daemon forgot the policy (it restarted), the first retry is the 409.
   */
  allowOffline?: { retries: Array<'still-offline' | 'delivered'> | 'nothing-retained'; /** The cause is a wake attempt that got no answer: the machine is ASLEEP, not just offline (machine-core offlineKindOf). */ asleep?: true };
  /**
   * The Allow is signed and the machine ANSWERS the delivery and refuses (T2, allow-flow-ux.md): `stale-base` (it moved to version 7 after the read), `install-refused` (it refuses the document for
   * another reason). The sentences are those of machine-core deliveryFailureSentence (the contract test of requestsMock.test.ts reads them back with parseDeliveryFailure).
   */
  allowFailure?: 'stale-base' | 'install-refused';
  /**
   * What reading the policy of this machine (`POST /policy-read`, MACH-174) answers; default: `fresh` (version 4, signed by the scenario key), or what the listing mode says (`unreachable`,
   * `too-old` -> `old-build`). `none`: the machine holds no policy (version 0). `stale`: the read is fine and the Allow is then refused (the machine moved on to version 5).
   * `copy: 'held'`: this machine also holds a copy of version 3 (the Allow context carries it): what the choice to sign on the last verified copy builds on. `copy: 'current'`: the copy IS the
   * policy read (version 4), the case of the Allowed page, which lists the copy held here.
   */
  policyRead?: { mode: 'fresh' | 'none' | 'unreachable' | 'old-build' | 'stale'; copy?: 'held' | 'current' };
}

/** A policy Allow the daemon retained for Retry delivery (in memory, by target uuid), and how many retries it has had. */
export interface RetainedPolicy {
  name: string;
  version: number;
  retry: string;
  attempts: number;
}

export interface RequestsState {
  machines: MachinesState;
  /** Epoch milliseconds of the start: the held requests count down from it. */
  startedAtMs: number;
  /** By machine uuid (this machine included). */
  byMachine: Record<string, RequestsMachineSeed>;
  /** Deny is refused by the target (this machine is not one of its notice recipients). */
  denyRefused: boolean;
  /** Request ids answered (allowed or denied) so far. */
  gone: string[];
  /** What other machines reported (the notices of the page, same shape as the backend sends); none by default. */
  notices?: NoticeSeed[];
  /** The held requests of other machines past their deadline with no end notice (the Expired section); none by default. */
  expired?: NoticeSeed[];
  /** What the sets of commands went through (marks, denials, entries signed); starts empty. */
  setsState?: SetsState;
  /** The audit-log rows of this machine (newest first), `agoSeconds` before the start of the scenario; none by default. */
  history?: HistorySeedRow[];
  /** The policies the daemon holds for Retry delivery (a page Allow to an offline machine), by target uuid; none by default. */
  retainedPolicies?: Record<string, RetainedPolicy>;
}

/** One audit-log row as the backend sends it (made-up): the optional fields are the tooltips and the Kind tone of the real page (explainHistory of machine-core). */
export interface HistorySeedRow {
  agoSeconds: number;
  peerText: string;
  kind: string;
  text: string;
  kindTitle?: string;
  kindTone?: 'default' | 'info' | 'success' | 'warning' | 'danger';
  textTitle?: string;
}

/** A notice as the backend sends it (`NoticeData` of dsl-lib-machine). */
export interface NoticeSeed {
  id: string;
  machine: string;
  machineName: string;
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  commandTruncated: boolean;
  state: 'held' | 'refused';
  secondsLeft: number | null;
  receivedAt: number;
}

export interface RequestsStep<T> {
  state: RequestsState;
  answer: { status: number; body: T | ErrorBody };
}

const ok = <T>(body: T): { status: number; body: T } => ({ status: 200, body });
const err = (status: number, kind: string, message: string): { status: number; body: ErrorBody } => ({ status, body: { status, kind, error: message, message } });

const AGO = (s: number): string => (s < 5 ? 'now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`);

const isLocal = (seed: RequestsMachineSeed): boolean => seed.policyMode === 'local';
// The wording of the real backend (requests.ts nextWhere / machine-core allowCommand).
// Copy of machine-core `shellQuote` (browser-safe file: no import of the barrel), so the command reads as the real one.
const quoted = (c: string): string => (/^[A-Za-z0-9_\-./:=@%+,]+$/.test(c) ? c : !/["$`\\]/.test(c) ? `"${c}"` : !c.includes("'") ? `'${c}'` : `"${c.replace(/(["$`\\])/g, "\\$1")}"`);
const allowCommandOf = (seed: RequestsMachineSeed, name: string, shell: string, command: string): string => (isLocal(seed) ? `machine policy allow --shell ${shell} -- ${quoted(command)}` : `machine admin allow ${name} --shell ${shell} -- ${quoted(command)}`);
const nextWhereOf = (seed: RequestsMachineSeed, name: string): string => (isLocal(seed) ? `Run it on ${name}: it manages its own allow list and asks its local passphrase.` : 'Run it on the admin machine (the one that holds the admin key): it allows the command for every peer.');
const LOCAL_NOTE = (name: string): string => `${name} manages its own allow list (policy mode local): an admin signature would be refused. Run the command shown in each row on ${name} (\`machine policy allow\`, it asks the local passphrase).`;

// Copy of machine-core `localModeSetNotice` (requestsLocalModeMock.test.ts compares the two).
const LOCAL_SET_NOTE = (name: string): string =>
  `${name} manages its own allow list (policy mode local): an admin signature would be refused, so this set is decided on ${name} itself, from the CLI (not on this page yet). Approve it there with \`machine policy allow-set <set-id> --entries <numbers> | --all-entries\` (one review, the local passphrase, one policy), or refuse it with \`machine policy deny-set <set-id>\` (no passphrase). \`machine policy delegate\` gives the whole list back to the admin.`;

function rowsOf(seed: RequestsMachineSeed, machine: { uuid: string; name: string }, state: RequestsState, nowMs: number) {
  const elapsed = Math.floor((nowMs - state.startedAtMs) / 1000);
  const waiting = seed.held
    .filter((h) => !state.gone.includes(h.id) && h.ttlSeconds - elapsed > 0)
    .map((h) => ({
      id: h.id,
      peerText: h.peerName,
      peer: h.peerUuid,
      shell: h.shell,
      command: h.command,
      secondsLeft: Math.max(0, h.ttlSeconds - elapsed),
      askedText: AGO(h.askedSecondsAgo + elapsed),
      askedSecondsAgo: h.askedSecondsAgo + elapsed,
      countText: 'waiting now',
      nextCommand: allowCommandOf(seed, machine.name, h.shell, h.command),
      nextWhere: nextWhereOf(seed, machine.name),
      ...(h.inputDecl !== undefined ? { inputDecl: h.inputDecl } : {}),
      ...(h.actorSample !== undefined ? { actorSample: h.actorSample } : {}),
    }))
    .sort((a, b) => a.secondsLeft - b.secondsLeft);
  const pending = seed.pending.map((g) => ({
    peerText: g.peerName,
    peer: g.peerUuid,
    shell: g.shell,
    command: g.command,
    countText: `${g.count} time${g.count === 1 ? '' : 's'}`,
    firstSeenText: '2 h ago',
    lastSeenText: g.lastSeenAgoSeconds === undefined ? '4 min ago' : AGO(g.lastSeenAgoSeconds),
    lastSeenAt: Math.floor(state.startedAtMs / 1000) - (g.lastSeenAgoSeconds ?? 240),
    nextCommand: allowCommandOf(seed, machine.name, g.shell, g.command),
    nextWhere: nextWhereOf(seed, machine.name),
  }));
  return { waiting, pending };
}

/** `GET /requests`: this machine's own requests and the capabilities of the page. */
export function listRequests(state: RequestsState, nowMs: number): RequestsStep<unknown> {
  const self = state.machines.admin;
  const own = state.byMachine[self.uuid] as RequestsMachineSeed;
  const { waiting, pending } = rowsOf(own, self, state, nowMs);
  const sets = setRowsOf(own.sets ?? [], { uuid: self.uuid, name: self.name }, Math.floor((nowMs - state.startedAtMs) / 1000), state.setsState ?? emptySetsState());
  return {
    state,
    answer: ok({
      machine: { uuid: self.uuid, name: self.name },
      policyMode: own.policyMode ?? 'admin',
      allow: { available: !isLocal(own), machine: { uuid: self.uuid, name: self.name }, note: isLocal(own) ? LOCAL_NOTE(self.name) : '', ...(isLocal(own) ? { setNote: LOCAL_SET_NOTE(self.name) } : {}) },
      remote: { available: true, note: '' },
      count: waiting.length + pending.length + sets.length,
      sets,
      setsError: own.setsError ?? '',
      waiting,
      pending,
      pendingTotal: own.pendingTotal ?? pending.length,
      refusedKeepDays: 1,
      notices: state.notices ?? [],
      expired: (state.expired ?? []).map((n) => ({ ...n, secondsLeft: 0 })),
      noticesError: '',
      history: (state.history ?? []).map((h) => {
        const at = Math.floor(state.startedAtMs / 1000) - h.agoSeconds;
        return { at, whenText: AGO(Math.floor(nowMs / 1000) - at), peerText: h.peerText, kind: h.kind, text: h.text, unverified: false, ...(h.kindTitle !== undefined ? { kindTitle: h.kindTitle } : {}), ...(h.kindTone !== undefined ? { kindTone: h.kindTone } : {}), ...(h.textTitle !== undefined ? { textTitle: h.textTitle } : {}) };
      }),
      historyTotal: state.history?.length ?? 0,
      logPresent: true,
      chainOk: true,
      chainText: '',
      emptyMessage: 'Nothing is waiting.',
      remoteNote: '',
      notes: [],
    }),
  };
}

/** `GET /machines` and `GET /admin-key` are the ones of the Machines page. */
export const requestsMachines = (state: RequestsState): RequestsStep<unknown> => ({ state, answer: listMachines(state.machines).answer });
export const requestsAdminKey = (state: RequestsState): RequestsStep<unknown> => ({ state, answer: machinesAdminKey(state.machines).answer });

/** `POST /requests/remote`: the page asks one peer (the document is signed by the page; the scenario does not check it, the unit tests of machine-core do). */
export function remoteRequests(state: RequestsState, body: unknown, nowMs: number, via: 'signed' | 'peek' = 'signed'): RequestsStep<unknown> {
  const uuid = typeof body === 'object' && body !== null ? (body as { machine?: unknown }).machine : undefined;
  const peer = state.machines.peers.find((p) => p.registration.body.uuid === uuid || p.registration.body.name === uuid);
  if (peer === undefined) {
    return { state, answer: err(404, 'unknown-peer', `"${String(uuid)}" is not a trusted peer of this machine: see \`machine list\``) };
  }
  const { uuid: peerUuid, name } = peer.registration.body;
  const seed = state.byMachine[peerUuid] as RequestsMachineSeed;
  if (seed.mode === 'unreachable') {
    return { state, answer: err(502, 'unreachable', `cannot reach ${name}: cannot connect to "${name}": 192.0.2.10:7411 no answer, 198.51.100.20:7411 refused (each 3 s); see: machine peer connect ${name} --show`) };
  }
  if (seed.mode === 'too-old') {
    return { state, answer: err(502, 'peer-too-old', via === 'peek' ? 'the peer is too old to list its requests without the admin key (it does not know the requests-peek message): update it with `machine cli update` on that machine, or unlock the admin key to list them with a signed request' : 'the peer is too old to list its requests (it does not know the requests-list message): update it with `machine cli update` on that machine') };
  }
  const { waiting, pending } = rowsOf(seed, { uuid: peerUuid, name }, state, nowMs);
  const total = seed.pendingTotal ?? pending.length;
  const sets = setRowsOf(seed.sets ?? [], { uuid: peerUuid, name }, Math.floor((nowMs - state.startedAtMs) / 1000), state.setsState ?? emptySetsState());
  return {
    state,
    answer: ok({
      machine: { uuid: peerUuid, name },
      policyMode: seed.policyMode ?? 'admin',
      allow: { available: !isLocal(seed), machine: { uuid: peerUuid, name }, note: isLocal(seed) ? LOCAL_NOTE(name) : '', ...(isLocal(seed) ? { setNote: LOCAL_SET_NOTE(name) } : {}) },
      count: waiting.length + pending.length + sets.length,
      sets,
      setsError: seed.setsError ?? '',
      waiting,
      denyNote: '',
      pending,
      pendingTotal: total,
      chainOk: true,
      chainText: '',
      notes: total > pending.length ? [`Showing ${pending.length} of ${total} pending requests (the newest).`] : [],
    }),
  };
}

/** `POST /requests/peek` (D-requests-peek): the same page of one peer, asked without the admin key (nothing is signed; the scenario peers all list this machine as a recipient). */
export const peekRequests = (state: RequestsState, body: unknown, nowMs: number): RequestsStep<unknown> => remoteRequests(state, body, nowMs, 'peek');

/** What a read of the policy of `seed` answers when the scenario does not say: the listing mode (`unreachable`, `too-old`) or a fresh read. */
const readModeOf = (seed: RequestsMachineSeed): NonNullable<RequestsMachineSeed['policyRead']>['mode'] =>
  seed.policyRead?.mode ?? (seed.mode === 'unreachable' ? 'unreachable' : seed.mode === 'too-old' ? 'old-build' : 'fresh');

/**
 * `POST /policy-read` (MACH-174): the page signs the read, the daemon asks the target and verifies. The scenario checks no signature: it answers the three states of the real route
 * (a verified base, none held, or the target cannot answer: unreachable / old build, as a STATE with the fix and the copy held here).
 */
export function policyRead(state: RequestsState, body: unknown): RequestsStep<PolicyReadAnswerWire> {
  const machine = typeof body === 'object' && body !== null ? (body as { machine?: unknown }).machine : undefined;
  const peer = state.machines.peers.find((p) => p.registration.body.uuid === machine || p.registration.body.name === machine);
  if (peer === undefined) {
    return { state, answer: err(404, 'unknown-peer', `"${String(machine)}" is not a trusted peer of this machine: see \`machine list\``) };
  }
  const { uuid, name } = peer.registration.body;
  const seed = state.byMachine[uuid] as RequestsMachineSeed;
  const target = { uuid, name };
  const mode = readModeOf(seed);
  const copy = copyOf(state, uuid);
  const copyAnswer = { version: copy?.body.version ?? 0, current: copy };
  const rehearse = copy === null ? `or run \`machine admin policy refresh ${name}\` once it is reachable and sign again (no copy is held here to sign on)` : `or sign on the last verified copy (version ${copy.body.version}, not read from ${name}), then run \`machine admin policy refresh ${name}\` and sign again`;
  if (mode === 'unreachable') {
    return { state, answer: ok({ ok: true, read: false, target, reason: 'unreachable', message: `${name} cannot be reached (connect ETIMEDOUT): its policy cannot be read now`, fix: `start ${name} and reload, ${rehearse}`, notes: [], copy: copyAnswer }) };
  }
  if (mode === 'old-build') {
    return { state, answer: ok({ ok: true, read: false, target, reason: 'peer-too-old', message: `${name} runs a build that cannot tell its policy (it does not know the policy-read message)`, fix: `update it with \`machine cli update\` on that machine, ${rehearse}`, notes: [], copy: copyAnswer }) };
  }
  if (mode === 'none') {
    return { state, answer: ok({ ok: true, read: true, target, version: 0, highestSeen: 0, current: null, notes: [`${name} has no policy yet (version 0): this change builds from nothing.`], cache: { change: 'none' } }) };
  }
  const current = BASES[uuid] ?? null;
  const version = mode === 'stale' ? 4 : (current?.body.version ?? 0);
  return {
    state,
    answer: ok({ ok: true, read: true, target, version, highestSeen: version, current, notes: [`Read the policy of ${name} (version ${version}): this change builds on it, not on a copy held here.`], cache: { change: copy === null ? 'created' : 'replaced' } }),
  };
}

/** `POST /allow-sets/resolve`: entries marked declined, or the set denied (a scenario may refuse it, to show the failed mark). */
export function resolveAllowSet(state: RequestsState, body: unknown): RequestsStep<unknown> {
  const seeds = Object.values(state.byMachine).flatMap((m) => m.sets ?? []);
  const out = resolveSetStep(state.setsState ?? emptySetsState(), seeds, body);
  return { state: { ...state, setsState: out.state }, answer: out.answer };
}

/** `POST /deny`: the request is answered and leaves the list; a target that does not take this machine's denials refuses with its sentence. */
export function denyRequest(state: RequestsState, body: unknown): RequestsStep<unknown> {
  const { id, machine } = (typeof body === 'object' && body !== null ? body : {}) as { id?: unknown; machine?: unknown };
  if (typeof id !== 'string') {
    return { state, answer: err(400, 'bad_request', 'expected {"id": "<held request id>"}') };
  }
  if (machine !== undefined && state.denyRefused) {
    return { state, answer: err(403, 'not-recipient', 'mac-m2 refused the denial: midgard2 is not one of its notice recipients. Run `machine admin notify-to midgard2 mac-m2` on the admin machine, then deny again') };
  }
  return { state: { ...state, gone: [...state.gone, id] }, answer: ok({ ok: true }) };
}

const SELF_KEY = 'self';

/** The policies the scenario admin key signed for the peers (version 4), as the page verifies them against the pinned key. */
const BASES: Record<string, SignedPolicyWire> = {
  '22222222-2222-4222-8222-222222222222': readBases.thinkcentre as SignedPolicyWire,
  '33333333-3333-4333-8333-333333333333': readBases.macM2 as SignedPolicyWire,
};
export type SignedPolicyWire = { body: { target: string; version: number; baseVersion: number; defaults: unknown[] }; signature: string };

/** The copy of version 3 a scenario with `policyRead.copy: 'held'` keeps on this machine (the previous version of the base), signed by the same key. */
export function copyOf(state: RequestsState, target: string): SignedPolicyWire | null {
  const kind = state.byMachine[target]?.policyRead?.copy;
  if (kind === 'current') {
    return BASES[target] ?? null;
  }
  if (kind !== 'held') {
    return null;
  }
  const copy = (readBases.copies as Record<string, SignedPolicyWire>)[target];
  return copy ?? null;
}

/** `GET /allow/:machine`: the context of the Allow flow: nothing signed yet on any machine (the next policy is version 1), the pinned scenario key. */
export function allowContext(state: RequestsState, machine: string): RequestsStep<unknown> {
  const self = state.machines.admin;
  const peer = state.machines.peers.find((p) => p.registration.body.uuid === machine || p.registration.body.name === machine);
  if (machine !== SELF_KEY && machine !== self.uuid && peer === undefined) {
    return { state, answer: err(404, 'unknown-machine', `"${machine}" is not a trusted machine: see the Machines page`) };
  }
  const toSelf = peer === undefined;
  const target = toSelf ? { uuid: self.uuid, name: self.name } : { uuid: (peer as NonNullable<typeof peer>).registration.body.uuid, name: (peer as NonNullable<typeof peer>).registration.body.name, identityPublicKey: (peer as NonNullable<typeof peer>).registration.body.identityPublicKey };
  return {
    state,
    answer: ok({ ok: true, target, toSelf, policyMode: 'admin', adminKeyId: self.keyId, adminPublicKey: self.publicKey, ...(copyOf(state, target.uuid) === null ? { current: null, source: 'none (no policy signed yet)' } : { current: copyOf(state, target.uuid), source: 'the last one signed here' }), delivery: toSelf ? 'install' : 'inbox', ...(toSelf ? {} : { noticeRecipients: { selfUuid: self.uuid, current: null } }) }),
  };
}

/** `POST /allow`: the signed policy is "installed"; the held requests whose command it allows are released (they leave the list). */
export function submitAllow(state: RequestsState, body: unknown): RequestsStep<unknown> {
  const policy = (typeof body === 'object' && body !== null ? (body as { policy?: { body?: { target?: unknown; defaults?: unknown } } }).policy : undefined)?.body;
  if (policy === undefined || typeof policy.target !== 'string' || !Array.isArray(policy.defaults)) {
    return { state, answer: err(400, 'bad_request', 'expected {"policy": <signed policy>}') };
  }
  const seed = state.byMachine[policy.target];
  const target = policy.target === state.machines.admin.uuid ? state.machines.admin : state.machines.peers.find((p) => p.registration.body.uuid === policy.target)?.registration.body;
  if (seed === undefined || target === undefined) {
    return { state, answer: err(404, 'unknown-machine', 'the policy is addressed to a machine this one does not trust') };
  }
  const entries = policy.defaults as Array<{ shell?: unknown; command?: unknown }>;
  // A scenario where the target moved on after the read (a second admin machine signed version 5): the daemon's refusal, in its words.
  if (seed.policyRead?.mode === 'stale' && (policy as { baseVersion?: unknown }).baseVersion === 4) {
    return { state, answer: err(409, 'stale-base', `the policy of "${target.name}" is at version 5 (installed on this machine), and this one was edited from version 4: reload the page and allow it again. Nothing was stored or sent`) };
  }
  // The machine answered the delivery and refused (T2): not an offline result, an error answer with the sentence of the daemon (the policy stays pending, or is dropped for a stale base).
  if (seed.allowFailure !== undefined && target.uuid !== state.machines.admin.uuid) {
    const signed = typeof (policy as { version?: unknown }).version === 'number' ? (policy as { version: number }).version : 1;
    // A stale base is refused ONCE: the next Allow reads the target again (it is at its current version) and is accepted. A refusal of the document itself (its clock) repeats until fixed outside.
    const next = seed.allowFailure === 'stale-base' ? { ...state, byMachine: { ...state.byMachine, [target.uuid]: { ...seed, allowFailure: undefined } } } : state;
    return seed.allowFailure === 'stale-base'
      ? { state: next, answer: err(409, 'stale-base', `the policy is signed (version ${signed}) and was refused by "${target.name}" as stale-base: "${target.name}" is at version ${signed + 2}, this one was edited from version ${signed - 1}. Nothing is in force on "${target.name}" and the pending copy was dropped: reload the page and allow it again`) }
      : { state, answer: err(409, 'delivery-refused', `the policy is signed (version ${signed}) and kept pending, NOT in force: "${target.name}" refused the document (not-yet-valid): the document is not valid yet: the clock of ${target.name} is 4 min behind this machine. Nothing is in force on "${target.name}"; run \`machine admin policy refresh ${target.name}\` to read what it holds`) };
  }
  const released = seed.held.filter((h) => entries.some((e) => e.shell === h.shell && e.command === h.command)).map((h) => h.id);
  const self = target.uuid === state.machines.admin.uuid;
  // No relay and the machine cannot be reached (the scenario says so): the policy is signed and recorded here, NOT delivered, and the answer says so in the words of the daemon.
  if (!self && (seed.mode === 'unreachable' || seed.allowOffline !== undefined)) {
    const cause = seed.allowOffline?.asleep === true ? `no answer from "${target.name}" after 60 s and 3 magic packets. Wake-on-LAN gives no acknowledgement, so this cannot say which step failed` : 'connect ETIMEDOUT';
    const retry = `machine admin resend --policy ~/.machine/policies/${target.uuid}.pending.json`;
    // The daemon keeps the signed policy in memory for Retry delivery, unless it was restarted since (the scenario `nothing-retained`).
    const retained = seed.allowOffline?.retries !== 'nothing-retained';
    return {
      state: retained ? { ...state, retainedPolicies: { ...(state.retainedPolicies ?? {}), [target.uuid]: { name: target.name, version: 1, retry, attempts: 0 } } } : state,
      answer: ok({
        ok: true,
        target: { uuid: target.uuid, name: target.name },
        version: 1,
        delivery: 'offline',
        fallback: { code: 'unreachable', cause },
        deliveryText: { tone: 'warning', text: `Signed and recorded here (version 1), not delivered yet: ${target.name} cannot be reached (${cause}). It gets the policy when you press Retry delivery, or run \`${retry}\`, while it is online` },
      }),
    };
  }
  // The entries of the policy are allowed from now on: a set that holds them reads them `already-allowed`, and is over when nothing in it is left to decide.
  const before = state.setsState ?? emptySetsState();
  const setsState: SetsState = { ...before, allowed: [...before.allowed, ...allowedKeys(target.uuid, entries)] };
  return {
    state: { ...state, gone: [...state.gone, ...released], setsState },
    answer: ok({
      ok: true,
      target: { uuid: target.uuid, name: target.name },
      version: 1,
      delivery: self ? 'installed' : 'direct',
      ...(self ? {} : { noticeRecipients: 'sent' }),
      deliveryText: { tone: 'success', text: self ? `installed on ${target.name}` : `${target.name} took the policy directly and installed it` },
    }),
  };
}

/**
 * `POST /delivery-retry` for a policy Allow that was offline (#279): the daemon delivers the retained policy when the machine is back. The scenario of the machine says what each retry
 * finds (`allowOffline.retries`; a machine that is `unreachable` is still offline at every retry). Nothing retained: the 409 with the CLI command.
 */
export function retryAllowDelivery(state: RequestsState, body: unknown): RequestsStep<RetryDeliveryAnswerWire> {
  const parsed = retryUuid(body);
  if (!('uuid' in parsed)) {
    return { state, answer: parsed };
  }
  const held = state.retainedPolicies?.[parsed.uuid];
  if (held === undefined) {
    return { state, answer: nothingRetained(parsed.uuid) };
  }
  const seed = state.byMachine[parsed.uuid];
  const plan = seed?.allowOffline?.retries;
  const steps = Array.isArray(plan) ? plan : [seed?.mode === 'unreachable' ? 'still-offline' : 'delivered'];
  const found = steps[Math.min(held.attempts, steps.length - 1)];
  const subject = { uuid: parsed.uuid, name: held.name };
  if (found === 'still-offline') {
    return {
      state: { ...state, retainedPolicies: { ...state.retainedPolicies, [parsed.uuid]: { ...held, attempts: held.attempts + 1 } } },
      answer: ok({
        ok: true,
        subject,
        failed: false,
        report: {},
        text: { out: `[warn] still offline: ${held.name}: nothing was delivered to it by this retry. Press Retry delivery or run \`${held.retry}\` once it is online\n`, err: '' },
        machines: [{ ...subject, state: 'offline', code: 'unreachable', reason: `still offline: ${OFFLINE_REASON}`, next: offlineNext(held.name, held.retry) }],
        retry: held.retry,
        stillOffline: [subject],
      }),
    };
  }
  const { [parsed.uuid]: _delivered, ...left } = state.retainedPolicies ?? {};
  return {
    state: { ...state, retainedPolicies: left },
    answer: ok({
      ok: true,
      subject,
      failed: false,
      report: {},
      text: { out: `[ok] Delivered directly to ${held.name} (installed, 0.1 s)\n`, err: '' },
      machines: [{ ...subject, state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' }],
      retry: held.retry,
    }),
  };
}
