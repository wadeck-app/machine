import { newPolicyRead, parsePolicyReadAnswer, printable, signPolicyRead, type PolicyReadAnswer, type SignedPolicyRead } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';

// Client side of the `policy-read` frame (machine-core policyRead.ts, policy-read-from-target.md): the admin machine asks a target for the signed
// policy it enforces now. Read-only on both sides. The answer is only PARSED here: `verifyFetchedBase` (machine-core) decides whether it may be a base.

export const POLICY_READ_ANSWER_TIMEOUT_MS = 15_000;
export const PEER_TOO_OLD_POLICY_MESSAGE =
  'the peer is too old to read its policy (it does not know the policy-read message): update it with `machine cli update` on that machine, then retry. Nothing was signed';

export interface ReadPolicyInput {
  /** The admin key, unlocked by the caller (one passphrase for the read and the signature) and dropped after the command. */
  adminPrivateKeyPkcs8: Uint8Array;
  /** UUID of this machine (the one authenticated on the connection). */
  source: string;
  target: string;
  /** Epoch seconds. */
  now: number;
  timeoutMs?: number;
}

export type ReadPolicyResult = { ok: true; answer: PolicyReadAnswer } | { ok: false; reason: string; message: string };

/** Signs a request with the admin key (CLI path) and sends it. Rejects when the peer does not answer in time. */
export async function readPolicyOnPeer(session: PeerSession, input: ReadPolicyInput): Promise<ReadPolicyResult> {
  const body = newPolicyRead({ source: input.source, target: input.target, now: input.now });
  return sendSignedPolicyRead(session, signPolicyRead(body, input.adminPrivateKeyPkcs8), input.timeoutMs);
}

/** Sends a request that was signed elsewhere (the browser, through the module backend) and reads the answer. */
export async function sendSignedPolicyRead(session: PeerSession, signed: SignedPolicyRead, timeoutMs: number = POLICY_READ_ANSWER_TIMEOUT_MS): Promise<ReadPolicyResult> {
  session.send({ type: 'policy-read', request: signed });
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer from the peer within ${timeoutMs} ms: it may be busy or unreachable; check \`machine status\` on the peer machine. Nothing was signed`)), timeoutMs);
  });
  let answer: unknown;
  try {
    answer = await Promise.race([session.next(), deadline]);
  } finally {
    clearTimeout(timer);
  }
  if (typeof answer === 'object' && answer !== null && (answer as { type?: unknown }).type === 'refused') {
    const refused = answer as { reason?: unknown; message?: unknown };
    const reason = typeof refused.reason === 'string' ? refused.reason : 'refused';
    // An older build refuses any message other than `run` as `unknown-message`: never a fallback to a local record.
    if (reason === 'unknown-message') return { ok: false, reason: 'peer-too-old', message: PEER_TOO_OLD_POLICY_MESSAGE };
    // The text comes from the peer: bounded printable ASCII only.
    return { ok: false, reason: printable(reason, 40), message: typeof refused.message === 'string' ? printable(refused.message, 400) : 'the peer refused the request' };
  }
  const parsed = parsePolicyReadAnswer(answer, signed.body.id);
  return parsed.ok ? { ok: true, answer: parsed.answer } : { ok: false, reason: 'malformed-answer', message: parsed.message };
}
