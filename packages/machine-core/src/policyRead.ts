import { randomBytes, randomUUID } from 'node:crypto';
import { signingInput } from './canonical.js';
import { decodeBase64urlStrict, tryKeyId, verifyBytes } from './keys.js';
import { assertPolicyBody, POLICY_MAX_VERSION, UPDATE_HINT, verifyPolicySignature, type PolicyMode, type SignedPolicy } from './policy.js';
import { isUuid } from './reference.js';
import { signDocument } from './signed.js';

// The `policy-read` frame pair (policy-read-from-target.md): the ADMIN asks a target for the signed policy it enforces NOW, so that a change is
// built on the target's real version and never on a local record. One request, one answer, both read-only.
//
//   request  { "type": "policy-read", "request": { "body": PolicyReadBody, "signature": base64url } }
//   answer   PolicyReadAnswer (type "policy-read"), or the usual { "type": "refused", "reason", "message" }
//
// The request is signed with the ADMIN key (domain below): the answer is the whole allow list, which no other frame reveals. It names the target, the
// machine whose channel carries it (`source`), a nonce and a lifetime of at most 60 seconds, like `requests-list` (without `limit`).
// The answer repeats nothing the admin has to trust: the document is the SignedPolicy as signed, verified again by `verifyFetchedBase`.

export const POLICY_READ_DOMAIN = 'machine/policy-read/v1';
export const POLICY_READ_LIFETIME_SECONDS = 30;
export const POLICY_READ_MAX_LIFETIME_SECONDS = 60;
export const POLICY_READ_SKEW_SECONDS = 30;
/** One read per edit plus retries; never polled. */
export const MAX_POLICY_READS_PER_MINUTE = 12;
/** What the reader accepts for the document (JSON): a policy is capped at 64 KiB by the writers, 96 KiB leaves room for the envelope. */
export const POLICY_READ_MAX_DOCUMENT_BYTES = 96 * 1024;

export interface PolicyReadBody {
  v: 1;
  id: string;
  nonce: string;
  /** UUID of the machine that sends the frame (the admin machine): it must be the one authenticated on the connection. */
  source: string;
  target: string;
  issuedAt: number;
  expiresAt: number;
}

export interface SignedPolicyRead {
  body: PolicyReadBody;
  signature: string;
}

export function newPolicyRead(input: { source: string; target: string; now: number; lifetimeSeconds?: number }): PolicyReadBody {
  return {
    v: 1,
    id: randomUUID(),
    nonce: randomBytes(16).toString('base64url'),
    source: input.source,
    target: input.target,
    issuedAt: input.now,
    expiresAt: input.now + (input.lifetimeSeconds ?? POLICY_READ_LIFETIME_SECONDS),
  };
}

export function signPolicyRead(body: PolicyReadBody, adminPrivateKeyPkcs8: Uint8Array): SignedPolicyRead {
  return { body, signature: signDocument(POLICY_READ_DOMAIN, body as never, adminPrivateKeyPkcs8) };
}

export type PolicyReadFailure = 'malformed' | 'bad-signature' | 'wrong-target' | 'source-mismatch' | 'lifetime-too-long' | 'not-yet-valid' | 'expired';
export type PolicyReadResult = { ok: true; body: PolicyReadBody } | { ok: false; reason: PolicyReadFailure; message: string };

export interface VerifyPolicyReadContext {
  /** The pinned admin public key of the verifying machine. */
  adminPublicKey: string;
  selfUuid: string;
  /** UUID of the machine authenticated on this connection. */
  peerUuid: string;
  now: number;
}

