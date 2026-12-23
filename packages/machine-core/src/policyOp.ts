import { createHash, randomBytes } from 'node:crypto';
import { canonicalize, signingInput, type Json } from './canonical.js';
import { INVALID_ADMIN_KEY_MESSAGE, tryKeyId, verifyBytes } from './keys.js';
import { MANAGED_LOCALLY_MESSAGE, OP_ID_PATTERN, SHELLS, UPDATE_HINT, commandTextProblem, type PolicyMode, type Shell } from './policy.js';
import { hasAliasMarker } from './commandAlias.js';
import { signDocument } from './signed.js';

// The signed restriction op (policy-deltas-candidate.md 2.1, hard rule 4 as amended): ONE signed batch of restrictions (remove an allow entry, add a block)
// for ONE target, valid in a window, with NO base version. Pure, no I/O, no clock: the caller gives `now`.
//
// The op is the payload of a sealed document envelope (kind `policy-op`, package 4) and carries its OWN signature in its OWN domain, so that a signature made
// for a policy never verifies as an op and the reverse (T-176). The window (`notBefore`/`notAfter`) is an ADMISSION window: `verifyPolicyOp` never looks at it,
// because a stored op is re-verified at every load, months after its window closed.

export const POLICY_OP_DOMAIN = 'machine/policy-op/v1';
/** Format of the op body. */
export const POLICY_OP_VERSION = 1;
/** The op level this build understands (a target reports it; a higher level is refused `unknown-level`). */
export const POLICY_OP_LEVEL = 1;
export const OP_DEFAULT_WINDOW_SECONDS = 3 * 86_400;
export const OP_MAX_WINDOW_SECONDS = 30 * 86_400;
export const OP_MAX_ITEMS = 32;
/** The inner signed op (body and signature as canonical JSON), at most this many bytes. */
export const OP_MAX_BYTES = 16 * 1024;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEY_ID = /^[0-9a-f]{32}$/;
const SIGNATURE_PLACEHOLDER = 'x'.repeat(86);

export type OpAction = 'remove' | 'put';
export type OpScope = 'all' | 'list';

/**
 * One restriction. `list` is `defaults`, `peers.<uuid>` (action `remove`) or `deny` (action `put`). `text` is as signed (alias form kept), `expanded` its
 * one-pass expansion at signing: a plain line without `<@`, so that a changed or removed alias never lifts a block nor hides an entry from a removal (2.4).
 * `scope` (`remove` on `defaults` only): `all` (the default) also reaches every own list holding an equivalent entry, `list` the defaults only.
 */
export interface OpItem {
  list: string;
  shell: Shell;
  text: string;
  action: OpAction;
  expanded: string;
  scope?: OpScope;
}

export interface PolicyOpBody {
  v: 1;
  /** The op level needed to read this op. */
  level: number;
  /** Random 128-bit id, NEVER reused: signing again after an expiry creates a NEW op with a new id and a new window. */
  id: string;
  target: string;
  adminKeyId: string;
  /** The signing machine (display only: one admin key everywhere). */
  signer: string;
  issuedAt: number;
  notBefore: number;
  notAfter: number;
  items: OpItem[];
}

export interface SignedPolicyOp {
  body: PolicyOpBody;
  signature: string;
}

/** A fresh op id (22 base64url characters). */
export const newOpId = (): string => randomBytes(16).toString('base64url');

export interface BuildPolicyOpInput {
  target: string;
  adminKeyId: string;
  signer: string;
  now: number;
  items: OpItem[];
  /** Default: a new random id. Tests only: an id is never reused in production. */
  id?: string;
  /** Default 3 days, at most 30. */
  windowSeconds?: number;
}

export function buildPolicyOp(input: BuildPolicyOpInput): PolicyOpBody {
  const window = input.windowSeconds ?? OP_DEFAULT_WINDOW_SECONDS;
  if (!Number.isSafeInteger(window) || window < 1 || window > OP_MAX_WINDOW_SECONDS) {
    throw new Error(`policy-op: the window is ${String(window)} seconds, it must be between 1 second and 30 days (at most 30 days: the relay drops a document after 30 days): choose a shorter window`);
  }
  return {
    v: 1,
    level: POLICY_OP_LEVEL,
    id: input.id ?? newOpId(),
    target: input.target,
    adminKeyId: input.adminKeyId,
    signer: input.signer,
    issuedAt: input.now,
    notBefore: input.now,
    notAfter: input.now + window,
    items: input.items,
  };
}

const posInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;

/** The text of a list name problem, or undefined. */
function listProblem(list: unknown): string | undefined {
  if (list === 'defaults' || list === 'deny') return undefined;
  if (typeof list === 'string' && list.startsWith('peers.') && UUID_V4.test(list.slice('peers.'.length))) return undefined;
  return `list must be "defaults", "deny" or "peers.<uuid>" (a lowercase version 4 UUID), got ${JSON.stringify(list)}`;
}

