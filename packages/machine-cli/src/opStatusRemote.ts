import { buildOpStatusRequest, parseOpStatusAnswer, printable, type OpStatusAnswer } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';

// Client side of the `op-status` frame (machine-core opStatus.ts, policy-deltas-candidate.md 3.2): asks a target what became of the restriction ops signed here.
// Unsigned and DISPLAY ONLY: the answer is what the target says, never verified, never an input of `reads`.

export const OP_STATUS_ANSWER_TIMEOUT_MS = 15_000;
export const PEER_TOO_OLD_OP_STATUS_MESSAGE =
  'the peer is too old to report on restrictions (it does not know the op-status message): update it with `machine cli update` on that machine; until then a restriction to it goes as a whole policy, never as an increment';

export type OpStatusResult = { ok: true; answer: OpStatusAnswer } | { ok: false; reason: string; message: string };

/** Sends the question and reads the answer. Throws (before sending) when the list is empty or longer than the frame takes: the caller batches. Rejects when the peer does not answer in time. */
export async function askOpStatus(session: PeerSession, ids: readonly string[], timeoutMs: number = OP_STATUS_ANSWER_TIMEOUT_MS): Promise<OpStatusResult> {
  const request = buildOpStatusRequest(ids);
  session.send(request);
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer from the peer within ${timeoutMs} ms: it may be busy or unreachable; check \`machine status\` on the peer machine`)), timeoutMs);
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
    // An older build refuses any message other than `run` as `unknown-message`; its text is the peer's, bounded printable ASCII only.
    if (reason === 'unknown-message') {
      return { ok: false, reason: 'peer-too-old', message: PEER_TOO_OLD_OP_STATUS_MESSAGE };
    }
    return { ok: false, reason: printable(reason, 40), message: typeof refused.message === 'string' ? printable(refused.message, 400) : 'the peer refused the question' };
  }
  const parsed = parseOpStatusAnswer(answer, request.id, request.ids);
  return parsed.ok ? { ok: true, answer: parsed.answer } : { ok: false, reason: 'malformed-answer', message: parsed.message };
}