function wellFormed(signed: unknown): signed is SignedPolicyRead {
  if (typeof signed !== 'object' || signed === null) return false;
  const { body, signature } = signed as { body?: unknown; signature?: unknown };
  if (typeof signature !== 'string' || typeof body !== 'object' || body === null) return false;
  const b = body as Record<string, unknown>;
  if (b['v'] !== 1) return false;
  for (const key of ['id', 'source', 'target']) if (typeof b[key] !== 'string' || !isUuid(b[key] as string)) return false;
  if (typeof b['nonce'] !== 'string') return false;
  try {
    decodeBase64urlStrict(b['nonce'], 16, 'nonce');
  } catch {
    return false;
  }
  if (!Number.isSafeInteger(b['issuedAt']) || !Number.isSafeInteger(b['expiresAt']) || (b['expiresAt'] as number) <= (b['issuedAt'] as number)) return false;
  return Object.keys(b).length === 7;
}

export function verifyPolicyRead(signed: unknown, ctx: VerifyPolicyReadContext): PolicyReadResult {
  if (!wellFormed(signed)) return { ok: false, reason: 'malformed', message: 'request refused: it is not a well-formed policy-read request' };
  const { body, signature } = signed;
  let input: Uint8Array;
  try {
    input = signingInput(POLICY_READ_DOMAIN, body as never);
  } catch {
    return { ok: false, reason: 'malformed', message: 'request refused: it cannot be canonicalized' };
  }
  if (!verifyBytes(ctx.adminPublicKey, input, signature)) {
    return { ok: false, reason: 'bad-signature', message: 'request refused: only the admin of this network may read the policy of this machine, and the signature does not match the admin key pinned on this machine' };
  }
  if (body.target !== ctx.selfUuid) return { ok: false, reason: 'wrong-target', message: 'request refused: it is addressed to another machine' };
  if (body.source !== ctx.peerUuid) return { ok: false, reason: 'source-mismatch', message: 'request refused: it names another machine than the one authenticated on this connection' };
  if (body.expiresAt - body.issuedAt > POLICY_READ_MAX_LIFETIME_SECONDS) {
    return { ok: false, reason: 'lifetime-too-long', message: `request refused: it is valid for longer than ${POLICY_READ_MAX_LIFETIME_SECONDS} seconds` };
  }
  if (ctx.now < body.issuedAt - POLICY_READ_SKEW_SECONDS) return { ok: false, reason: 'not-yet-valid', message: 'request refused: it is dated in the future; check that the clocks of both machines are correct' };
  if (ctx.now > body.expiresAt + POLICY_READ_SKEW_SECONDS) return { ok: false, reason: 'expired', message: 'request refused: it has expired; check that the clocks of both machines are correct' };
  return { ok: true, body };
}

export interface PolicyReadData {
  id: string;
  /** Epoch seconds on the answering machine. */
  now: number;
  /** The policy line in force on the target. */
  mode: PolicyMode;
  /** `state.version` of that line (0: none ever applied). */
  version: number;
  /** `state.highestSeen` of that line. */
  highestSeen: number;
  /** Only when `mode` is `admin` and `version > 0`: the signed policy as the daemon enforces it now. */
  document?: SignedPolicy;
}

export interface PolicyReadAnswer extends PolicyReadData {
  type: 'policy-read';
}

/** The answer frame. A document is never cut: when it does not fit `maxBytes` (the frame cap of the channel) this throws, naming the size. */
export function buildPolicyReadAnswer(data: PolicyReadData, maxBytes: number): PolicyReadAnswer {
  const { document, ...rest } = data;
  const answer: PolicyReadAnswer = { type: 'policy-read', ...rest, ...(document === undefined ? {} : { document }) };
  const size = Buffer.byteLength(JSON.stringify(answer));
  if (size > maxBytes) throw new Error(`the policy does not fit the frame limit of ${maxBytes} bytes (the answer is ${size} bytes): remove entries from the policy of this machine`);
  return answer;
}

export type ParsedPolicyReadAnswer = { ok: true; answer: PolicyReadAnswer } | { ok: false; message: string };

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const ANSWER_KEYS = ['type', 'id', 'now', 'mode', 'version', 'highestSeen', 'document'];

