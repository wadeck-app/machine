import { REQUESTS_LIST_DOMAIN, isBodySigner, newRequestsListBody, signRequestsList, type Json } from '@wadeck-app/machine-webcrypto';
import { adminKeyHolder } from './adminKeyHolder.js';
import type { AllowSet } from './allowSetFlow.js';
import { LOCKED_MESSAGE, readAdminIdentity, trackSigning, withSignerOrKey, type AllowApi } from './allowFlow.js';
import { signerRoute } from './signer/signerRoute.js';

// The requests of the OTHER machines on the Requests page (decision 74), without React. Only the admin machine can ask a peer: the request is signed with
// the ADMIN key, here, in the browser, one document per peer (each names its target). The passphrase is a parameter of `fetchRemoteRequests` only: never
// stored, logged or sent; the unlocked key is non-extractable and locked again before anything goes to the network. The module backend and the daemon only forward.
//
//   1. elevate    (PIN of app-core, before the passphrase is asked)
//   2. key file   (sensitive GET: the ENCRYPTED file), unlock with the passphrase
//   3. sign       one read-only `requests-list` per peer, then lock
//   4. post       (sensitive POST /requests/remote, one per peer) -> the rows of that peer, or the reason it could not answer

/** Groups asked of each peer (the peer answers at most 100). */
const GROUPS_ASKED = 50;

/** What the backend answers for one peer (backend remoteRequestsPage): only the fields this page reads are checked. */
export interface RemotePage {
  machine: { uuid: string; name: string };
  policyMode: 'admin' | 'local';
  allow: { available: boolean; machine: { uuid: string; name: string }; note: string; setNote?: string };
  count: number;
  /** The sets of commands the peer holds (absent: a module backend older than the sets). */
  sets?: AllowSet[];
  setsError?: string;
  /** Set when the machine did not answer and this page is what is kept here about it (MACH-250): the failure it gave, and when its last good read was (epoch seconds, this machine's clock; absent: never read). */
  offline?: { kind: 'unreachable' | 'asleep'; message: string; cacheAt?: number };
  waiting: Array<{ id: string; peerText: string; peer: string; shell: string; command: string; secondsLeft: number; askedText: string; askedSecondsAgo?: number; countText: string; nextCommand: string; nextWhere: string }>;
  denyNote: string;
  pending: Array<{ peerText: string; peer: string; shell: string; command: string; countText: string; firstSeenText: string; lastSeenText: string; lastSeenAt?: number; nextCommand: string; nextWhere: string }>;
  pendingTotal: number;
  chainOk: boolean;
  chainText: string;
  notes: string[];
}

export interface RemotePeer {
  uuid: string;
  name: string;
}

