import { resolveMachineRef, verifyPolicyRead, type SignedPolicy, type SignedPolicyRead } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { readAdminPin } from './admin.js';
import { networkAliasMap } from './aliasesStore.js';
import { heldByWrite, type HeldByWrite } from './heldByWrites.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { copyOfTarget, fetchVerifiedBase, type CacheChange } from './policyBase.js';
import { sendSignedPolicyRead } from './policyReadRemote.js';
import { openPeerSession } from './requestsViaDaemon.js';
import { wakeAdvice } from './wakeViaDaemon.js';

// What the daemon does for the page when it is about to change the policy of ANOTHER machine (MACH-174 D1, policy-read-from-target.md): it forwards a `policy-read` request
// that the BROWSER signed with the admin key to the target, verifies the answer with the very function of the CLI (`fetchVerifiedBase`: signature, target, version, mode,
// restore) and answers the page with the base. The daemon holds no admin key and signs nothing. A target that cannot ANSWER (unreachable, an older build) is not an error: it is
// a state the page offers a choice for, with the last verified copy held here. This command wakes nothing: the page asks `wakePeer`
// BEFORE it signs the read (MACH-260; a read lives 30 s, a wake window up to 90 s).

export type PolicyReadPageAnswer =
  | {
      ok: true;
      read: true;
      target: { uuid: string; name: string };
      version: number;
      highestSeen: number;
      /** The signed policy the target enforces (null: none yet, version 0). The page verifies it again against the pinned key. */
      current: SignedPolicy | null;
      /** Sentences for the review: a moved record, a pending document, an older answer than the copy, "has no policy yet". */
      notes: string[];
      /** MACH-382: the default entries of `current` a whole policy cannot remove, each with the command that does. Absent: the target did not say. */
      heldByWrites?: HeldByWrite[];
      cache: { before: number | undefined; change: CacheChange; archived: string[] };
      pending?: { version: number; outcome: 'installed' | 'superseded' };
    }
  | {
      ok: true;
      read: false;
      target: { uuid: string; name: string };
      reason: 'unreachable' | 'peer-too-old';
      message: string;
      fix: string;
      notes: string[];
      /** The last verified copy held here: what a change signed WITHOUT reading the target would be built on (null: none, version 0). */
      copy: { version: number; current: SignedPolicy | null };
    }
  | { ok: false; reason: string; message: string };

export interface PolicyReadDeps {
  open?: typeof openPeerSession;
}

const fail = (reason: string, message: string): PolicyReadPageAnswer => ({ ok: false, reason, message });

export async function policyReadCommand(configDir: string, payload: unknown, now: number, deps: PolicyReadDeps = {}): Promise<PolicyReadPageAnswer> {
  const p = typeof payload === 'object' && payload !== null ? (payload as { peer?: unknown; request?: unknown }) : {};
  const body = (p.request as { body?: { source?: unknown; target?: unknown } } | null | undefined)?.body;
  if (typeof p.peer !== 'string' || typeof body !== 'object' || body === null || typeof (p.request as { signature?: unknown }).signature !== 'string') {
    return fail('bad-payload', 'expected {"peer": "<machine>", "request": {"body": ..., "signature": ...}}: the request is the policy-read document signed with the admin key');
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
    return fail('source-mismatch', `the request must name this machine (${self.uuid}) as its source: the target only accepts it on the connection of that machine`);
  }

  // Only what this daemon can verify is forwarded: the admin signature against the PINNED key, the shape and the dates. The nonce (replay) is checked by the target.
  let pin;
  try {
    pin = readAdminPin(configDir);
  } catch (e) {
    return fail('no-admin', (e as Error).message);
  }
  const verified = verifyPolicyRead(p.request, { adminPublicKey: pin.adminPublicKey, selfUuid: peer.peerId, peerUuid: self.uuid, now });
  if (!verified.ok) {
    return fail(verified.reason, verified.message);
  }

  const target = { uuid: peer.peerId, name: peer.name };
  let session: PeerSession | undefined;
  let unreachable: string | undefined;
  const fetched = await fetchVerifiedBase(configDir, {
    target,
    adminPublicKey: pin.adminPublicKey,
    now,
    read: async () => {
      const opened = await (deps.open ?? openPeerSession)(configDir, self.identity, peer, now);
      if (!opened.ok) {
        unreachable = opened.message;
        return { ok: false, reason: 'unreachable', message: opened.message };
      }
      session = opened.session;
      try {
        return await sendSignedPolicyRead(session, p.request as SignedPolicyRead);
      } catch (e) {
        unreachable = (e as Error).message;
        return { ok: false, reason: 'unreachable', message: unreachable };
      }
    },
  });
  (session as PeerSession | undefined)?.close();

  if (fetched.ok) {
    const notes = [...fetched.warnings];
    if (fetched.base === undefined) {
      notes.push(`${target.name} has no policy yet (version 0): this change builds from nothing.`);
    }
    return { ok: true, read: true, target, version: fetched.version, highestSeen: fetched.highestSeen, current: fetched.base ?? null, notes, ...(fetched.kept === undefined ? {} : { heldByWrites: fetched.kept.map((e) => heldByWrite(target.name, e)) }), cache: fetched.cache, ...(fetched.pending === undefined ? {} : { pending: fetched.pending }) };
  }
  // Only a target that cannot ANSWER is a choice; a refusal of what it answered (mode local, another key, a restore, a bad store) never is.
  if (fetched.reason !== 'unreachable' && fetched.reason !== 'peer-too-old') {
    return fail(fetched.reason, fetched.message);
  }
  const { copy, notes } = copyOfTarget(configDir, target, pin.adminPublicKey);
  const rehearse = `or sign on the last verified copy (${copy === undefined ? 'none held here: version 0, empty' : `version ${copy.body.version}`}) without reading ${target.name}: it refuses the document if its policy moved, then run \`machine admin policy refresh ${target.name}\` and sign again`;
  return fetched.reason === 'unreachable'
    ? { ok: true, read: false, target, reason: 'unreachable', message: `${target.name} cannot be reached (${unreachable ?? fetched.cause}): its policy cannot be read now`, fix: `${wakeAdvice(configDir, peer).next}, ${rehearse}`, notes, copy: { version: copy?.body.version ?? 0, current: copy ?? null } }
    : { ok: true, read: false, target, reason: 'peer-too-old', message: `${target.name} runs a build that cannot tell its policy (it does not know the policy-read message)`, fix: `update it with \`machine cli update\` on that machine, ${rehearse}`, notes, copy: { version: copy?.body.version ?? 0, current: copy ?? null } };
}
