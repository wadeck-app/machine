import { POLICY_READ_MAX_CURSOR, newPolicyRead, parsePolicyReadAnswer, printable, signPolicyRead, type PolicyReadAnswer, type SignedPolicyRead } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';

// Client side of the `policy-read` frame (machine-core policyRead.ts, policy-read-from-target.md): the admin machine asks a target for the signed
// policy it enforces now. Read-only on both sides. The answer is only PARSED here: `verifyFetchedBase` (machine-core) decides whether it may be a base.

export const POLICY_READ_ANSWER_TIMEOUT_MS = 15_000;
export const PEER_TOO_OLD_POLICY_MESSAGE =
  'the peer is too old to read its policy (it does not know the policy-read message): update it with `machine cli update` on that machine, then retry. Nothing was signed';

export const PEER_NO_OPS_READ_MESSAGE =
  'the peer does not know the extended policy read (restrictions): it runs an older build that cannot hold restrictions. Update it with `machine cli update` on that machine; until then a restriction to it goes as a whole policy built on a plain read. Nothing was signed';
/** A full store of 256 ops is a handful of pages: more than this is a peer that does not stop. */
export const POLICY_READ_MAX_PAGES = 64;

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
export type ReadPolicyPagesResult = { ok: true; pages: PolicyReadAnswer[] } | { ok: false; reason: string; message: string };

/**
 * The extended read (request v 2, CLI path): signs one request per page with the admin key (a nonce each) and walks the cursor to the last page. The pages are only PARSED
 * here; `verifyFetchedBase` (page 0) and `verifyFetchedOps` (all pages) decide. An older target refuses a v 2 request as `malformed`: that is `peer-ops-unsupported`, never a
 * silent plain read (the caller says what it does instead).
 */
export async function readPolicyWithOps(session: PeerSession, input: ReadPolicyInput): Promise<ReadPolicyPagesResult> {
  const pages: PolicyReadAnswer[] = [];
  let cursor: number | undefined = 0;
  while (cursor !== undefined) {
    if (pages.length >= POLICY_READ_MAX_PAGES || cursor > POLICY_READ_MAX_CURSOR) {
      return { ok: false, reason: 'too-many-pages', message: `the peer answered more than ${POLICY_READ_MAX_PAGES} pages of restrictions: it runs an incompatible version` };
    }
    const body = newPolicyRead({ source: input.source, target: input.target, now: input.now, ops: { cursor } });
    const page: ReadPolicyResult = await sendSignedPolicyRead(session, signPolicyRead(body, input.adminPrivateKeyPkcs8), input.timeoutMs);
    if (!page.ok) {
      return page;
    }
    pages.push(page.answer);
    cursor = page.answer.ops?.next;
  }
  return { ok: true, pages };
}

/** Signs a request with the admin key (CLI path) and sends it. Rejects when the peer does not answer in time. */
export async function readPolicyOnPeer(session: PeerSession, input: ReadPolicyInput): Promise<ReadPolicyResult> {
  const body = newPolicyRead({ source: input.source, target: input.target, now: input.now });
  return sendSignedPolicyRead(session, signPolicyRead(body, input.adminPrivateKeyPkcs8), input.timeoutMs);
}

/** Sends a request that was signed elsewhere (the browser, through the module backend) and reads the answer. */
export async function sendSignedPolicyRead(session: PeerSession, signed: SignedPolicyRead, timeoutMs: number = POLICY_READ_ANSWER_TIMEOUT_MS): Promise<ReadPolicyResult> {
  // MACH-382: asked outside the signed body, which an older target checks field by field; the rest of the frame it ignores.
  const wantKept = signed.body.v === 1;
  session.send({ type: 'policy-read', request: signed, ...(wantKept ? { wantKept } : {}) });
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
    if (reason === 'unknown-message') {
      return { ok: false, reason: 'peer-too-old', message: PEER_TOO_OLD_POLICY_MESSAGE };
    }
    // An older build knows policy-read but refuses a v 2 body (8 keys, version 2) as malformed.
    if (reason === 'malformed' && signed.body.v === 2) {
      return { ok: false, reason: 'peer-ops-unsupported', message: PEER_NO_OPS_READ_MESSAGE };
    }
    // The text comes from the peer: bounded printable ASCII only.
    return { ok: false, reason: printable(reason, 40), message: typeof refused.message === 'string' ? printable(refused.message, 400) : 'the peer refused the request' };
  }
  const parsed = parsePolicyReadAnswer(answer, signed.body.id, { ops: signed.body.v === 2, kept: wantKept });
  return parsed.ok ? { ok: true, answer: parsed.answer } : { ok: false, reason: 'malformed-answer', message: parsed.message };
}
