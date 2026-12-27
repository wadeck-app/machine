import type { OpItem, PolicyOpBody, SignedPolicyOp } from '@wadeck-app/machine-core';
import { encodeBase64url } from './base64url.js';
import { canonicalize, type Json } from './canonical.js';
import { hasAliasMarker } from '@wadeck-app/machine-core/src/commandAlias.js';
import { SHELLS, UPDATE_HINT, assertEntries, commandTextProblem } from './documents.js';
import { hex, sha256 } from './keys.js';
import { looksLikePlaceholder } from '@wadeck-app/machine-core/src/template.js';
import { signBody, type AdminSigner } from './signed.js';

// The signed restriction op of the page (policy-deltas-candidate.md 2.1): ONE signed batch of restrictions (remove an allow entry, add a block) for ONE target, valid in a
// window, with NO base version. Browser copy of machine-core policyOp.ts, message for message (policyOp.test.ts proves the same decisions, digests and signatures).
// The op is NEVER widening: an allow and an unblock are refused here, before anything is signed, so that no page and no agent can use this domain to widen a right.

export const POLICY_OP_DOMAIN = 'machine/policy-op/v1';
export const POLICY_OP_VERSION = 1;
/** Format 2: the same body plus allow writes (machine-core policyOp.ts, MACH-237). The builder picks it only when an item widens; an old build refuses it (fail closed). */
export const POLICY_OP_ALLOW_VERSION = 2;
/** The op level this build understands (a target reports its own; a higher level is refused). */
export const POLICY_OP_LEVEL = 1;
export const OP_DEFAULT_WINDOW_SECONDS = 3 * 86_400;
export const OP_MAX_WINDOW_SECONDS = 30 * 86_400;
export const OP_MAX_ITEMS = 32;
/** The inner signed op (body and signature as canonical JSON), at most this many bytes. */
export const OP_MAX_BYTES = 16 * 1024;

export type { OpItem, PolicyOpBody, SignedPolicyOp };

/** A widening item: an allow (put outside deny) or an unblock (remove on deny). It needs format 2. */
export const isWideningItem = (item: { list: string; action: string }): boolean => (item.action === 'put' && item.list !== 'deny') || (item.action === 'remove' && item.list === 'deny');

/** An allow or an unblock names the plain command: aliases stay whole policies (decision Q4). */
function widenAliasProblem(item: { text?: unknown; expanded?: unknown }): string | undefined {
  if ((typeof item.text === 'string' && hasAliasMarker(item.text)) || (typeof item.expanded === 'string' && hasAliasMarker(item.expanded))) {
    return 'an allow or an unblock cannot hold an alias (<@name>): aliases stay whole policies, so write the plain command here, or sign a whole policy to change aliases';
  }
  return undefined;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEY_ID = /^[0-9a-f]{32}$/;
const OP_ID = /^[A-Za-z0-9_-]{22}$/;
const SIGNATURE_PLACEHOLDER = 'x'.repeat(86);
const posInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;

/** A fresh op id (22 base64url characters, 128 random bits). */
export function newOpId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return encodeBase64url(bytes);
}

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
  if (!(SHELLS as readonly unknown[]).includes(item.shell)) {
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
  if (typeof r.id !== 'string' || !OP_ID.test(r.id)) {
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

/**
 * The signed op (`{ body, signature }` as canonical JSON) is at most 16 KiB. With no signature yet (the body the signer is asked to sign), an 86 character placeholder
 * stands for it, the length of an Ed25519 signature, so the check gives the same answer before and after signing.
 */
export function assertSignedPolicyOpSize(body: unknown, signature: string = SIGNATURE_PLACEHOLDER): void {
  let bytes: number;
  try {
    bytes = new TextEncoder().encode(canonicalize({ body, signature } as unknown as Json)).length;
  } catch (e) {
    throw new Error(`policy-op: it cannot be canonicalized (${(e as Error).message})`);
  }
  if (bytes > OP_MAX_BYTES) {
    throw new Error(`policy-op: the signed op is ${bytes} bytes, the limit is ${OP_MAX_BYTES / 1024} KiB: split the batch in several ops or shorten the texts`);
  }
}

/** Sign with the admin key (or the signer extension). Throws when the body is invalid or the signed op would exceed 16 KiB. */
export async function signPolicyOp(body: PolicyOpBody, adminSigner: AdminSigner, options: PolicyOpReadOptions = {}): Promise<SignedPolicyOp> {
  assertPolicyOpBody(body, options);
  assertSignedPolicyOpSize(body);
  return signBody(POLICY_OP_DOMAIN, body as unknown as Json, adminSigner) as unknown as Promise<SignedPolicyOp>;
}

/** sha256 (hex) of the canonical serialization of the whole signed object `{body, signature}` (machine-core policyOpDigest). */
export async function policyOpDigest(signed: SignedPolicyOp): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalize({ body: signed.body, signature: signed.signature } as unknown as Json));
  return hex(await sha256(bytes));
}
