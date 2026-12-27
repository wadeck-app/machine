import { REQUESTS_LIST_MAX_GROUPS, recordRemoteRead, resolveMachineRef, sentSetView, verifyRequestsList, type ReadRequestsListAnswer, type SentSetState, type SignedRequestsList, getErrorMessage } from '@wadeck-app/machine-core';
import { readAdminPin } from './admin.js';
import { ConnectionsError, readConnections } from './connectionsStore.js';
import { readMachine, type MachineIdentity } from './identity.js';
import { loadNetwork } from './network.js';
import { connectToTarget, resolvePeerTarget, type PeerToReach } from './peerConnect.js';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { pinnedOf } from './cliWake.js';
import { confirmFromAnswer } from './noticeRecipientsSent.js';
import { peekRequestsOnPeer, sendSignedRequestsList, type ListRequestsResult } from './requestsRemote.js';
import { networkAliasMap } from './aliasesStore.js';
import { readRemoteCache, transactRemoteCache } from './remoteCacheStore.js';
import { readSentSets } from './sentSetsStore.js';

// What the daemon does for the module backend (decision 74): it forwards a `requests-list` request that the BROWSER signed with the admin key
// to the peer and returns the answer. The daemon never holds the admin key and signs nothing: the signature is checked by the peer, and this
// side only refuses what cannot succeed (wrong target, wrong source) before opening a connection. Read-only; no wake is attempted.

export type RemoteRequestsAnswer = ListRequestsResult;

const fail = (reason: string, message: string): RemoteRequestsAnswer => ({ ok: false, reason, message });
const keptFail = (reason: string, message: string): KeptRequestsAnswer => ({ ok: false, reason, message });

/** The authenticated channel to a trusted peer (no wake), or the failure `unreachable` with the cause. */
export async function openPeerSession(configDir: string, identity: MachineIdentity['identity'], peer: PeerToReach, now: number): Promise<{ ok: true; session: PeerSession } | { ok: false; reason: string; message: string }> {
  let connection;
  try {
    connection = readConnections(configDir).peers[peer.peerId];
  } catch (e) {
    if (e instanceof ConnectionsError) {
      return { ok: false, reason: 'unreachable', message: getErrorMessage(e) };
    }
    throw e;
  }
  const warnings: string[] = [];
  try {
    const target = await resolvePeerTarget(configDir, peer, { pinned: pinnedOf(connection), now, allowLocal: false, warn: (line) => warnings.push(line) });
    const { session } = await connectToTarget(identity, peer, target);
    return { ok: true, session };
  } catch (e) {
    return { ok: false, reason: 'unreachable', message: `cannot reach ${peer.name}: ${(e as Error).message}${warnings.length > 0 ? ` (${warnings.join('; ')})` : ''}` };
  }
}

/** Keeps the last good read of `peerUuid` (MACH-250). A cache that cannot be written never hides the answer: the problem is told as a warning with the fix. */
function cacheRead(configDir: string, peerUuid: string, result: RemoteRequestsAnswer, now: number): RemoteRequestsAnswer {
  if (!result.ok) {
    return result;
  }
  try {
    transactRemoteCache(configDir, (data) => ({ data: recordRemoteRead(data, peerUuid, result.answer, now), changed: true, result: undefined }));
    return result;
  } catch (e) {
    return { ...result, warnings: [...(result.warnings ?? []), (e as Error).message] };
  }
}

/** What the page lists when a peer does not answer: the last good read and what this machine asked the peer for (MACH-250). */
export type KeptRequestsAnswer =
  | { ok: true; peer: { uuid: string; name: string }; self: { uuid: string; name: string }; now: number; cache?: { at: number; answer: ReadRequestsListAnswer }; sent: Array<{ state: SentSetState; sentAt: number; deliveredAt?: number; view: Record<string, unknown> }>; warnings: string[] }
  | { ok: false; reason: string; message: string };

/** Reads only local files: no connection, no wake. A damaged file is a warning for that part, never a silent empty list. */
export function remoteRequestsKeptCommand(configDir: string, payload: unknown, now: number): KeptRequestsAnswer {
  const p = typeof payload === 'object' && payload !== null ? (payload as { peer?: unknown }) : {};
  if (typeof p.peer !== 'string') {
    return keptFail('bad-payload', 'expected {"peer": "<machine>"}');
  }
  const self = readMachine(configDir);
  const network = loadNetwork(configDir, now);
  const resolved = resolveMachineRef(p.peer, [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()], networkAliasMap(configDir));
  if (!resolved.ok) {
    return keptFail('unknown-peer', resolved.message);
  }
  const peer = network.directory.find(resolved.uuid);
  if (resolved.uuid === self.uuid || peer === undefined) {
    return keptFail('unknown-peer', `"${p.peer}" is not a trusted peer of this machine: see \`machine list\``);
  }
  const warnings: string[] = [];
  let cache: { at: number; answer: ReadRequestsListAnswer } | undefined;
  try {
    cache = readRemoteCache(configDir).peers[peer.peerId];
  } catch (e) {
    warnings.push((e as Error).message);
  }
  let sent: Array<{ state: SentSetState; sentAt: number; deliveredAt?: number; view: Record<string, unknown> }> = [];
  try {
    sent = readSentSets(configDir)
      .sent.filter((s) => s.target === peer.peerId && s.expiresAt > now)
      .map((s) => ({ state: s.state, sentAt: s.sentAt, ...(s.deliveredAt === undefined ? {} : { deliveredAt: s.deliveredAt }), view: sentSetView(s, { uuid: self.uuid, name: self.name }) }));
  } catch (e) {
    warnings.push((e as Error).message);
  }
  return { ok: true, peer: { uuid: peer.peerId, name: peer.name }, self: { uuid: self.uuid, name: self.name }, now, ...(cache === undefined ? {} : { cache }), sent, warnings };
}

