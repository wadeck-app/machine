import {
  newAllowSetRequest,
  newAllowSetWithdraw,
  parseAllowSetAck,
  printable,
  signAllowSetRequest,
  signAllowSetWithdraw,
  type AllowSetAck,
  type Manifest,
  type SigningKeyPair,
} from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';

// The sender side of `allow-set-request` and `allow-set-withdraw` (allow-set-request.md): this machine asks a peer to keep a SET of commands for its owner.
// The answer comes from a peer, so it is untrusted: strict parse, bounded, printable. Nothing here grants a right.

export const ALLOW_SET_ANSWER_TIMEOUT_MS = 15_000;

export const PEER_TOO_OLD_ALLOW_SET = (name: string): string =>
  `${name} does not understand allow sets (its build is older than this one): run \`machine cli update\` ON ${name}, then send the manifest again. Nothing was sent as single requests and no right was asked: there is no fallback`;

export type AllowSetCall = { ok: true; ack: AllowSetAck } | { ok: false; reason: string; message: string };

export type AllowSetCallInput = { identity: Pick<SigningKeyPair, 'privateKeyPkcs8'>; source: string; target: string; peerName: string; now: number; timeoutMs?: number } & (
  | { kind: 'request'; mode: 'submit' | 'status'; ttl: number; manifest: Manifest; why?: string; /** Chosen by the caller to keep the request before it is sent (MACH-250). */ requestId?: string }
  | { kind: 'withdraw'; setId: string }
);

/** One frame, one answer, on a connected session. Never throws for a refusal or a bad answer: the cause and the fix are in the result. */
export async function allowSetOnPeer(session: Pick<PeerSession, 'send' | 'next'>, input: AllowSetCallInput): Promise<AllowSetCall> {
  const timeoutMs = input.timeoutMs ?? ALLOW_SET_ANSWER_TIMEOUT_MS;
  let requestId: string;
  if (input.kind === 'request') {
    const body = newAllowSetRequest({ source: input.source, target: input.target, mode: input.mode, ttl: input.ttl, manifest: input.manifest, ...(input.requestId !== undefined ? { id: input.requestId } : {}), ...(input.why !== undefined ? { why: input.why } : {}), now: input.now });
    requestId = body.id;
    session.send({ type: 'allow-set-request', request: signAllowSetRequest(body, input.identity.privateKeyPkcs8) });
  } else {
    const body = newAllowSetWithdraw({ source: input.source, target: input.target, setId: input.setId, now: input.now });
    requestId = body.id;
    session.send({ type: 'allow-set-withdraw', request: signAllowSetWithdraw(body, input.identity.privateKeyPkcs8) });
  }
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer from ${input.peerName} within ${timeoutMs} ms: it may be busy or unreachable; check \`machine status\` on ${input.peerName}`)), timeoutMs);
  });
  let answer: unknown;
  try {
    answer = await Promise.race([session.next(), deadline]);
  } catch (e) {
    const message = (e as Error).message;
    return { ok: false, reason: 'no-answer', message: message.startsWith('no answer') ? message : `the connection to ${input.peerName} broke before it answered (${printable(message, 200)}): the set may or may not be stored, ask again with --status` };
  } finally {
    clearTimeout(timer);
  }
  const a = (typeof answer === 'object' && answer !== null ? answer : {}) as { type?: unknown; reason?: unknown; message?: unknown };
  if (a.type === 'refused') {
    const reason = typeof a.reason === 'string' ? a.reason : 'refused';
    // An older build refuses any message it does not know as `unknown-message`.
    if (reason === 'unknown-message') {
      return { ok: false, reason: 'peer-too-old', message: PEER_TOO_OLD_ALLOW_SET(input.peerName) };
    }
    // The text comes from the peer: bounded printable ASCII only.
    return { ok: false, reason: printable(reason, 40), message: typeof a.message === 'string' ? printable(a.message, 600) : `${input.peerName} refused the request` };
  }
  const parsed = parseAllowSetAck(answer);
  if (!parsed.ok) {
    return { ok: false, reason: 'unexpected-answer', message: `${input.peerName} answered something that is not an allow-set answer (${printable(parsed.message, 200)}): it runs an incompatible version; run \`machine cli update\` on both machines` };
  }
  if (parsed.ack.id !== requestId) {
    return { ok: false, reason: 'unexpected-answer', message: `${input.peerName} answered another request than the one sent: it runs an incompatible version; run \`machine cli update\` on both machines` };
  }
  return { ok: true, ack: parsed.ack };
}
