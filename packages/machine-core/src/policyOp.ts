import { createHash, randomBytes } from 'node:crypto';
import { canonicalize, signingInput, type Json } from './canonical.js';
import { INVALID_ADMIN_KEY_MESSAGE, tryKeyId, verifyBytes } from './keys.js';
import { MANAGED_LOCALLY_MESSAGE, OP_ID_PATTERN, SHELLS, UPDATE_HINT, assertEntries, commandTextProblem, type Limits, type PolicyMode, type Shell } from './policy.js';
import { hasAliasMarker } from './commandAlias.js';
import type { InputDeclaration } from './inputDeclaration.js';
import { SKEW_SECONDS, WINDOW_MAX_SECONDS, checkAdmission, type FoldWrite, type Refusal } from './convergentFold.js';
import { looksLikePlaceholder } from './template.js';
import { signDocument } from './signed.js';

// The signed restriction op (policy-deltas-candidate.md 2.1, hard rule 4 as amended): ONE signed batch of restrictions (remove an allow entry, add a block)
// for ONE target, valid in a window, with NO base version. Pure, no I/O, no clock: the caller gives `now`.
//
// The op is the payload of a sealed document envelope (kind `policy-op`, package 4) and carries its OWN signature in its OWN domain, so that a signature made
// for a policy never verifies as an op and the reverse (T-176). The window (`notBefore`/`notAfter`) is an ADMISSION window: `verifyPolicyOp` never looks at it,
// because a stored op is re-verified at every load, months after its window closed.

export const POLICY_OP_DOMAIN = 'machine/policy-op/v1';
/** Format of the op body: restrictions only (remove an allow entry, add a block). */
export const POLICY_OP_VERSION = 1;
/**
 * Format 2 (MACH-237, convergent-policy-model.md 13): the same body plus ALLOW writes (allow put/remove with limits and input, block, unblock). The builder picks it
 * only when an item widens (lowest-format rule, as `policyBodyVersion`): a restriction-only op stays format 1 and an old build keeps reading it. An old build refuses
 * a format 2 body as an unsupported format (`r.v !== 1`, fail closed). The op LEVEL is not raised: it stays the restriction capability.
 */
export const POLICY_OP_ALLOW_VERSION = 2;
/** The op level this build understands (a target reports it; a higher level is refused `unknown-level`). */
export const POLICY_OP_LEVEL = 1;
export const OP_DEFAULT_WINDOW_SECONDS = 3 * 86_400;
/** The window cap is the one of the convergent fold (the admission rule is shared, never redefined). */
export const OP_MAX_WINDOW_SECONDS = WINDOW_MAX_SECONDS;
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
  /** Format 2, an allow (`put` outside deny) only: the limits of the entry (a newer write replaces them whole). */
  limits?: Limits;
  /** Format 2, an allow only: the payload the command accepts on stdin. */
  input?: InputDeclaration;
}

/** A widening item: an allow (`put` outside deny) or an unblock (`remove` on deny). It needs format 2. */
export const isWideningItem = (item: { list: string; action: string }): boolean => (item.action === 'put' && item.list !== 'deny') || (item.action === 'remove' && item.list === 'deny');

/** An allow or an unblock names the plain command: aliases stay whole policies (decision Q4), so no key can move under a write. */
function widenAliasProblem(item: { text?: unknown; expanded?: unknown }): string | undefined {
  if ((typeof item.text === 'string' && hasAliasMarker(item.text)) || (typeof item.expanded === 'string' && hasAliasMarker(item.expanded))) {
    return 'an allow or an unblock cannot hold an alias (<@name>): aliases stay whole policies, so write the plain command here, or sign a whole policy to change aliases';
  }
  return undefined;
}