/**
 * The same for the unsigned `requests-peek` (D-requests-peek): nothing is signed and the daemon holds no admin key. The peer decides from the admin-signed
 * notice-recipients list it holds; this side only checks the payload and that the peer is trusted, before opening a connection. Read-only.
 */
export async function remoteRequestsPeekCommand(configDir: string, payload: unknown, now: number): Promise<RemoteRequestsAnswer> {
  const p = typeof payload === 'object' && payload !== null ? (payload as { peer?: unknown; limit?: unknown }) : {};
  const limit = p.limit === undefined ? REQUESTS_LIST_MAX_GROUPS : p.limit;
  if (typeof p.peer !== 'string' || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > REQUESTS_LIST_MAX_GROUPS) {
    return fail('bad-payload', `expected {"peer": "<machine>", "limit": 1 to ${REQUESTS_LIST_MAX_GROUPS} (optional)}`);
  }
  const self = readMachine(configDir);
  const network = loadNetwork(configDir, now);
  const resolved = resolveMachineRef(p.peer, [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()], networkAliasMap(configDir));
  if (!resolved.ok) {
    return fail('unknown-peer', resolved.message);
  }
  const peer = network.directory.find(resolved.uuid);
  if (resolved.uuid === self.uuid || peer === undefined) {
    return fail('unknown-peer', `"${p.peer}" is not a trusted peer of this machine: see \`machine list\``);
  }
  const opened = await openPeerSession(configDir, self.identity, peer, now);
  if (!opened.ok) {
    return opened;
  }
  const { session } = opened;
  try {
    const result = await peekRequestsOnPeer(session, { limit });
    if (result.ok) {
      const recordProblem = confirmFromAnswer(configDir, peer.peerId, result.answer, now);
      return cacheRead(configDir, peer.peerId, recordProblem === undefined ? result : { ...result, warnings: [recordProblem] }, now);
    }
    return result;
  } catch (e) {
    return fail('no-answer', (e as Error).message);
  } finally {
    session.close();
  }
}

export async function remoteRequestsCommand(configDir: string, payload: unknown, now: number): Promise<RemoteRequestsAnswer> {
  const p = typeof payload === 'object' && payload !== null ? (payload as { peer?: unknown; request?: unknown }) : {};
  const body = (p.request as { body?: { source?: unknown; target?: unknown } } | null | undefined)?.body;
  if (typeof p.peer !== 'string' || typeof body !== 'object' || body === null || typeof (p.request as { signature?: unknown }).signature !== 'string') {
    return fail('bad-payload', 'expected {"peer": "<machine>", "request": {"body": ..., "signature": ...}}: the request is the requests-list document signed with the admin key');
  }
  const self = readMachine(configDir);
  const network = loadNetwork(configDir, now);
  const resolved = resolveMachineRef(p.peer, [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()], networkAliasMap(configDir));
  if (!resolved.ok) {
    return fail('unknown-peer', resolved.message);
  }
  const peer = network.directory.find(resolved.uuid);
  if (resolved.uuid === self.uuid || peer === undefined) {
    return fail('unknown-peer', `"${p.peer}" is not a trusted peer of this machine: see \`machine list\``);
  }
  if (body.target !== peer.peerId) {
    return fail('wrong-target', `the request is not addressed to ${peer.name}: sign a request for its uuid ${peer.peerId}`);
  }
  if (body.source !== self.uuid) {
    return fail('source-mismatch', `the request must name this machine (${self.uuid}) as its source: the peer only accepts it on the connection of that machine`);
  }

  // Only what this daemon can verify is forwarded (threat T-39): the admin signature against the PINNED key, the shape, the lifetime and the dates. The daemon
  // never signs; the nonce (replay) and the connection are checked by the peer. A document that fails here never opens a connection.
  let pin;
  try {
    pin = readAdminPin(configDir);
  } catch (e) {
    return fail('no-admin', (e as Error).message);
  }
  const verified = verifyRequestsList(p.request, { adminPublicKey: pin.adminPublicKey, selfUuid: peer.peerId, peerUuid: self.uuid, now });
  if (!verified.ok) {
    return fail(verified.reason, verified.message);
  }

  const opened = await openPeerSession(configDir, self.identity, peer, now);
  if (!opened.ok) {
    return opened;
  }
  const { session } = opened;
  try {
    const result = await sendSignedRequestsList(session, p.request as SignedRequestsList);
    if (result.ok) {
      // Which notice-recipients list this peer holds, kept for `machine admin notify-to --list` and the Machines page. A record that cannot be written is told in the answer.
      const recordProblem = confirmFromAnswer(configDir, peer.peerId, result.answer, now);
      return cacheRead(configDir, peer.peerId, recordProblem === undefined ? result : { ...result, warnings: [recordProblem] }, now);
    }
    return result;
  } catch (e) {
    return fail('no-answer', (e as Error).message);
  } finally {
    session.close();
  }
}