export type RemoteOutcome = { peer: RemotePeer; ok: true; page: RemotePage } | { peer: RemotePeer; ok: false; message: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function asPage(raw: unknown): RemotePage {
  if (!isObject(raw) || !Array.isArray(raw['waiting']) || !Array.isArray(raw['pending']) || !isObject(raw['machine']) || !isObject(raw['allow'])) {
    throw new Error('the module backend sent an unexpected answer for the requests of a peer: the page and the module are not the same version: update the machine module (`app-core-cli update`) and reload the page');
  }
  return raw as unknown as RemotePage;
}

/** The PIN, asked before the passphrase form is shown (the same order as the Allow button). Rejects when it is cancelled. */
export function elevateForRemote(api: AllowApi): Promise<void> {
  return api.elevate();
}

export interface FetchRemoteInput {
  selfUuid: string;
  peers: RemotePeer[];
  passphrase: string | null;
  now: number;
  /**
   * The pull of the timer (T-39): only the key ALREADY held in the page is used, never a passphrase, and the idle time of the key is NOT restarted (only a
   * signature the person asked for does that). A locked key rejects with LOCKED_MESSAGE and nothing is signed. Requires `passphrase` null.
   */
  automatic?: boolean;
  /**
   * Called once the key is unlocked, held for its idle time and every document is signed, BEFORE the first post. Everything after is network (up to 45 s per
   * peer, up to MAX_CONCURRENT_PEERS at the same time): the caller can close its passphrase dialog here and show the wait on the page. Never called when the unlock or a signature fails.
   */
  onSigned?: () => void;
  /** Called with each peer and its outcome as soon as it has answered (or failed), while the others are still awaited: the page names the ones left and shows the rows at once. */
  onPeerDone?: (peer: RemotePeer, outcome: RemoteOutcome) => void;
  /** The longest the page waits for ONE peer (default PEER_DEADLINE_MS); beyond it that peer's outcome is a failure naming the cause and the fix. */
  deadlineMs?: number;
}

export function fetchRemoteRequests(api: AllowApi, input: FetchRemoteInput): Promise<RemoteOutcome[]> {
  return trackSigning(() => fetchRemoteRequestsNow(api, input));
}

async function fetchRemoteRequestsNow(api: AllowApi, input: FetchRemoteInput): Promise<RemoteOutcome[]> {
  if (input.peers.length === 0) {
    throw new Error('there is no other trusted machine to ask: see the Machines page, or `machine list`');
  }
  const requests: Array<{ peer: RemotePeer; request: unknown }> = [];
  const signAll = async (key: { privateKey: Parameters<typeof signRequestsList>[1] }): Promise<void> => {
    const signer = key.privateKey;
    if (isBodySigner(signer) && signer.signMany !== undefined && input.peers.length > 1) {
      // The requests are independent documents: ONE `sign-many` message, ONE click in the extension window for all the machines.
      const bodies = input.peers.map((peer) => newRequestsListBody({ source: input.selfUuid, target: peer.uuid, limit: GROUPS_ASKED, now: input.now }));
      const results = await signer.signMany(bodies.map((body) => ({ kind: 'sign' as const, domain: REQUESTS_LIST_DOMAIN, body: body as unknown as Record<string, Json> })), { label: `Ask ${input.peers.length} machines for their requests` });
      input.peers.forEach((peer, i) => requests.push({ peer, request: (results[i] as { signed: unknown }).signed }));
      return;
    }
    for (const peer of input.peers) {
      requests.push({ peer, request: await signRequestsList(newRequestsListBody({ source: input.selfUuid, target: peer.uuid, limit: GROUPS_ASKED, now: input.now }), key.privateKey) });
    }
  };
  if (input.automatic === true && signerRoute.enabled()) {
    // Spec browser-signer-extension.md section 17 Q6: no click-free grant on the extension route. The timer peeks (no signature); a signed pull is a click of the person.
    throw new Error('internal error: the timer asked for a signed pull while the extension signs: only the person starts one (Refresh), one click in the extension window. Reload the page and report it');
  }
  if (input.automatic === true) {
    if (input.passphrase !== null) {
      throw new Error('internal error: an automatic pull never takes a passphrase');
    }
    const held = adminKeyHolder.current();
    if (held === null) {
      throw new Error(LOCKED_MESSAGE);
    }
    await signAll(held);
  } else {
    // Passphrase null: the key held in this page (decision 92). Otherwise unlocked here, kept for the chosen idle time or locked before anything goes to the network.
    // Setting ON: one `requests-list` per peer, all in ONE sign-many message: one click in the extension window (never a timer's).
    const identity = signerRoute.enabled() ? await readAdminIdentity(api) : { adminKeyId: '', adminPublicKey: '' };
    await withSignerOrKey(api, input.passphrase, identity, signAll);
  }
  input.onSigned?.();
  return mapLimited(requests, async ({ peer, request }) => askPeer(peer, () => api.post('/requests/remote', { machine: peer.uuid, request }), input.onPeerDone, input.deadlineMs));
}

/** Peers asked at the same time: a 20-machine network never opens 20 calls at once (each call can wait up to 45 s on a peer that does not answer). */
export const MAX_CONCURRENT_PEERS = 4;

/** The longest the page waits for one peer: above the 45 s the module backend itself allows a peer (an offline machine costs it 12 s: 4 addresses x 3 s), so a deadline means the backend or the PIN dialog hangs. */
export const PEER_DEADLINE_MS = 60_000;

/** Starts the failure text of a peer that did not answer in time (told apart from a failure the module backend reported). */
export const DEADLINE_FAILURE = 'no answer within';

/** False when the call proves nothing about the app-core PIN: it timed out, or it was refused for the PIN. True when the module backend answered, whatever it said. */
export function reachedBackend(outcome: RemoteOutcome): boolean {
  return outcome.ok || (!/PIN|Sensitive action|elevat/i.test(outcome.message) && !outcome.message.startsWith(DEADLINE_FAILURE));
}

/** One outcome per peer, whatever happens: a failure is the outcome of THAT peer only (its own message), never an exception. */
async function askPeer(peer: RemotePeer, call: () => Promise<unknown>, onDone?: (peer: RemotePeer, outcome: RemoteOutcome) => void, deadlineMs: number = PEER_DEADLINE_MS): Promise<RemoteOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${DEADLINE_FAILURE} ${Math.round(deadlineMs / 1000)} s: the module backend did not answer for ${peer.name} (an app-core PIN dialog may be waiting, or the machine is slow): press Refresh to ask again`)), deadlineMs);
  });
  let outcome: RemoteOutcome;
  try {
    outcome = { peer, ok: true, page: asPage(await Promise.race([call(), late])) };
  } catch (e) {
    outcome = { peer, ok: false, message: (e as Error).message };
  } finally {
    clearTimeout(timer);
  }
  onDone?.(peer, outcome);
  return outcome;
}

/** `fn` on every item, at most MAX_CONCURRENT_PEERS at once; the results are in the order of `items`. `fn` must not reject. */
async function mapLimited<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_PEERS, items.length) }, worker));
  return results;
}

export interface PeekRemoteInput {
  peers: RemotePeer[];
  /** Called with each peer and its outcome as soon as it has answered (or failed). */
  onPeerDone?: (peer: RemotePeer, outcome: RemoteOutcome) => void;
  deadlineMs?: number;
}

/**
 * The same section WITHOUT the admin key (D-requests-peek, route /requests/peek): nothing is signed, no passphrase, no key file. Only {machine, limit} go to the
 * module backend; the PEER decides from the admin-signed notice-recipients list it holds (a refusal comes back as the outcome of that peer, with its fix).
 */
export async function peekRemoteRequests(api: AllowApi, input: PeekRemoteInput): Promise<RemoteOutcome[]> {
  if (input.peers.length === 0) {
    throw new Error('there is no other trusted machine to ask: see the Machines page, or `machine list`');
  }
  return mapLimited(input.peers, (peer) => askPeer(peer, () => api.post('/requests/peek', { machine: peer.uuid, limit: GROUPS_ASKED }), input.onPeerDone, input.deadlineMs));
}