function assertItem(raw: unknown, index: number): asserts raw is OpItem {
  const where = `policy-op: items[${index}]`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${where} must be an object`);
  const item = raw as Record<string, unknown>;
  for (const key of Object.keys(item)) {
    if (!['list', 'shell', 'text', 'action', 'expanded', 'scope'].includes(key)) throw new Error(`${where}: unknown field "${key}"`);
  }
  const lp = listProblem(item.list);
  if (lp !== undefined) throw new Error(`${where}: ${lp}`);
  if (!SHELLS.includes(item.shell as Shell)) throw new Error(`${where}: shell must be one of ${SHELLS.join(', ')} (got ${String(item.shell)})`);
  if (item.action !== 'remove' && item.action !== 'put') throw new Error(`${where}: action must be "remove" or "put" (got ${JSON.stringify(item.action)})`);
  if (item.action === 'put' && item.list !== 'deny') {
    throw new Error(`${where}: an allow is never an op (it widens): "put" is only for the deny list; allow it with a whole policy, signed after a read (machine admin allow <machine> -- <command>)`);
  }
  if (item.action === 'remove' && item.list === 'deny') {
    throw new Error(`${where}: lifting a block (unblock) is never an op (it widens): sign a whole policy, built on a read of the target (machine admin block <machine> --remove)`);
  }
  for (const key of ['text', 'expanded'] as const) {
    if (typeof item[key] !== 'string') throw new Error(`${where}: ${key} must be a string`);
    const problem = commandTextProblem(item[key] as string);
    if (problem !== undefined) throw new Error(`${where}: ${key}: ${problem}`);
  }
  const { text, expanded } = item as { text: string; expanded: string };
  if (hasAliasMarker(expanded)) throw new Error(`${where}: expanded must be a plain line without <@ (it is the expansion of text at signing): expand the alias before signing`);
  if (!hasAliasMarker(text) && text !== expanded) throw new Error(`${where}: text holds no alias, so expanded must equal it (text "${text}", expanded "${expanded}")`);
  if ('scope' in item) {
    if (item.action !== 'remove' || item.list !== 'defaults') throw new Error(`${where}: scope is only for a remove on "defaults" (a peer list is always reached alone, a block has no scope)`);
    if (item.scope !== 'all' && item.scope !== 'list') throw new Error(`${where}: scope must be "all" or "list" (got ${JSON.stringify(item.scope)})`);
  }
}

const BODY_KEYS = ['v', 'level', 'id', 'target', 'adminKeyId', 'signer', 'issuedAt', 'notBefore', 'notAfter', 'items'];

/** Strict reading of an op body: every field named, nothing unknown, every refusal says which field and what to write. */
export function assertPolicyOpBody(value: unknown): asserts value is PolicyOpBody {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('policy-op: the body must be an object');
  const r = value as Record<string, unknown>;
  for (const key of Object.keys(r)) if (!BODY_KEYS.includes(key)) throw new Error(`policy-op: unknown field "${key}"`);
  for (const key of BODY_KEYS) if (!(key in r)) throw new Error(`policy-op: missing field "${key}"`);
  if (r.v !== POLICY_OP_VERSION) throw new Error(`policy-op: unsupported format ${String(r.v)} (this build reads format ${POLICY_OP_VERSION}): ${UPDATE_HINT}`);
  if (!posInt(r.level)) throw new Error('policy-op: level must be a positive integer');
  if (r.level > POLICY_OP_LEVEL) throw new Error(`policy-op: op level ${r.level} is above the level ${POLICY_OP_LEVEL} this build understands: ${UPDATE_HINT}`);
  if (typeof r.id !== 'string' || !OP_ID_PATTERN.test(r.id)) throw new Error('policy-op: id must be 22 base64url characters (128 random bits)');
  if (typeof r.target !== 'string' || !UUID_V4.test(r.target)) throw new Error('policy-op: target must be a lowercase version 4 UUID');
  if (typeof r.adminKeyId !== 'string' || !KEY_ID.test(r.adminKeyId)) throw new Error('policy-op: adminKeyId must be 32 lowercase hex characters');
  if (typeof r.signer !== 'string' || !UUID_V4.test(r.signer)) throw new Error('policy-op: signer must be a lowercase version 4 UUID (the signing machine)');
  for (const key of ['issuedAt', 'notBefore', 'notAfter'] as const) if (!posInt(r[key])) throw new Error(`policy-op: ${key} must be epoch seconds`);
  const { notBefore, notAfter } = r as { notBefore: number; notAfter: number };
  if (notAfter <= notBefore) throw new Error('policy-op: notAfter must be after notBefore');
  if (notAfter - notBefore > OP_MAX_WINDOW_SECONDS) throw new Error('policy-op: the window is longer than 30 days (the relay drops a document after 30 days): shorten it');
  if (!Array.isArray(r.items)) throw new Error('policy-op: items must be a list');
  if (r.items.length === 0) throw new Error('policy-op: an op needs at least one item');
  if (r.items.length > OP_MAX_ITEMS) throw new Error(`policy-op: ${r.items.length} items, the limit is ${OP_MAX_ITEMS}: split the batch in several ops`);
  r.items.forEach((item, i) => assertItem(item, i));
}

function sizeProblem(signed: { body: unknown; signature: unknown }): string | undefined {
  let bytes: number;
  try {
    bytes = Buffer.byteLength(canonicalize(signed as unknown as Json), 'utf8');
  } catch (e) {
    return `it cannot be canonicalized (${(e as Error).message})`;
  }
  if (bytes > OP_MAX_BYTES) return `the signed op is ${bytes} bytes, the limit is ${OP_MAX_BYTES / 1024} KiB: split the batch in several ops or shorten the texts`;
  return undefined;
}

/** Sign with the admin key. Throws when the body is invalid or the signed op would exceed 16 KiB. */
export function signPolicyOp(body: PolicyOpBody, adminPrivateKeyPkcs8: Uint8Array): SignedPolicyOp {
  assertPolicyOpBody(body);
  const problem = sizeProblem({ body, signature: SIGNATURE_PLACEHOLDER });
  if (problem !== undefined) throw new Error(`policy-op: ${problem}`);
  return { body, signature: signDocument(POLICY_OP_DOMAIN, body as unknown as Json, adminPrivateKeyPkcs8) };
}

/** sha256 (hex) of the canonical serialization of the whole signed object `{body, signature}`: never depends on file formatting. */
export function policyOpDigest(signed: SignedPolicyOp): string {
  return createHash('sha256').update(canonicalize({ body: signed.body, signature: signed.signature } as unknown as Json), 'utf8').digest('hex');
}

export type PolicyOpFailure = 'malformed' | 'unknown-level' | 'invalid-admin-key' | 'wrong-mode' | 'wrong-admin-key' | 'bad-signature' | 'wrong-target';
export type PolicyOpResult = { ok: true; body: PolicyOpBody } | { ok: false; reason: PolicyOpFailure; message: string };

export interface VerifyPolicyOpContext {
  /** The pinned admin public key of the verifying machine. */
  adminPublicKey: string;
  targetUuid: string;
  /** The mode of THIS machine (default `admin`): a machine that manages its own list takes no op. */
  mode?: PolicyMode;
}

/**
 * Shape, level, mode, pinned key, signature (domain `machine/policy-op/v1`), target. NO window and NO clock: used at admission AND at every load of the store.
 */
export function verifyPolicyOp(signed: unknown, ctx: VerifyPolicyOpContext): PolicyOpResult {
  const malformed = (message: string): PolicyOpResult => ({ ok: false, reason: 'malformed', message });
  if (typeof signed !== 'object' || signed === null || Array.isArray(signed)) return malformed('policy-op: the op must be an object { body, signature }');
  const { body, signature } = signed as { body?: unknown; signature?: unknown };
  if (typeof signature !== 'string' || typeof body !== 'object' || body === null) return malformed('policy-op: the op must hold a body and a signature');
  const size = sizeProblem({ body, signature });
  if (size !== undefined) return malformed(`policy-op: ${size}`);
  const level = (body as { level?: unknown }).level;
  if (typeof level === 'number' && Number.isSafeInteger(level) && level > POLICY_OP_LEVEL) {
    return { ok: false, reason: 'unknown-level', message: `policy-op: op level ${level} is above the level ${POLICY_OP_LEVEL} this build understands: ${UPDATE_HINT}, then send the restriction again` };
  }
  try {
    assertPolicyOpBody(body);
  } catch (e) {
    return malformed((e as Error).message);
  }
  if ((ctx.mode ?? 'admin') === 'local') return { ok: false, reason: 'wrong-mode', message: MANAGED_LOCALLY_MESSAGE };
  const pinned = tryKeyId(ctx.adminPublicKey);
  if (pinned === undefined) return { ok: false, reason: 'invalid-admin-key', message: INVALID_ADMIN_KEY_MESSAGE };
  if (body.adminKeyId !== pinned) {
    return { ok: false, reason: 'wrong-admin-key', message: `policy-op: the op is certified by key ${body.adminKeyId}, but this machine pins admin key ${pinned}: sign it with the admin key of this network` };
  }
  let input: Uint8Array;
  try {
    input = signingInput(POLICY_OP_DOMAIN, body as unknown as Json);
  } catch (e) {
    return malformed(`policy-op: ${(e as Error).message}`);
  }
  if (!verifyBytes(ctx.adminPublicKey, input, signature)) {
    return { ok: false, reason: 'bad-signature', message: 'policy-op: the op has an invalid signature; it was altered or not signed by the admin key of this network' };
  }
  if (body.target !== ctx.targetUuid) {
    return { ok: false, reason: 'wrong-target', message: `policy-op: the op is written for machine ${body.target}, not for this machine (${ctx.targetUuid})` };
  }
  return { ok: true, body };
}
