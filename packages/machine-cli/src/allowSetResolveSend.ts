import { buildAllowSetResolve, parseAllowSetResolveAck, printable, type AllowSetResolveAck } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { openPeerSession } from './denyRemote.js';

// The sender side of `allow-set-resolve` (allow-set-request.md, slice 2): this machine is named in the notice-recipients list of the target and marks entries of a set
// declined, or denies the set. RESTRICTING only: no signature, no passphrase. The target decides who may from the authenticated connection; this side never claims an identity.

export const RESOLVE_ANSWER_TIMEOUT_MS = 10_000;

export type ResolveOnPeerResult = { ok: true; ack: AllowSetResolveAck } | { ok: false; reason: string; message: string };

export interface ResolveInput {
  /** The set id, or its first 8 or more characters. */
  id: string;
  declined?: readonly number[];
  deny?: boolean;
  reason?: string;
  peerName: string;
  timeoutMs?: number;
}

export const PEER_TOO_OLD_RESOLVE = (name: string): string => `${name} is too old to resolve sets (it does not know the allow-set-resolve message): run \`machine cli update\` on ${name}`;

export async function resolveOnPeer(session: Pick<PeerSession, 'send' | 'next'>, input: ResolveInput): Promise<ResolveOnPeerResult> {
  const timeoutMs = input.timeoutMs ?? RESOLVE_ANSWER_TIMEOUT_MS;
  session.send(buildAllowSetResolve({ id: input.id, ...(input.declined !== undefined ? { declined: input.declined } : {}), ...(input.deny === true ? { deny: true } : {}), ...(input.reason !== undefined ? { reason: input.reason } : {}) }));
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer from ${input.peerName} within ${timeoutMs} ms: it may be busy or unreachable; check the set with \`machine requests ${input.peerName}\``)), timeoutMs);
  });
  let answer: unknown;
  try {
    answer = await Promise.race([session.next(), deadline]);
  } catch (e) {
    return { ok: false, reason: 'no-answer', message: (e as Error).message.startsWith('no answer') ? (e as Error).message : `the connection to ${input.peerName} broke before it answered (${(e as Error).message}): check the set with \`machine requests ${input.peerName}\`` };
  } finally {
    clearTimeout(timer);
  }
  const a = (typeof answer === 'object' && answer !== null ? answer : {}) as { type?: unknown; reason?: unknown; message?: unknown };
  if (a.type === 'allow-set-resolve-ack') {
    const parsed = parseAllowSetResolveAck(answer);
    return parsed.ok ? { ok: true, ack: parsed.ack } : { ok: false, reason: 'unexpected-answer', message: `${input.peerName} answered with a malformed acknowledgement (${printable(parsed.message, 200)}): it runs an incompatible version; run \`machine cli update\` on both machines` };
  }
  if (a.type === 'refused') {
    const reason = typeof a.reason === 'string' ? a.reason : 'refused';
    // An older build refuses any message it does not know as `unknown-message`.
    if (reason === 'unknown-message') {
      return { ok: false, reason: 'peer-too-old', message: PEER_TOO_OLD_RESOLVE(input.peerName) };
    }
    // The text comes from the peer: bounded printable ASCII only.
    return { ok: false, reason: printable(reason, 40), message: typeof a.message === 'string' ? printable(a.message, 600) : `${input.peerName} refused to resolve the set` };
  }
  return { ok: false, reason: 'unexpected-answer', message: `${input.peerName} answered something that is not an acknowledgement: it runs an incompatible version; run \`machine cli update\` on both machines` };
}

/** Connects to the trusted peer (no wake) and sends one `allow-set-resolve`. */
export async function resolveSetRemote(configDir: string, reference: string, input: Omit<ResolveInput, 'peerName'>, now: number, options: { allowLocal?: boolean; address?: string } = {}): Promise<ResolveOnPeerResult> {
  const opened = await openPeerSession(configDir, reference, now, options, {
    thisMachine: (ref) => `"${ref}" is not a trusted peer of this machine: see \`machine list\``,
    unreachable: (name, cause) => `cannot reach ${name} to resolve the set: ${cause}. The set stays as it is there until it expires; try again when ${name} is online`,
  });
  if (!opened.ok) {
    return opened;
  }
  try {
    return await resolveOnPeer(opened.session, { ...input, peerName: opened.peer.name });
  } finally {
    opened.session.close();
  }
}

const REMOTE_SHAPE = 'expected {"peer": "<machine>", "id": "<set id>", "declined": [<entry numbers>]} or {"peer": "<machine>", "id": "<set id>", "deny": true, "reason": "<optional text>"}';
const bad = (message: string): { ok: false; reason: string; message: string } => ({ ok: false, reason: 'bad-payload', message });

/**
 * The daemon command `allowSetResolveRemote` (the Requests page, allow-set-request.md slice 3): `{ peer, id, declined?, deny?, reason? }`. The payload is checked here, before any
 * connection: nothing but what restricts can travel (no policy, no key), and a resolve that does nothing is refused instead of sent.
 */
export async function allowSetResolveRemoteCommand(configDir: string, payload: unknown, now: number, options: { allowLocal?: boolean; address?: string } = {}): Promise<ResolveOnPeerResult> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return bad(REMOTE_SHAPE);
  }
  const p = payload as Record<string, unknown>;
  const extra = Object.keys(p).find((k) => !['peer', 'id', 'declined', 'deny', 'reason'].includes(k));
  if (extra !== undefined) {
    return bad(`the field "${extra.slice(0, 40)}" is not accepted: a resolve only restricts and carries no policy and no key (${REMOTE_SHAPE})`);
  }
  if (typeof p['peer'] !== 'string' || p['peer'].length === 0) {
    return bad(`"peer" must be the name, alias or uuid of the machine that holds the set (${REMOTE_SHAPE})`);
  }
  if (typeof p['id'] !== 'string' || p['id'].length === 0) {
    return bad(`"id" must be the id of the set, or its first 8 or more characters (${REMOTE_SHAPE})`);
  }
  const deny = p['deny'];
  if (deny !== undefined && deny !== true) {
    return bad(`"deny" can only be true (${REMOTE_SHAPE})`);
  }
  const declined = p['declined'];
  if (declined !== undefined && (!Array.isArray(declined) || declined.length === 0 || !declined.every((n) => Number.isSafeInteger(n) && (n as number) >= 1))) {
    return bad(`"declined" must be a non-empty list of entry numbers, each 1 or more (${REMOTE_SHAPE})`);
  }
  if (p['reason'] !== undefined && (deny !== true || typeof p['reason'] !== 'string')) {
    return bad(`"reason" is the text of a Deny: it needs "deny": true and must be text (${REMOTE_SHAPE})`);
  }
  if ((deny === true) === (declined !== undefined)) {
    return bad(`say what to resolve: either "deny": true (the whole set) or "declined": [entries], not both and not neither (${REMOTE_SHAPE})`);
  }
  return resolveSetRemote(configDir, p['peer'], { id: p['id'], ...(declined !== undefined ? { declined: declined as number[] } : {}), ...(deny === true ? { deny: true } : {}), ...(typeof p['reason'] === 'string' ? { reason: p['reason'] } : {}) }, now, options);
}
