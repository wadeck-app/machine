import { resolveMachineRef, verifyRequestsList, type SignedRequestsList } from '@wadeck-app/machine-core';
import { readAdminPin } from './admin.js';
import { ConnectionsError, readConnections } from './connectionsStore.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { connectToTarget, resolvePeerTarget } from './peerConnect.js';
import { pinnedOf } from './cliWake.js';
import { confirmFromAnswer } from './noticeRecipientsSent.js';
import { sendSignedRequestsList, type ListRequestsResult } from './requestsRemote.js';
import { networkAliasMap } from './aliasesStore.js';

// What the daemon does for the module backend (decision 74): it forwards a `requests-list` request that the BROWSER signed with the admin key
// to the peer and returns the answer. The daemon never holds the admin key and signs nothing: the signature is checked by the peer, and this
// side only refuses what cannot succeed (wrong target, wrong source) before opening a connection. Read-only; no wake is attempted.

export type RemoteRequestsAnswer = ListRequestsResult;

const fail = (reason: string, message: string): RemoteRequestsAnswer => ({ ok: false, reason, message });

export async function remoteRequestsCommand(configDir: string, payload: unknown, now: number): Promise<RemoteRequestsAnswer> {
  const p = typeof payload === 'object' && payload !== null ? (payload as { peer?: unknown; request?: unknown }) : {};
  const body = (p.request as { body?: { source?: unknown; target?: unknown } } | null | undefined)?.body;
  if (typeof p.peer !== 'string' || typeof body !== 'object' || body === null || typeof (p.request as { signature?: unknown }).signature !== 'string') {
    return fail('bad-payload', 'expected {"peer": "<machine>", "request": {"body": ..., "signature": ...}}: the request is the requests-list document signed with the admin key');
  }
  const self = readMachine(configDir);
  const network = loadNetwork(configDir, now);
  const resolved = resolveMachineRef(p.peer, [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()], networkAliasMap(configDir));
  if (!resolved.ok) return fail('unknown-peer', resolved.message);
  const peer = network.directory.find(resolved.uuid);
  if (resolved.uuid === self.uuid || peer === undefined) return fail('unknown-peer', `"${p.peer}" is not a trusted peer of this machine: see \`machine list\``);
  if (body.target !== peer.peerId) return fail('wrong-target', `the request is not addressed to ${peer.name}: sign a request for its uuid ${peer.peerId}`);
  if (body.source !== self.uuid) return fail('source-mismatch', `the request must name this machine (${self.uuid}) as its source: the peer only accepts it on the connection of that machine`);

  // Only what this daemon can verify is forwarded (threat T-39): the admin signature against the PINNED key, the shape, the lifetime and the dates. The daemon
  // never signs; the nonce (replay) and the connection are checked by the peer. A document that fails here never opens a connection.
  let pin;
  try {
    pin = readAdminPin(configDir);
  } catch (e) {
    return fail('no-admin', (e as Error).message);
  }
  const verified = verifyRequestsList(p.request, { adminPublicKey: pin.adminPublicKey, selfUuid: peer.peerId, peerUuid: self.uuid, now });
  if (!verified.ok) return fail(verified.reason, verified.message);

  let connection;
  try {
    connection = readConnections(configDir).peers[peer.peerId];
  } catch (e) {
    if (e instanceof ConnectionsError) return fail('unreachable', e.message);
    throw e;
  }
  const warnings: string[] = [];
  let session;
  try {
    const target = await resolvePeerTarget(configDir, peer, { pinned: pinnedOf(connection), now, allowLocal: false, warn: (line) => warnings.push(line) });
    ({ session } = await connectToTarget(self.identity, peer, target));
  } catch (e) {
    return fail('unreachable', `cannot reach ${peer.name}: ${(e as Error).message}${warnings.length > 0 ? ` (${warnings.join('; ')})` : ''}. Check that its daemon is running (\`machine status\` on that machine) and that this machine knows its address (\`machine peer connect ${peer.name} --address <host:port>\`)`);
  }
  try {
    const result = await sendSignedRequestsList(session, p.request as SignedRequestsList);
    if (result.ok) {
      // Which notice-recipients list this peer holds, kept for `machine admin notify-to --list` and the Machines page. A record that cannot be written is told in the answer.
      const recordProblem = confirmFromAnswer(configDir, peer.peerId, result.answer, now);
      if (recordProblem !== undefined) {
        return { ...result, warnings: [recordProblem] };
      }
    }
    return result;
  } catch (e) {
    return fail('no-answer', (e as Error).message);
  } finally {
    session.close();
  }
}