/**
 * What the admin machine reads from a target: validated strictly (an unknown field, a wrong type or a document over the cap is an incompatible
 * version, never ignored). The document is NOT verified here: `verifyFetchedBase` does (signature, target, version).
 */
export function parsePolicyReadAnswer(raw: unknown, expectedId: string): ParsedPolicyReadAnswer {
  const bad = (why: string): ParsedPolicyReadAnswer => ({ ok: false, message: `the peer answered with a malformed policy (${why}): it runs an incompatible version` });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad('not an object');
  const a = raw as Record<string, unknown>;
  if (a['type'] !== 'policy-read' || a['id'] !== expectedId) return bad('it answers another request');
  for (const key of Object.keys(a)) if (!ANSWER_KEYS.includes(key)) return bad(`unknown field "${key.slice(0, 40).replace(/[^\x20-\x7e]/g, '?')}"`);
  if (a['mode'] !== 'admin' && a['mode'] !== 'local') return bad('mode');
  if (!isCount(a['now']) || !isCount(a['version']) || !isCount(a['highestSeen'])) return bad('counters');
  let document: SignedPolicy | undefined;
  if (a['document'] !== undefined) {
    if (a['mode'] !== 'admin' || a['version'] === 0) return bad('a document for a machine without an admin policy');
    const d = a['document'];
    if (typeof d !== 'object' || d === null || Array.isArray(d)) return bad('document');
    const keys = Object.keys(d);
    const { body, signature } = d as { body?: unknown; signature?: unknown };
    if (keys.length !== 2 || typeof signature !== 'string' || typeof body !== 'object' || body === null || Array.isArray(body)) return bad('document');
    if (Buffer.byteLength(JSON.stringify(d)) > POLICY_READ_MAX_DOCUMENT_BYTES) {
      return { ok: false, message: `the peer answered with a policy document that is too large (over ${POLICY_READ_MAX_DOCUMENT_BYTES} bytes): it runs an incompatible version` };
    }
    document = d as SignedPolicy;
  }
  return { ok: true, answer: { type: 'policy-read', id: expectedId, now: a['now'], mode: a['mode'], version: a['version'], highestSeen: a['highestSeen'], ...(document === undefined ? {} : { document }) } };
}

export interface FetchedBaseContext {
  /** The pinned admin public key of THIS machine. */
  adminPublicKey: string;
  targetUuid: string;
  targetName: string;
  /** Epoch seconds, for the age of the cache in a warning. */
  now: number;
  /** The last verified copy this machine holds, if any (display data and floor of check 10). */
  cache?: { version: number; readAt?: number };
}

export type FetchedBaseFailure = 'mode-local' | 'inconsistent' | 'wrong-target' | 'wrong-admin-key' | 'bad-signature' | 'unsupported-body-version' | 'invalid-document' | 'restored-target';
export type FetchedBase = { ok: true; version: number; highestSeen: number; base: SignedPolicy | undefined; warnings: string[] } | { ok: false; reason: FetchedBaseFailure; cause: string; fix: string; message: string };

const failure = (reason: FetchedBaseFailure, cause: string, fix: string): FetchedBase => ({ ok: false, reason, cause, fix, message: `${cause}: ${fix}` });
const clip = (text: unknown): string => (typeof text === 'string' ? text.slice(0, 64).replace(/[^\x20-\x7e]/g, '?') : String(text));

/**
 * The checks 3 to 10 of policy-read-from-target.md, in order, on an answer already parsed (checks 1 and 2 are the connection and the parser).
 * Pure: the caller decides what to show and whether to go on. A failure carries the cause and the next step.
 */