export interface PolicyOpBody {
  v: 1 | 2;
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
  let widening = false;
  input.items.forEach((item, i) => {
    if (typeof item !== 'object' || item === null || !isWideningItem(item)) {
      return;
    }
    widening = true;
    const aliasProblem = widenAliasProblem(item);
    if (aliasProblem !== undefined) {
      throw new Error(`policy-op: items[${i}]: ${aliasProblem}`);
    }
  });
  return {
    v: widening ? POLICY_OP_ALLOW_VERSION : POLICY_OP_VERSION,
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
  if (list === 'defaults' || list === 'deny') {
    return undefined;
  }
  if (typeof list === 'string' && list.startsWith('peers.') && UUID_V4.test(list.slice('peers.'.length))) {
    return undefined;
  }
  return `list must be "defaults", "deny" or "peers.<uuid>" (a lowercase version 4 UUID), got ${JSON.stringify(list)}`;
}

function assertItem(raw: unknown, index: number, writes: boolean): asserts raw is OpItem {
  const where = `policy-op: items[${index}]`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${where} must be an object`);
  }
  const item = raw as Record<string, unknown>;
  for (const key of Object.keys(item)) {
    if (!['list', 'shell', 'text', 'action', 'expanded', 'scope', ...(writes ? ['limits', 'input'] : [])].includes(key)) {
      throw new Error(`${where}: unknown field "${key}"`);
    }
  }
  const lp = listProblem(item.list);
  if (lp !== undefined) {
    throw new Error(`${where}: ${lp}`);
  }
  if (!SHELLS.includes(item.shell as Shell)) {
    throw new Error(`${where}: shell must be one of ${SHELLS.join(', ')} (got ${String(item.shell)})`);
  }
  if (item.action !== 'remove' && item.action !== 'put') {
    throw new Error(`${where}: action must be "remove" or "put" (got ${JSON.stringify(item.action)})`);
  }
  if (!writes && item.action === 'put' && item.list !== 'deny') {
    throw new Error(`${where}: an allow is never an op (it widens): "put" is only for the deny list; allow it with a whole policy, signed after a read (machine admin allow <machine> -- <command>)`);
  }
  if (!writes && item.action === 'remove' && item.list === 'deny') {
    throw new Error(`${where}: lifting a block (unblock) is never an op (it widens): sign a whole policy, built on a read of the target (machine admin block <machine> --remove)`);
  }
  for (const key of ['text', 'expanded'] as const) {
    if (typeof item[key] !== 'string') {
      throw new Error(`${where}: ${key} must be a string`);
    }
    const problem = commandTextProblem(item[key] as string);
    if (problem !== undefined) {
      throw new Error(`${where}: ${key}: ${problem}`);
    }
  }
  const { text, expanded } = item as { text: string; expanded: string };
  if (writes && isWideningItem(item as { list: string; action: string })) {
    const aliasProblem = widenAliasProblem(item);
    if (aliasProblem !== undefined) {
      throw new Error(`${where}: ${aliasProblem}`);
    }
  }
  if (hasAliasMarker(expanded)) {
    throw new Error(`${where}: expanded must be a plain line without <@ (it is the expansion of text at signing): expand the alias before signing`);
  }
  if (!hasAliasMarker(text) && text !== expanded) {
    throw new Error(`${where}: text holds no alias, so expanded must equal it (text "${text}", expanded "${expanded}")`);
  }
  if ('scope' in item) {
    if (item.action !== 'remove' || item.list !== 'defaults') {
      throw new Error(`${where}: scope is only for a remove on "defaults" (a peer list is always reached alone, a block has no scope)`);
    }
    if (item.scope !== 'all' && item.scope !== 'list') {
      throw new Error(`${where}: scope must be "all" or "list" (got ${JSON.stringify(item.scope)})`);
    }
  }
  for (const field of ['limits', 'input'] as const) {
    if (!(field in item)) {
      continue;
    }
    if (item.action === 'remove') {
      throw new Error(`${where}: ${field} is not for a remove (a remove names the entry it deletes): leave it out`);
    }
    if (item.list === 'deny') {
      throw new Error(`${where}: ${field} is not for a block (a block has no limits and judges the command text only): leave it out`);
    }
  }
  if (writes && item.action === 'put' && item.list !== 'deny') {
    // The same reader as an entry of a whole policy: one rule set for limits, input and the typed form.
    const entry: Record<string, unknown> = { shell: item.shell, ...(looksLikePlaceholder(text) ? { template: text } : { command: text }) };
    if ('limits' in item) {
      entry.limits = item.limits;
    }
    if ('input' in item) {
      entry.input = item.input;
    }
    try {
      assertEntries([entry], item.list as string, 3, []);
    } catch (e) {
      throw new Error(`${where}: ${(e as Error).message}`);
    }
  }
}

const BODY_KEYS = ['v', 'level', 'id', 'target', 'adminKeyId', 'signer', 'issuedAt', 'notBefore', 'notAfter', 'items'];

export interface PolicyOpReadOptions {
  /** Accept format 2 (allow writes). Default false: every current caller keeps refusing it until the convergent write path is wired (fail closed). */
  allowWrites?: boolean;
}

/** Strict reading of an op body: every field named, nothing unknown, every refusal says which field and what to write. */
export function assertPolicyOpBody(value: unknown, options: PolicyOpReadOptions = {}): asserts value is PolicyOpBody {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('policy-op: the body must be an object');
  }
  const r = value as Record<string, unknown>;
  for (const key of Object.keys(r)) if (!BODY_KEYS.includes(key)) {
    throw new Error(`policy-op: unknown field "${key}"`);
  }
  for (const key of BODY_KEYS) if (!(key in r)) {
    throw new Error(`policy-op: missing field "${key}"`);
  }
  const writes = options.allowWrites === true;
  if (r.v === POLICY_OP_ALLOW_VERSION && !writes) {
    throw new Error(`policy-op: unsupported format 2 (this path reads format ${POLICY_OP_VERSION}; format 2 carries allow and unblock writes, which it does not take): sign the change as a whole policy (machine admin allow), or ${UPDATE_HINT}`);
  }
  if (r.v !== POLICY_OP_VERSION && r.v !== POLICY_OP_ALLOW_VERSION) {
    throw new Error(`policy-op: unsupported format ${String(r.v)} (this build reads ${writes ? 'formats 1 and 2' : `format ${POLICY_OP_VERSION}`}): ${UPDATE_HINT}`);
  }
  if (!posInt(r.level)) {
    throw new Error('policy-op: level must be a positive integer');
  }
  if (r.level > POLICY_OP_LEVEL) {
    throw new Error(`policy-op: op level ${r.level} is above the level ${POLICY_OP_LEVEL} this build understands: ${UPDATE_HINT}`);
  }
  if (typeof r.id !== 'string' || !OP_ID_PATTERN.test(r.id)) {
    throw new Error('policy-op: id must be 22 base64url characters (128 random bits)');
  }
  if (typeof r.target !== 'string' || !UUID_V4.test(r.target)) {
    throw new Error('policy-op: target must be a lowercase version 4 UUID');
  }
  if (typeof r.adminKeyId !== 'string' || !KEY_ID.test(r.adminKeyId)) {
    throw new Error('policy-op: adminKeyId must be 32 lowercase hex characters');
  }
  if (typeof r.signer !== 'string' || !UUID_V4.test(r.signer)) {
    throw new Error('policy-op: signer must be a lowercase version 4 UUID (the signing machine)');
  }
  for (const key of ['issuedAt', 'notBefore', 'notAfter'] as const) if (!posInt(r[key])) {
    throw new Error(`policy-op: ${key} must be epoch seconds`);
  }
  const { notBefore, notAfter } = r as { notBefore: number; notAfter: number };
  if (notAfter <= notBefore) {
    throw new Error('policy-op: notAfter must be after notBefore');
  }
  if (notAfter - notBefore > OP_MAX_WINDOW_SECONDS) {
    throw new Error('policy-op: the window is longer than 30 days (the relay drops a document after 30 days): shorten it');
  }
  if (!Array.isArray(r.items)) {
    throw new Error('policy-op: items must be a list');
  }
  if (r.items.length === 0) {
    throw new Error('policy-op: an op needs at least one item');
  }
  if (r.items.length > OP_MAX_ITEMS) {
    throw new Error(`policy-op: ${r.items.length} items, the limit is ${OP_MAX_ITEMS}: split the batch in several ops`);
  }
  r.items.forEach((item, i) => assertItem(item, i, r.v === POLICY_OP_ALLOW_VERSION));
  if (r.v === POLICY_OP_ALLOW_VERSION && !r.items.some((item) => isWideningItem(item as { list: string; action: string }))) {
    throw new Error('policy-op: format 2 holds at least one allow or unblock (it exists only for them): write the restrictions as format 1');
  }
}

function sizeProblem(signed: { body: unknown; signature: unknown }): string | undefined {
  let bytes: number;
  try {
    bytes = Buffer.byteLength(canonicalize(signed as unknown as Json), 'utf8');
  } catch (e) {
    return `it cannot be canonicalized (${(e as Error).message})`;
  }
  if (bytes > OP_MAX_BYTES) {
    return `the signed op is ${bytes} bytes, the limit is ${OP_MAX_BYTES / 1024} KiB: split the batch in several ops or shorten the texts`;
  }
  return undefined;
}

/** Sign with the admin key. Throws when the body is invalid or the signed op would exceed 16 KiB. */
export function signPolicyOp(body: PolicyOpBody, adminPrivateKeyPkcs8: Uint8Array, options: PolicyOpReadOptions = {}): SignedPolicyOp {
  assertPolicyOpBody(body, options);
  const problem = sizeProblem({ body, signature: SIGNATURE_PLACEHOLDER });
  if (problem !== undefined) {
    throw new Error(`policy-op: ${problem}`);
  }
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
  /** Accept a format 2 op (allow writes). Default false: the restriction store of today refuses it, with the cause. */
  acceptWrites?: boolean;
}

/**
 * Shape, level, mode, pinned key, signature (domain `machine/policy-op/v1`), target. NO window and NO clock: used at admission AND at every load of the store.
 */
export function verifyPolicyOp(signed: unknown, ctx: VerifyPolicyOpContext): PolicyOpResult {
  const malformed = (message: string): PolicyOpResult => ({ ok: false, reason: 'malformed', message });
  if (typeof signed !== 'object' || signed === null || Array.isArray(signed)) {
    return malformed('policy-op: the op must be an object { body, signature }');
  }
  const { body, signature } = signed as { body?: unknown; signature?: unknown };
  if (typeof signature !== 'string' || typeof body !== 'object' || body === null) {
    return malformed('policy-op: the op must hold a body and a signature');
  }
  const size = sizeProblem({ body, signature });
  if (size !== undefined) {
    return malformed(`policy-op: ${size}`);
  }
  const level = (body as { level?: unknown }).level;
  if (typeof level === 'number' && Number.isSafeInteger(level) && level > POLICY_OP_LEVEL) {
    return { ok: false, reason: 'unknown-level', message: `policy-op: op level ${level} is above the level ${POLICY_OP_LEVEL} this build understands: ${UPDATE_HINT}, then send the restriction again` };
  }
  try {
    assertPolicyOpBody(body, { allowWrites: ctx.acceptWrites === true });
  } catch (e) {
    return malformed((e as Error).message);
  }
  if ((ctx.mode ?? 'admin') === 'local') {
    return { ok: false, reason: 'wrong-mode', message: MANAGED_LOCALLY_MESSAGE };
  }
  const pinned = tryKeyId(ctx.adminPublicKey);
  if (pinned === undefined) {
    return { ok: false, reason: 'invalid-admin-key', message: INVALID_ADMIN_KEY_MESSAGE };
  }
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

// --- Format 2 and the convergent fold (convergent-policy-model.md 2 and 13) ---

/** Admission of the op as ONE document of the fold: expired, window above 30 days, a date more than 120 s ahead (refused, never deferred). Reuses `checkAdmission`. */
export function checkPolicyOpAdmission(body: PolicyOpBody, now: number): Refusal | undefined {
  const refusal = checkAdmission({ id: body.id, issuedAt: body.issuedAt, notAfter: body.notAfter, writes: [] }, now);
  if (refusal !== undefined) {
    return refusal;
  }
  if (body.notBefore > now + SKEW_SECONDS) {
    return { reason: 'clock-ahead', cause: `op ${body.id} starts ${body.notBefore - now} s ahead of this machine, the maximum is ${SKEW_SECONDS} s`, fix: 'fix the clock of the signing machine (time sync), then sign again' };
  }
  return undefined;
}

/** The key of an item in the fold: list, shell and the expansion (the signer evaluated it, so the fold needs no alias table). */
export const opItemKey = (item: Pick<OpItem, 'list' | 'shell' | 'expanded'>): string => `${item.list}\u0000${item.shell}\u0000${item.expanded}`;

/**
 * The writes of an op: (at, wid) = (issuedAt, id), so they cost no byte. Payload of an allow: its limits (`expires` = limits.expiresAt) and input. The scope of a
 * restriction (reach of an `all` remove into the other own lists) is NOT carried here: the store task decides it.
 */
export function policyOpWrites(body: PolicyOpBody): FoldWrite[] {
  return body.items.map((item) => {
    const carries = item.action === 'put' && item.list !== 'deny' && (item.limits !== undefined || item.input !== undefined);
    const payload = carries
      ? { ...(item.limits?.expiresAt === undefined ? {} : { expires: item.limits.expiresAt }), ...(item.limits === undefined ? {} : { limits: item.limits }), ...(item.input === undefined ? {} : { input: item.input }) }
      : undefined;
    return { key: opItemKey(item), kind: item.action, at: body.issuedAt, wid: body.id, ...(payload === undefined ? {} : { payload }) };
  });
}