export function verifyFetchedBase(answer: PolicyReadAnswer, ctx: FetchedBaseContext): FetchedBase {
  const name = ctx.targetName;
  if (answer.mode === 'local') {
    return failure('mode-local', `"${name}" manages its own allow list (policy mode local): an admin signature would be refused there`, `run \`machine policy allow -- <command>\` on that machine, or \`machine policy delegate\` there to give the list back to the admin first. Nothing was signed`);
  }
  let base: SignedPolicy | undefined;
  if (answer.version === 0) {
    if (answer.document !== undefined) return failure('inconsistent', `${name} says it has no policy yet (version 0) but sent a document`, `update ${name}: \`machine cli update\` on it. Nothing was signed`);
  } else {
    const document = answer.document;
    if (document === undefined) return failure('inconsistent', `${name} says it is at policy version ${answer.version} but sent no document`, `update ${name}: \`machine cli update\` on it, then retry. Nothing was signed`);
    const body = document.body as unknown as Record<string, unknown>;
    if (body['target'] !== ctx.targetUuid) {
      return failure('wrong-target', `the policy sent by ${name} is written for machine ${clip(body['target'])}, not for ${ctx.targetUuid}`, `${name} holds the document of another machine: check \`machine list\` and the policy files of that machine. Nothing was signed`);
    }
    if (body['version'] !== answer.version) {
      return failure('inconsistent', `${name} says it is at policy version ${answer.version} but the document it sent is version ${clip(body['version'])}`, `its policy store is inconsistent: reinstall the current policy there with \`machine policy install <file>\`, then retry. Nothing was signed`);
    }
    const pinned = tryKeyId(ctx.adminPublicKey);
    if (pinned === undefined) return failure('wrong-admin-key', 'the admin key pinned on this machine is invalid', 'run `machine admin key status` on this machine. Nothing was signed');
    if (body['adminKeyId'] !== pinned) {
      return failure('wrong-admin-key', `the policy sent by ${name} is signed by key ${clip(body['adminKeyId'])}, this machine pins ${pinned}`, `${name} follows another admin, or was altered: compare \`machine admin key status\` on both machines. Nothing was signed`);
    }
    if (typeof document.signature !== 'string' || !verifyPolicySignature(document, ctx.adminPublicKey, 'admin')) {
      return failure('bad-signature', `the policy sent by ${name} does not carry a valid signature of the admin key (it was altered)`, `reinstall the current policy on ${name} with \`machine policy install <file>\`, or sign a new one from this machine once it is reachable. Nothing was signed`);
    }
    const bodyVersion = body['v'];
    if (typeof bodyVersion === 'number' && bodyVersion > POLICY_MAX_VERSION) {
      return failure('unsupported-body-version', `the policy of ${name} has body version ${bodyVersion}, this build reads up to ${POLICY_MAX_VERSION}: it cannot build on what it cannot parse`, `${UPDATE_HINT} (THIS machine, not ${name}), then retry. Nothing was signed`);
    }
    try {
      assertPolicyBody(document.body);
    } catch (e) {
      return failure('invalid-document', `the policy sent by ${name} is signed but not a valid policy (${(e as Error).message})`, `compare the builds of both machines (\`machine --version\`) and update the older one with \`machine cli update\`. Nothing was signed`);
    }
    // notBefore / notAfter are NOT a condition of a base: they bound when a document may be APPLIED, an installed one stays in force.
    base = document;
  }
  if (answer.highestSeen > answer.version) {
    return failure('restored-target', `${name} is at policy version ${answer.version} but already applied version ${answer.highestSeen} once: it was restored from an older copy and refuses any new document (rollback)`, 'it needs local recovery (see getting-started.md); nothing signed here can repair it. Nothing was signed');
  }
  const warnings: string[] = [];
  if (ctx.cache !== undefined && answer.version < ctx.cache.version) {
    const age = ctx.cache.readAt === undefined ? '' : ` (read ${Math.max(0, Math.round((ctx.now - ctx.cache.readAt) / 60))} min ago)`;
    warnings.push(`${name} is at policy version ${answer.version}, older than the version ${ctx.cache.version} this machine saw${age}: it may have been restored. The change is built on the version it reports; if that is wrong the machine refuses it`);
  }
  return { ok: true, version: answer.version, highestSeen: answer.highestSeen, base, warnings };
}
