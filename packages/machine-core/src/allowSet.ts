import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { canonicalize, signingInput, type Json } from './canonical.js';
import { decodeBase64urlStrict, verifyBytes } from './keys.js';
import { MANIFEST_MAX_ENTRIES, MANIFEST_MAX_NAME, formatManifestError, parseManifest, type Manifest } from './manifest.js';
import { checkDenyReason } from './hold.js';
import { describeInput, inputEqual, type InputDeclaration } from './inputDeclaration.js';
import { ALIAS_LINE_MAX, ALIAS_MAX_USES, aliasNameProblem, expandAliases, type CommandAlias } from './commandAlias.js';
import { effectiveTable, newProposals, proposalConflictMessage, proposalConflicts, type ProposalConflict } from './aliasProposal.js';
import { authorize, effectiveList, entryExpansion, entryKey, entryText, isTyped, type PolicyBody, type PolicyEntry } from './policy.js';
import { unallowableCommand } from './policyEdit.js';
import { isUuid } from './reference.js';
import { signDocument } from './signed.js';
import { hasAngleBracket } from './template.js';
import type { Platform } from './typedParams.js';

// The allow set (allow-set-request.md, slice 1: caller to target): the digest of a manifest, the frames `allow-set-request`, `allow-set-ack`,
// `allow-set-withdraw`, the summary notice, the store logic and the pure decision the daemon calls. No I/O.
//
// A set grants NOTHING and runs nothing: the policy is only READ here, to tell the caller which entries are already allowed (hard rules 3 and 4 are
// untouched: only an admin-signed policy adds an entry). Everything that arrives from a peer is untrusted: strict fields, bounded, printable ASCII.
// The three frames are signed by the CALLER key under their own domains (a signature made for one frame is not valid for another, nor for a `run`).

export const ALLOW_SET_DOMAIN = 'machine/allow-set/v1';
export const ALLOW_SET_WITHDRAW_DOMAIN = 'machine/allow-set-withdraw/v1';
const DIGEST_DOMAIN = 'machine/allow-set-digest/v1';

export const ALLOW_SET_TTL = { defaultSeconds: 86_400, minSeconds: 600, maxSeconds: 7 * 86_400 } as const;
export const ALLOW_SET_LIFETIME_SECONDS = 30;
export const MAX_ALLOW_SET_LIFETIME_SECONDS = 60;
export const ALLOW_SET_SKEW_SECONDS = 30;
/** Per peer and per minute, counted before any signature check (like the request notices). */
export const MAX_ALLOW_SET_FRAMES_PER_MINUTE = 30;
/** Sets kept in `allow-sets.json`, open and closed; closed ones make room first. */
export const MAX_STORED_SETS = 50;
export const MAX_PENDING_SETS_PER_PEER = 3;
export const MAX_PENDING_SETS = 10;
/** A closed set (withdrawn, expired) stays this long, so that `--status` can still say how it ended. */
export const CLOSED_SET_KEEP_SECONDS = 7 * 86_400;
export const MAX_SET_WHY = 200;
export const MAX_ENTRY_NOTE = 300;
export const MAX_ALLOW_SET_NOTICE_BYTES = 4096;
/** The manifest (64 KiB) plus the signed envelope: well under the 1 MiB frame of the channel. */
export const MAX_ALLOW_SET_FRAME_BYTES = 160 * 1024;

export const ENTRY_STATES = ['waiting', 'allowed', 'already-allowed', 'renew-needed', 'different', 'declined', 'refused', 'withdrawn', 'expired'] as const;
export type EntryState = (typeof ENTRY_STATES)[number];

/** An entry of the policy in force covers it: `allowed` (signed after the set was stored) or `already-allowed` (in force when the set was sent). */
export const isInForce = (state: string): boolean => state === 'allowed' || state === 'already-allowed';
export const SET_STATES = ['open', 'granted', 'partial', 'denied', 'withdrawn', 'expired'] as const;
export type SetState = (typeof SET_STATES)[number];

const PRINTABLE = /^[\x20-\x7e]+$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEpoch = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const ascii = (text: string, max: number): string => text.replace(/[^\x20-\x7e]/g, '?').slice(0, max);

/** The 12 hex characters shown to people. */
export const shortDigest = (digest: string): string => digest.slice(0, 12);

// ---------------------------------------------------------------------------------------------------------------------
// Wire form and digest of a manifest

/** The manifest as it travels: every shell explicit (the target never applies a default of its own), display data included, plain JSON. */
export function manifestToWire(manifest: Manifest): Json {
  return {
    v: 1,
    name: manifest.name,
    ...(manifest.tool === undefined ? {} : { tool: manifest.tool }),
    ...(manifest.aliases === undefined ? {} : { aliases: manifest.aliases.map((a) => ({ name: a.name, text: a.text })) }),
    entries: manifest.entries.map((e) => ({
      id: e.id,
      shell: e.shell,
      text: e.text,
      ...(e.why === undefined ? {} : { why: e.why }),
      ...(e.times === undefined ? {} : { times: e.times }),
      ...(e.for === undefined ? {} : { for: e.for }),
      ...(e.stdin === undefined ? {} : { stdin: { format: e.stdin.format, chars: [...e.stdin.chars], max: String(e.stdin.maxBytes), ...(e.stdin.fields === undefined ? {} : { fields: e.stdin.fields as unknown as Json }) } }),
      ...(e.actor === undefined ? {} : { actor: e.actor }),
    })),
  };
}

/**
 * SHA-256 (hex) of the canonical manifest AFTER shell resolution: what would be signed (shell, text) and the hints the owner sees (lifetime, stdin), in a
 * fixed order. The display data (name, tool, ids, why) is not part of it: two callers that ask for the same set have the same digest.
 */
export function allowSetDigest(manifest: Manifest): string {
  const entries = manifest.entries
    .map((e) => ({
      shell: e.shell,
      text: e.text,
      ...(e.times === undefined ? {} : { times: e.times }),
      ...(e.for === undefined ? {} : { for: e.for }),
      // Fields are part of what is asked; a declaration without them keeps its digest of before.
      ...(e.stdin === undefined ? {} : { stdin: { format: e.stdin.format, maxBytes: e.stdin.maxBytes, chars: [...e.stdin.chars], ...(e.stdin.fields === undefined ? {} : { fields: e.stdin.fields as unknown as Json }) } }),
      ...(e.actor === undefined ? {} : { actor: e.actor }),
    }))
    .sort((a, b) => (`${a.shell}\u0000${a.text}` < `${b.shell}\u0000${b.text}` ? -1 : 1));
  // The definitions a manifest proposes are part of what is asked (another text is another set); a manifest without any keeps its digest of before.
  const aliases: Record<string, Json> = manifest.aliases === undefined ? {} : { aliases: [...manifest.aliases].sort((a, b) => (a.name < b.name ? -1 : 1)).map((a) => ({ name: a.name, text: a.text })) };
  return createHash('sha256').update(`${DIGEST_DOMAIN}\u0000${canonicalize({ v: 1, ...aliases, entries })}`).digest('hex');
}

// ---------------------------------------------------------------------------------------------------------------------
// Flags

const TTL_RANGE = '10m to 7d';

/** `--ttl`: how long the target keeps the set pending. A whole number and a unit (m, h, d), 10 minutes to 7 days. */
export function parseTtl(text: string): { ok: true; seconds: number } | { ok: false; message: string } {
  const match = /^(\d{1,6})([mhd])$/.exec(text.trim());
  if (match === null) {
    return { ok: false, message: `--ttl ${JSON.stringify(ascii(text, 40))} is not a duration: use a whole number and a unit m, h or d, for example 30m, 12h or 2d (${TTL_RANGE}; default 24h)` };
  }
  const seconds = Number(match[1]) * { m: 60, h: 3600, d: 86_400 }[match[2] as 'm' | 'h' | 'd'];
  if (seconds < ALLOW_SET_TTL.minSeconds || seconds > ALLOW_SET_TTL.maxSeconds) {
    return { ok: false, message: `--ttl ${text} is outside ${TTL_RANGE}: the owner needs time to read the set, and a longer stay keeps a slot of the target (3 sets per machine) taken` };
  }
  return { ok: true, seconds };
}

/** `--why`: the caller's words for the owner, printable ASCII, 1 to 200 characters. */
export function parseSetWhy(text: string): { ok: true; why: string } | { ok: false; message: string } {
  if (text.length === 0 || text.length > MAX_SET_WHY || !PRINTABLE.test(text)) {
    return { ok: false, message: `--why must be 1 to ${MAX_SET_WHY} printable ASCII characters (no accents, no control characters): shorten or simplify it` };
  }
  return { ok: true, why: text };
}

// ---------------------------------------------------------------------------------------------------------------------
// Signed frames

type Mode = 'submit' | 'status';

export interface AllowSetRequestBody {
  v: 1;
  id: string;
  nonce: string;
  source: string;
  target: string;
  /** `submit` stores the set; `status` answers from the store and never creates one. */
  mode: Mode;
  /** Seconds the target keeps the set pending. */
  ttl: number;
  /** The manifest in wire form (manifestToWire). */
  manifest: Json;
  /** Display data: the caller's words for the owner. */
  why?: string;
  issuedAt: number;
  expiresAt: number;
}

export interface SignedAllowSetRequest {
  body: AllowSetRequestBody;
  signature: string;
}

export function newAllowSetRequest(input: { source: string; target: string; mode: Mode; ttl: number; manifest: Manifest; why?: string; now: number; lifetimeSeconds?: number; /** The id of the request, chosen by the caller when it must be kept before the frame is sent (MACH-250). */ id?: string }): AllowSetRequestBody {
  return {
    v: 1,
    id: input.id ?? randomUUID(),
    nonce: randomBytes(16).toString('base64url'),
    source: input.source,
    target: input.target,
    mode: input.mode,
    ttl: input.ttl,
    manifest: manifestToWire(input.manifest),
    ...(input.why === undefined ? {} : { why: input.why }),
    issuedAt: input.now,
    expiresAt: input.now + (input.lifetimeSeconds ?? ALLOW_SET_LIFETIME_SECONDS),
  };
}

export function signAllowSetRequest(body: AllowSetRequestBody, privateKeyPkcs8: Uint8Array): SignedAllowSetRequest {
  return { body, signature: signDocument(ALLOW_SET_DOMAIN, body as unknown as Json, privateKeyPkcs8) };
}

export interface AllowSetWithdrawBody {
  v: 1;
  id: string;
  nonce: string;
  source: string;
  target: string;
  /** The set to withdraw: its id, or the first 8 or more characters of it. */
  setId: string;
  issuedAt: number;
  expiresAt: number;
}

export interface SignedAllowSetWithdraw {
  body: AllowSetWithdrawBody;
  signature: string;
}

export function newAllowSetWithdraw(input: { source: string; target: string; setId: string; now: number; lifetimeSeconds?: number }): AllowSetWithdrawBody {
  return {
    v: 1,
    id: randomUUID(),
    nonce: randomBytes(16).toString('base64url'),
    source: input.source,
    target: input.target,
    setId: input.setId,
    issuedAt: input.now,
    expiresAt: input.now + (input.lifetimeSeconds ?? ALLOW_SET_LIFETIME_SECONDS),
  };
}

export function signAllowSetWithdraw(body: AllowSetWithdrawBody, privateKeyPkcs8: Uint8Array): SignedAllowSetWithdraw {
  return { body, signature: signDocument(ALLOW_SET_WITHDRAW_DOMAIN, body as unknown as Json, privateKeyPkcs8) };
}

export type AllowSetFailure = 'malformed' | 'bad-signature' | 'wrong-target' | 'lifetime-too-long' | 'not-yet-valid' | 'expired' | 'bad-ttl' | 'bad-why' | 'bad-manifest';
export interface VerifyAllowSetContext {
  /** Identity key of the registered source machine. */
  sourcePublicKey: string;
  selfUuid: string;
  now: number;
  skewSeconds?: number;
}
type Fail = { ok: false; reason: AllowSetFailure; message: string };
const fail = (reason: AllowSetFailure, message: string): Fail => ({ ok: false, reason, message });
const malformed = (what: string): Fail => fail('malformed', `${what}: the peer runs another version of machine (run \`machine cli update\` on both machines)`);

function envelope(signed: unknown, bodyKeys: string[], optional: string[], what: string): { body: Record<string, unknown>; signature: string } | Fail {
  if (!isObject(signed) || !isObject(signed.body) || typeof signed.signature !== 'string' || Object.keys(signed).length !== 2) {
    return malformed(`the ${what} is not a well-formed signed request`);
  }
  const body = signed.body;
  for (const key of Object.keys(body)) {
    if (!bodyKeys.includes(key) && !optional.includes(key)) {
      return malformed(`the ${what} has an unknown key "${ascii(key, 40)}"`);
    }
  }
  for (const key of bodyKeys) {
    if (!(key in body)) {
      return malformed(`the ${what} lacks the key "${key}"`);
    }
  }
  if (body.v !== 1) {
    return malformed(`the ${what} is version ${ascii(String(body.v), 10)}, this build reads version 1`);
  }
  for (const key of ['id', 'source', 'target']) {
    if (typeof body[key] !== 'string' || !isUuid(body[key] as string)) {
      return malformed(`the ${what} has a ${key} that is not a UUID`);
    }
  }
  try {
    decodeBase64urlStrict(body.nonce, 16, 'nonce');
  } catch {
    return malformed(`the ${what} has a bad nonce`);
  }
  if (!isEpoch(body.issuedAt) || !isEpoch(body.expiresAt) || body.expiresAt <= body.issuedAt) {
    return malformed(`the ${what} has bad dates`);
  }
  return { body, signature: signed.signature };
}

function checkSignatureAndTime(body: Record<string, unknown>, signature: string, domain: string, ctx: VerifyAllowSetContext): Fail | undefined {
  let input: Uint8Array;
  try {
    input = signingInput(domain, body as Json);
  } catch {
    return malformed('the request cannot be canonicalized');
  }
  if (!verifyBytes(ctx.sourcePublicKey, input, signature)) {
    return fail('bad-signature', 'refused: the signature does not match the registered key of the source machine');
  }
  return undefined;
}

function checkTarget(body: Record<string, unknown>, ctx: VerifyAllowSetContext): Fail | undefined {
  if (body.target !== ctx.selfUuid) {
    return fail('wrong-target', 'refused: it is addressed to another machine');
  }
  if ((body.expiresAt as number) - (body.issuedAt as number) > MAX_ALLOW_SET_LIFETIME_SECONDS) {
    return fail('lifetime-too-long', `refused: it is valid for longer than ${MAX_ALLOW_SET_LIFETIME_SECONDS} seconds`);
  }
  const skew = ctx.skewSeconds ?? ALLOW_SET_SKEW_SECONDS;
  if (ctx.now < (body.issuedAt as number) - skew) {
    return fail('not-yet-valid', 'refused: it is dated in the future; check that the clocks of both machines are correct');
  }
  if (ctx.now > (body.expiresAt as number) + skew) {
    return fail('expired', 'refused: it has expired; check that the clocks of both machines are correct');
  }
  return undefined;
}

export type VerifyAllowSetResult = { ok: true; body: AllowSetRequestBody; manifest: Manifest; digest: string } | Fail;

/**
 * The target side of `allow-set-request`: strict shape, the signature of the source, then the content (ttl, why, the manifest re-validated by the SAME strict
 * parser as the caller CLI and the admin), then target and dates. Nothing the caller computed is trusted: the digest is computed here.
 */
export function verifyAllowSetRequest(signed: unknown, ctx: VerifyAllowSetContext): VerifyAllowSetResult {
  const env = envelope(signed, ['v', 'id', 'nonce', 'source', 'target', 'mode', 'ttl', 'manifest', 'issuedAt', 'expiresAt'], ['why'], 'allow-set request');
  if ('ok' in env) {
    return env;
  }
  const { body, signature } = env;
  if (body.mode !== 'submit' && body.mode !== 'status') {
    return malformed('the allow-set request has an unknown mode');
  }
  if (!isObject(body.manifest)) {
    return malformed('the allow-set request has a manifest that is not an object');
  }
  if (typeof body.ttl !== 'number' || !Number.isSafeInteger(body.ttl)) {
    return malformed('the allow-set request has a ttl that is not a whole number');
  }
  if ('why' in body && typeof body.why !== 'string') {
    return malformed('the allow-set request has a why that is not a text');
  }
  const bad = checkSignatureAndTime(body, signature, ALLOW_SET_DOMAIN, ctx);
  if (bad !== undefined) {
    return bad;
  }
  if (body.ttl < ALLOW_SET_TTL.minSeconds || body.ttl > ALLOW_SET_TTL.maxSeconds) {
    return fail('bad-ttl', `refused: the ttl is ${body.ttl} seconds, this machine keeps a set from ${ALLOW_SET_TTL.minSeconds / 60} minutes to ${ALLOW_SET_TTL.maxSeconds / 86_400} days: use --ttl ${TTL_RANGE}`);
  }
  if (typeof body.why === 'string' && !parseSetWhy(body.why).ok) {
    return fail('bad-why', `refused: the why must be 1 to ${MAX_SET_WHY} printable ASCII characters: shorten or simplify --why`);
  }
  const late = checkTarget(body, ctx);
  if (late !== undefined) {
    return late;
  }
  const parsed = manifestOfWire(body.manifest);
  if (!parsed.ok) {
    return fail('bad-manifest', parsed.message);
  }
  return { ok: true, body: body as unknown as AllowSetRequestBody, manifest: parsed.manifest, digest: allowSetDigest(parsed.manifest) };
}

/** The strict parser of the manifest, and the rule that a manifest on the wire names the shell of EVERY entry. */
export function manifestOfWire(wire: unknown): { ok: true; manifest: Manifest } | { ok: false; message: string } {
  let text: string;
  try {
    text = JSON.stringify(wire);
  } catch {
    return { ok: false, message: 'refused: the manifest cannot be read' };
  }
  const parsed = parseManifest(text, 'sh');
  if (!parsed.ok) {
    const shown = parsed.errors.slice(0, 3).map((e) => formatManifestError(e));
    return { ok: false, message: `refused: the manifest is not valid (${parsed.errors.length} ${parsed.errors.length === 1 ? 'problem' : 'problems'}): ${shown.join(' | ')}${parsed.errors.length > 3 ? ' | ...' : ''}; the caller runs another version of machine, or sent a manifest that \`machine batch-allow --check\` refuses` };
  }
  const without = parsed.manifest.entries.find((e) => e.shellFrom !== 'entry');
  if (without !== undefined) {
    return { ok: false, message: `refused: entry "${without.id}" (#${without.index}) names no shell: a manifest on the wire names the shell of every entry (this machine never guesses one); the caller runs another version of machine` };
  }
  return { ok: true, manifest: parsed.manifest };
}

export type VerifyAllowSetWithdrawResult = { ok: true; body: AllowSetWithdrawBody } | Fail;

export function verifyAllowSetWithdraw(signed: unknown, ctx: VerifyAllowSetContext): VerifyAllowSetWithdrawResult {
  const env = envelope(signed, ['v', 'id', 'nonce', 'source', 'target', 'setId', 'issuedAt', 'expiresAt'], [], 'allow-set withdraw');
  if ('ok' in env) {
    return env;
  }
  const { body, signature } = env;
  if (typeof body.setId !== 'string' || !/^[0-9a-f][0-9a-f-]{7,35}$/.test(body.setId)) {
    return malformed('the allow-set withdraw names a set that is not an id (8 to 36 characters of 0-9, a-f and -)');
  }
  const bad = checkSignatureAndTime(body, signature, ALLOW_SET_WITHDRAW_DOMAIN, ctx);
  if (bad !== undefined) {
    return bad;
  }
  const late = checkTarget(body, ctx);
  if (late !== undefined) {
    return late;
  }
  return { ok: true, body: body as unknown as AllowSetWithdrawBody };
}

// ---------------------------------------------------------------------------------------------------------------------
// The answer and the notice

export interface AllowSetEntryResult {
  /** 1-based position in the manifest of the request. */
  index: number;
  state: EntryState;
  note?: string;
  /** Only for an entry that names a command alias the target defines: the FULL line the alias stands for, from the signed table of the target (#377; printable ASCII, at most ALIAS_LINE_MAX). Display data, never stored, never signed. */
  expanded?: string;
  /** The names of the aliases the entry uses that the manifest only PROPOSES (the target does not define them yet): `expanded` was read with the current table plus these definitions (#388). Display data. */
  proposed?: string[];
}

export interface AllowSetAck {
  type: 'allow-set-ack';
  /** The id of the request this answers. */
  id: string;
  digest: string;
  /** Absent when no set is stored (every entry was already allowed). */
  setId?: string;
  state: SetState;
  /** True only for the request that stored the set. */
  created: boolean;
  expiresAt?: number;
  /** Display data. */
  name: string;
  /** The words of the owner when the set was denied (printable ASCII, bounded). */
  reason?: string;
  entries: AllowSetEntryResult[];
}

export function buildAllowSetAck(input: Omit<AllowSetAck, 'type'>): AllowSetAck {
  return {
    type: 'allow-set-ack',
    id: input.id,
    digest: input.digest,
    ...(input.setId === undefined ? {} : { setId: input.setId }),
    state: input.state,
    created: input.created,
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
    name: input.name,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    entries: input.entries.map((e) => ({ index: e.index, state: e.state, ...(e.note === undefined ? {} : { note: e.note }), ...(e.expanded === undefined ? {} : { expanded: e.expanded }), ...(e.proposed === undefined ? {} : { proposed: [...e.proposed] }) })),
  };
}

const ACK_KEYS = ['type', 'id', 'digest', 'state', 'created', 'name', 'entries'];
const ACK_OPTIONAL = ['setId', 'expiresAt', 'reason'];

function keysProblem(o: Record<string, unknown>, required: string[], optional: string[], what: string): string | undefined {
  for (const key of Object.keys(o)) {
    if (!required.includes(key) && !optional.includes(key)) {
      return `${what}: unknown field "${ascii(key, 40)}"`;
    }
  }
  for (const key of required) {
    if (!(key in o)) {
      return `${what}: missing field "${key}"`;
    }
  }
  return undefined;
}

/** What the caller reads from the target: untrusted, strict, printable. A refusal here means the target runs an incompatible version. */
export function parseAllowSetAck(message: unknown): { ok: true; ack: AllowSetAck } | { ok: false; message: string } {
  const no = (m: string): { ok: false; message: string } => ({ ok: false, message: m });
  if (!isObject(message)) {
    return no('allow-set-ack: the frame must be an object');
  }
  const problem = keysProblem(message, ACK_KEYS, ACK_OPTIONAL, 'allow-set-ack');
  if (problem !== undefined) {
    return no(problem);
  }
  if (message.type !== 'allow-set-ack') {
    return no('allow-set-ack: type must be "allow-set-ack"');
  }
  if (typeof message.id !== 'string' || !isUuid(message.id)) {
    return no('allow-set-ack: id must be a UUID');
  }
  if (typeof message.digest !== 'string' || !HEX64.test(message.digest)) {
    return no('allow-set-ack: digest must be 64 hex characters');
  }
  if ('setId' in message && (typeof message.setId !== 'string' || !isUuid(message.setId))) {
    return no('allow-set-ack: setId must be a UUID');
  }
  if (typeof message.state !== 'string' || !(SET_STATES as readonly string[]).includes(message.state)) {
    return no(`allow-set-ack: state must be one of ${SET_STATES.join(', ')}`);
  }
  if (typeof message.created !== 'boolean') {
    return no('allow-set-ack: created must be true or false');
  }
  if ('expiresAt' in message && !isEpoch(message.expiresAt)) {
    return no('allow-set-ack: expiresAt must be epoch seconds');
  }
  if (typeof message.name !== 'string' || message.name.length === 0 || message.name.length > MANIFEST_MAX_NAME || !PRINTABLE.test(message.name)) {
    return no(`allow-set-ack: name must be 1 to ${MANIFEST_MAX_NAME} printable ASCII characters`);
  }
  if ('reason' in message) {
    const checked = typeof message.reason === 'string' ? checkDenyReason(message.reason) : undefined;
    if (checked === undefined || !checked.ok || checked.reason === undefined) {
      return no('allow-set-ack: reason must be printable ASCII text of at most the length of a Deny reason');
    }
  }
  const entries = message.entries;
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MANIFEST_MAX_ENTRIES) {
    return no(`allow-set-ack: entries must hold 1 to ${MANIFEST_MAX_ENTRIES} items`);
  }
  for (const item of entries as unknown[]) {
    if (!isObject(item)) {
      return no('allow-set-ack: an entry must be an object');
    }
    const p = keysProblem(item, ['index', 'state'], ['note', 'expanded', 'proposed'], 'allow-set-ack entry');
    if (p !== undefined) {
      return no(p);
    }
    if (!Number.isSafeInteger(item.index) || (item.index as number) < 1 || (item.index as number) > MANIFEST_MAX_ENTRIES) {
      return no('allow-set-ack: an entry index is out of range');
    }
    if (typeof item.state !== 'string' || !(ENTRY_STATES as readonly string[]).includes(item.state)) {
      return no(`allow-set-ack: an entry state must be one of ${ENTRY_STATES.join(', ')}`);
    }
    if ('expanded' in item && (typeof item.expanded !== 'string' || item.expanded.length === 0 || item.expanded.length > ALIAS_LINE_MAX || !PRINTABLE.test(item.expanded))) {
      return no(`allow-set-ack: an entry expansion must be printable ASCII of 1 to ${ALIAS_LINE_MAX} characters`);
    }
    if ('proposed' in item) {
      const names = item.proposed;
      if (!Array.isArray(names) || names.length < 1 || names.length > ALIAS_MAX_USES || names.some((n) => typeof n !== 'string' || aliasNameProblem(n) !== undefined)) {
        return no(`allow-set-ack: an entry proposed must be a list of 1 to ${ALIAS_MAX_USES} alias names`);
      }
    }
    if ('note' in item && (typeof item.note !== 'string' || item.note.length > MAX_ENTRY_NOTE || (item.note.length > 0 && !PRINTABLE.test(item.note)))) {
      return no(`allow-set-ack: an entry note must be printable ASCII of at most ${MAX_ENTRY_NOTE} characters`);
    }
  }
  return { ok: true, ack: message as unknown as AllowSetAck };
}

/** The summary the target tells its notice recipients, ONCE per new set: no entry, no text (the content stays behind the admin-signed read). */
export interface AllowSetNotice {
  type: 'allow-set-notice';
  /** The set id. */
  id: string;
  digest: string;
  name: string;
  count: number;
  peer: string;
  peerName: string;
  /** Epoch seconds when the set expires. */
  deadline: number;
  ts: number;
}

export function buildAllowSetNotice(input: { id: string; digest: string; name: string; count: number; peer: string; peerName: string; deadline: number; now: number }): AllowSetNotice {
  return { type: 'allow-set-notice', id: input.id, digest: input.digest, name: input.name, count: input.count, peer: input.peer, peerName: input.peerName, deadline: input.deadline, ts: input.now };
}

export function parseAllowSetNotice(message: unknown): { ok: true; notice: AllowSetNotice } | { ok: false; message: string } {
  const no = (m: string): { ok: false; message: string } => ({ ok: false, message: m });
  if (!isObject(message)) {
    return no('allow-set-notice: the frame must be an object');
  }
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(message));
  } catch {
    return no('allow-set-notice: the frame cannot be serialized');
  }
  if (size > MAX_ALLOW_SET_NOTICE_BYTES) {
    return no(`allow-set-notice: ${size} bytes, the limit is ${MAX_ALLOW_SET_NOTICE_BYTES}`);
  }
  const problem = keysProblem(message, ['type', 'id', 'digest', 'name', 'count', 'peer', 'peerName', 'deadline', 'ts'], [], 'allow-set-notice');
  if (problem !== undefined) {
    return no(problem);
  }
  if (message.type !== 'allow-set-notice') {
    return no('allow-set-notice: type must be "allow-set-notice"');
  }
  if (typeof message.id !== 'string' || !isUuid(message.id)) {
    return no('allow-set-notice: id must be a UUID');
  }
  if (typeof message.peer !== 'string' || !isUuid(message.peer)) {
    return no('allow-set-notice: peer must be a UUID');
  }
  if (typeof message.digest !== 'string' || !HEX64.test(message.digest)) {
    return no('allow-set-notice: digest must be 64 hex characters');
  }
  if (typeof message.name !== 'string' || message.name.length === 0 || message.name.length > MANIFEST_MAX_NAME || !PRINTABLE.test(message.name)) {
    return no(`allow-set-notice: name must be 1 to ${MANIFEST_MAX_NAME} printable ASCII characters`);
  }
  if (typeof message.peerName !== 'string' || !NAME.test(message.peerName)) {
    return no('allow-set-notice: peerName must be a machine name');
  }
  if (!Number.isSafeInteger(message.count) || (message.count as number) < 1 || (message.count as number) > MANIFEST_MAX_ENTRIES) {
    return no(`allow-set-notice: count must be 1 to ${MANIFEST_MAX_ENTRIES}`);
  }
  if (!isEpoch(message.deadline) || !isEpoch(message.ts)) {
    return no('allow-set-notice: deadline and ts must be epoch seconds');
  }
  return { ok: true, notice: message as unknown as AllowSetNotice };
}

// ---------------------------------------------------------------------------------------------------------------------
// The store

export interface StoredAllowSet {
  id: string;
  /** The caller, as the target authenticated it. */
  peer: string;
  peerName: string;
  digest: string;
  /** Display data. */
  name: string;
  /** Display data: the caller's `--why`. */
  why?: string;
  createdAt: number;
  expiresAt: number;
  /** The manifest in wire form, validated when stored and again when the file is read. */
  manifest: Json;
  /** 1-based entries the owner declined (allow-set-resolve), sorted, no duplicate. A restriction only: the policy decides what is allowed. */
  declined?: number[];
  /** 1-based entries of the manifest that were already in force when the set was stored (sorted, no duplicate): they read `already-allowed`, not `allowed`. Display only: the policy decides. */
  already?: number[];
  closed?: { state: 'withdrawn' | 'expired' | 'denied'; at: number; /** The owner's words of a Deny. */ reason?: string };
}

export interface AllowSetsData {
  v: 1;
  sets: StoredAllowSet[];
}

const SET_KEYS = ['id', 'peer', 'peerName', 'digest', 'name', 'createdAt', 'expiresAt', 'manifest'];
const SET_OPTIONAL = ['why', 'closed', 'declined', 'already'];

const unusable = (why: string): Error =>
  new Error(`allow-sets.json cannot be used (${why}): it holds the sets of commands other machines asked for, nothing secret and nothing that grants a right. Delete <configDir>/allow-sets.json: the callers send their manifest again (\`machine batch-allow <machine> --manifest <file|->\`)`);

/** The error of a file that cannot be used (the store reports an unreadable JSON with it). */
export const unusableAllowSets = unusable;

/** The content of `allow-sets.json`, checked as strictly as a frame (the file is the only thing that survives a restart). Throws with the fix. */
export function parseAllowSetsData(raw: unknown): AllowSetsData {
  if (!isObject(raw) || raw.v !== 1 || !Array.isArray(raw.sets)) {
    throw unusable('unexpected content');
  }
  if (Object.keys(raw).length !== 2) {
    throw unusable('unknown field next to v and sets');
  }
  if (raw.sets.length > MAX_STORED_SETS) {
    throw unusable(`${raw.sets.length} sets, at most ${MAX_STORED_SETS}`);
  }
  const sets = (raw.sets as unknown[]).map((item, i): StoredAllowSet => {
    const at = `set ${i + 1}`;
    if (!isObject(item)) {
      throw unusable(`${at} is not an object`);
    }
    const problem = keysProblem(item, SET_KEYS, SET_OPTIONAL, at);
    if (problem !== undefined) {
      throw unusable(problem.replace('unknown field', 'unknown field'));
    }
    if (typeof item.id !== 'string' || !isUuid(item.id) || typeof item.peer !== 'string' || !isUuid(item.peer)) {
      throw unusable(`${at} has an id or a peer that is not a UUID`);
    }
    if (typeof item.peerName !== 'string' || !NAME.test(item.peerName)) {
      throw unusable(`${at} has a bad peerName`);
    }
    if (typeof item.digest !== 'string' || !HEX64.test(item.digest)) {
      throw unusable(`${at} has a bad digest`);
    }
    if (!isEpoch(item.createdAt) || !isEpoch(item.expiresAt)) {
      throw unusable(`${at} has bad dates`);
    }
    if ('why' in item && (typeof item.why !== 'string' || !parseSetWhy(item.why).ok)) {
      throw unusable(`${at} has a bad why`);
    }
    const closed = item.closed;
    if (closed !== undefined) {
      const closedKeys = isObject(closed) ? keysProblem(closed, ['state', 'at'], ['reason'], 'closed') : 'closed is not an object';
      const state = isObject(closed) ? closed.state : undefined;
      const reasonOk = !isObject(closed) || !('reason' in closed) || (state === 'denied' && typeof closed.reason === 'string' && closed.reason.length > 0 && checkDenyReason(closed.reason).ok);
      if (closedKeys !== undefined || (state !== 'withdrawn' && state !== 'expired' && state !== 'denied') || !isEpoch((closed as { at?: unknown }).at) || !reasonOk) {
        throw unusable(`${at} has a bad closed mark`);
      }
    }
    const parsed = manifestOfWire(item.manifest);
    if (!parsed.ok) {
      throw unusable(`${at}: ${parsed.message}`);
    }
    if ('declined' in item) {
      const list = item.declined;
      const sorted = Array.isArray(list) && list.every((n, k) => Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= parsed.manifest.entries.length && (k === 0 || (n as number) > (list[k - 1] as number)));
      if (!sorted) {
        throw unusable(`${at} has a bad declined list (1-based entry numbers of its manifest, ascending, no duplicate)`);
      }
    }
    if ('already' in item) {
      const list = item.already;
      const sorted = Array.isArray(list) && list.every((n, k) => Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= parsed.manifest.entries.length && (k === 0 || (n as number) > (list[k - 1] as number)));
      if (!sorted) {
        throw unusable(`${at} has a bad already list (1-based entry numbers of its manifest, ascending, no duplicate)`);
      }
    }
    if (allowSetDigest(parsed.manifest) !== item.digest) {
      throw unusable(`${at}: its digest does not match its manifest`);
    }
    if (item.name !== parsed.manifest.name) {
      throw unusable(`${at}: its name does not match its manifest`);
    }
    return {
      id: item.id,
      peer: item.peer,
      peerName: item.peerName,
      digest: item.digest,
      name: item.name,
      ...(item.why === undefined ? {} : { why: item.why as string }),
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
      manifest: manifestToWire(parsed.manifest),
      ...(item.declined === undefined || (item.declined as number[]).length === 0 ? {} : { declined: [...(item.declined as number[])] }),
      ...(item.already === undefined || (item.already as number[]).length === 0 ? {} : { already: [...(item.already as number[])] }),
      ...(closed === undefined ? {} : { closed: { state: (closed as { state: 'withdrawn' | 'expired' | 'denied' }).state, at: (closed as { at: number }).at, ...((closed as { reason?: string }).reason === undefined ? {} : { reason: (closed as { reason: string }).reason }) } }),
    };
  });
  return { v: 1, sets };
}

// ---------------------------------------------------------------------------------------------------------------------
// The decision

export interface EntryContext {
  /** The policy in force on the target, if any. Only READ. */
  policy: PolicyBody | undefined;
  /** The caller: whose list applies. */
  peer: string;
  now: number;
  usage: (key: string) => number;
  /** The platform of the target (reserved names of a `name` value); absent: the strict answer. */
  platform?: Platform;
}

interface Item {
  index: number;
  shell: Manifest['entries'][number]['shell'];
  text: string;
  /** Exact or typed, decided by the parser on the line the text stands for (a text with a command alias keeps its alias form in `text`). */
  kind: 'exact' | 'typed';
  /** The command aliases the text uses (absent: none). */
  uses?: string[];
  /** The definitions the manifest proposes (absent: none): read with the table of the policy, the table wins on a name both define (reported as a conflict). */
  defs?: CommandAlias[];
  /** The stdin the caller declares for it (display data of the manifest, compared with the input rule of the entry in force). */
  input?: InputDeclaration;
  /** The actor the messages go to (absent: a command). */
  actor?: string;
}

const itemsOf = (manifest: Manifest): Item[] => manifest.entries.map((e) => ({ index: e.index, shell: e.shell, text: e.text, kind: e.kind, ...(e.aliases === undefined ? {} : { uses: e.aliases }), ...(e.aliases === undefined || manifest.aliases === undefined ? {} : { defs: manifest.aliases }), ...(e.stdin === undefined ? {} : { input: e.stdin }), ...(e.actor === undefined ? {} : { actor: e.actor }) }));

/** The entries of a stored set, as the file validated them (every shell explicit): re-read by the strict parser, so an `input` is the one the caller declared. */
function itemsOfStored(set: StoredAllowSet): Item[] {
  const parsed = manifestOfWire(set.manifest);
  // The file was validated when it was read (parseAllowSetsData): a failure here is a bug or a file edited while the daemon runs, never silent.
  if (!parsed.ok) {
    throw unusable(`the manifest of set ${set.id} cannot be read again: ${parsed.message}`);
  }
  return itemsOf(parsed.manifest);
}

const cut = (text: string): string => ascii(text, MAX_ENTRY_NOTE);

/** The sentence for a command alias this machine does not define: the cause and the fix (the owner defines it on the admin machine). */
const unknownAliasNote = (name: string | undefined): string => `the command alias <@${name ?? '?'}> is not defined on this machine: its owner defines it first (machine admin cmd-alias set <this machine> ${name ?? '<name>'} "<text>"), nothing can be allowed before`;

/** What a text with command aliases reads through: the table of the policy plus the NEW proposals, the names the manifest proposes and the table lacks (used by this text), and a name the table defines with another text (a conflict). */
function aliasReading(item: Item, table: readonly CommandAlias[]): { table: CommandAlias[]; proposed: string[]; conflict?: ProposalConflict } {
  const used = (d: CommandAlias): boolean => item.uses?.includes(d.name) === true;
  const defs = (item.defs ?? []).filter(used);
  const conflict = proposalConflicts(defs, table)[0];
  return { table: effectiveTable(table, item.defs), proposed: newProposals(defs, table).map((d) => d.name), ...(conflict === undefined ? {} : { conflict }) };
}

const proposedNote = (names: readonly string[]): string => `this set proposes ${names.map((n) => `<@${n}>`).join(', ')} (not defined on this machine yet): its owner reads the definition and the entry together, signing the entry also signs the definition; nothing is allowed before`;
const conflictNote = (c: ProposalConflict): string => `the set proposes <@${c.name}> with another text than the one defined on this machine: a changed meaning would widen the entries that use it, its owner changes it with machine admin cmd-alias set <this machine> ${c.name} "<text>" (it shows every use); nothing is allowed before`;

type PolicyReading = { state: 'in-force' | 'refused' | 'renew-needed' | 'different' | 'unknown'; note?: string };

/** The entry in force governs the input of a run (the first match in force, as `authorize` picks it): the manifest must declare the same rule. */
function readInput(entry: PolicyEntry, item: Item): PolicyReading {
  if (inputEqual(entry.input, item.input)) {
    return { state: 'in-force' };
  }
  const rule = (input: InputDeclaration | undefined): string => (input === undefined ? 'no stdin' : describeInput(input));
  return { state: 'different', note: cut(`this text is allowed on this machine with ${rule(entry.input)}, the manifest declares ${rule(item.input)}: the admin signs the entry with the input rule the caller needs`) };
}

const renewNote = (what: 'expired' | 'exhausted', maxCalls: number | undefined): string =>
  what === 'expired' ? 'an entry covering this text exists but it expired: the admin renews it' : `an entry covering this text exists but it reached its limit of ${String(maxCalls)} call(s): the admin renews it`;

/**
 * What the CURRENT policy says about one entry (derived, never stored as a promise).
 *
 * An exact text goes through `authorize`, the very function that decides a run: an exact entry or a typed entry that accepts the text, the deny list, expiry and the
 * call counter (`ctx.usage`, the counter of the target) are judged exactly as a `run` would be. A typed text (a template in the manifest) is not a command, so
 * `authorize` cannot judge it: it is in force when an entry of the list that applies to the caller has the same shell and the same template; the same limits apply.
 */
function policyState(item: Item, ctx: EntryContext): PolicyReading {
  // A text that names a command alias is read through the table of the policy IN FORCE here (the ONE expansion, as `authorize` does it). An alias this machine does
  // not define (any more) waits with the fix: nothing is judged on a text that cannot be read, and nothing is ever treated as allowed.
  const current = ctx.policy?.aliases ?? [];
  let table: readonly CommandAlias[] = current;
  let line = item.text;
  let proposed: string[] = [];
  if (item.uses !== undefined) {
    const reading = aliasReading(item, current);
    if (reading.conflict !== undefined) {
      return { state: 'refused', note: cut(conflictNote(reading.conflict)) };
    }
    const r = expandAliases(item.text, reading.table);
    if (!r.ok) {
      return { state: 'unknown', note: cut(unknownAliasNote(r.alias)) };
    }
    line = r.text;
    table = reading.table;
    proposed = reading.proposed;
  }
  // A typed text was validated as a template by the manifest parser; the exact-command check applies to an exact text only.
  const exact = item.uses === undefined ? !hasAngleBracket(item.text) : item.kind === 'exact';
  const unallowable = exact ? unallowableCommand(item.shell, item.text, table) : undefined;
  if (unallowable !== undefined) {
    return { state: 'refused', note: cut(`this text can never be allowed: ${unallowable.message}`) };
  }
  // An alias that is only proposed is in no policy: nothing can be in force through it, and `authorize` would refuse it as unknown. The entry waits for the owner.
  if (proposed.length > 0) {
    return { state: 'unknown', note: cut(proposedNote(proposed)) };
  }
  const policy = ctx.policy;
  if (policy === undefined) {
    return { state: 'unknown' };
  }
  if (exact) {
    const d = authorize(policy, ctx.peer, { shell: item.shell, command: item.text, ...(item.actor === undefined ? {} : { actor: item.actor }) }, ctx.now, ctx.usage, 'admin', undefined, ctx.platform ?? 'windows');
    if (d.allowed) {
      return readInput(d.entry, item);
    }
    switch (d.reason) {
      case 'deny-listed':
        return { state: 'refused', note: 'blocked by the deny list of this machine: allowing it is not enough, the owner removes the block first' };
      case 'expired':
      case 'exhausted':
        return { state: 'renew-needed', note: renewNote(d.reason, d.renewal?.maxCalls) };
      case 'not-listed':
        // The same exact command under ANOTHER shell: what a refused `run` already tells the caller about its own command (T-03), never another entry of the list.
        if (d.allowedShells !== undefined && d.allowedShells.length > 0) {
          return { state: 'different', note: cut(`this command is allowed on this machine for the shell ${d.allowedShells.join(', ')}, not for "${item.shell}": the admin allows it for "${item.shell}" too, or the manifest names the right shell`) };
        }
        return { state: 'unknown' };
    }
    return { state: 'refused', note: cut(`this text can never be allowed: ${d.message}`) };
  }
  const { entries, own } = effectiveList(policy, ctx.peer);
  const scope = own ? ctx.peer : 'default';
  let renew: { what: 'expired' | 'exhausted'; maxCalls?: number } | undefined;
  for (const entry of entries) {
    // Matching on the expansion both ways: the same template written with or without the alias is the same entry.
    if (entry.shell !== item.shell || entry.actor !== item.actor || !isTyped(entry) || (entryExpansion(entry, table)?.text ?? entryText(entry)) !== line) {
      continue;
    }
    if (entry.limits?.expiresAt !== undefined && ctx.now > entry.limits.expiresAt) {
      renew ??= { what: 'expired' };
      continue;
    }
    if (entry.limits?.maxCalls !== undefined && ctx.usage(entryKey(scope, entry)) >= entry.limits.maxCalls) {
      renew ??= { what: 'exhausted', maxCalls: entry.limits.maxCalls };
      continue;
    }
    return readInput(entry, item);
  }
  if (renew !== undefined) {
    return { state: 'renew-needed', note: renewNote(renew.what, renew.maxCalls) };
  }
  return { state: 'unknown' };
}

/** The entries the owner declined, by identity (shell, text): the index of a caller's manifest is its own order, the stored one is the first sender's. */
type DeclinedKeys = ReadonlySet<string>;
const keyOf = (item: Pick<Item, 'shell' | 'text'>): string => `${item.shell}\u0000${item.text}`;
const NO_DECLINED: DeclinedKeys = new Set();
const declinedKeysOf = (set: StoredAllowSet | undefined): DeclinedKeys => (set?.declined === undefined || set.declined.length === 0 ? NO_DECLINED : new Set(itemsOfStored(set).filter((i) => (set.declined as number[]).includes(i.index)).map(keyOf)));

/** The entries that were in force when the set was stored (`already-allowed`), by identity; `all`: no set is stored, so every entry in force was already there. */
type AlreadyKeys = ReadonlySet<string> | 'all';
const NO_ALREADY: AlreadyKeys = new Set();
const alreadyKeysOf = (set: StoredAllowSet | undefined): AlreadyKeys =>
  set === undefined ? 'all' : set.already === undefined || set.already.length === 0 ? NO_ALREADY : new Set(itemsOfStored(set).filter((i) => (set.already as number[]).includes(i.index)).map(keyOf));

function resultsOf(items: Item[], closed: StoredAllowSet['closed'], declined: DeclinedKeys, already: AlreadyKeys, ctx: EntryContext): AllowSetEntryResult[] {
  return items.map((item): AllowSetEntryResult => withExpansion(item, ctx, entryResult(item, ctx, closed, declined, already)));
}

/** #377: an entry that names an alias the target defines carries the FULL line it stands for, from the signed table of the target (the one read, never a text of the caller). */
function withExpansion(item: Item, ctx: EntryContext, result: AllowSetEntryResult): AllowSetEntryResult {
  if (item.uses === undefined) {
    return result;
  }
  const reading = aliasReading(item, ctx.policy?.aliases ?? []);
  const r = expandAliases(item.text, reading.table);
  if (!r.ok || reading.conflict !== undefined) {
    return result;
  }
  return { ...result, expanded: ascii(r.text, ALIAS_LINE_MAX), ...(reading.proposed.length === 0 ? {} : { proposed: reading.proposed }) };
}

function entryResult(item: Item, ctx: EntryContext, closed: StoredAllowSet['closed'], declined: DeclinedKeys, already: AlreadyKeys): AllowSetEntryResult {
  const p = policyState(item, ctx);
  if (p.state === 'in-force') {
    return { index: item.index, state: already === 'all' || already.has(keyOf(item)) ? 'already-allowed' : 'allowed' };
  }
  const note = p.note === undefined ? {} : { note: p.note };
  if (p.state === 'refused') {
    return { index: item.index, state: 'refused', ...note };
  }
  if (closed !== undefined) {
    return { index: item.index, state: closed.state === 'denied' ? 'declined' : closed.state, ...note };
  }
  if (declined.has(keyOf(item))) {
    return { index: item.index, state: 'declined' };
  }
  if (p.state === 'renew-needed' || p.state === 'different') {
    return { index: item.index, state: p.state, ...note };
  }
  return { index: item.index, state: 'waiting', ...note };
}

/** Entries that still wait for the owner: the set is not decided while one of them is left. */
const UNDECIDED: readonly EntryState[] = ['waiting', 'renew-needed', 'different'];
const undecided = (entries: AllowSetEntryResult[]): number => entries.filter((e) => UNDECIDED.includes(e.state)).length;

/** Every entry allowed or declined (and at least one of them decided by a person or a policy): nothing is left to wait for. */
function isDecided(entries: AllowSetEntryResult[]): boolean {
  return undecided(entries) === 0 && entries.some((e) => isInForce(e.state) || e.state === 'declined');
}

function setStateOf(set: StoredAllowSet | undefined, entries: AllowSetEntryResult[]): SetState {
  if (set?.closed !== undefined) {
    return set.closed.state;
  }
  const allowed = entries.filter((e) => isInForce(e.state)).length;
  if (allowed === entries.length) {
    return 'granted';
  }
  if (isDecided(entries)) {
    return allowed > 0 ? 'partial' : 'denied';
  }
  return allowed > 0 ? 'partial' : 'open';
}

/** The states of a stored set, from the CURRENT policy. */
function entriesOfSet(set: StoredAllowSet, ctx: EntryContext): AllowSetEntryResult[] {
  return resultsOf(itemsOfStored(set), set.closed, declinedKeysOf(set), alreadyKeysOf(set), { ...ctx, peer: set.peer });
}

/** Waiting for the owner: not ended, not past its deadline, not decided. A decided set takes no slot and is not offered to the admin. */
function isOpen(set: StoredAllowSet, ctx: EntryContext): boolean {
  return set.closed === undefined && set.expiresAt > ctx.now && !isDecided(entriesOfSet(set, ctx));
}

export interface AllowSetDecisionBase {
  /** The data to write when `changed`. */
  data: AllowSetsData;
  changed: boolean;
  /** The sets that expired during this call (one audit line each). */
  expired: StoredAllowSet[];
}
export type AllowSetDecision =
  | (AllowSetDecisionBase & { kind: 'ack'; ack: AllowSetAck; /** True when this call stored a new set (tell the notice recipients, once). */ created: boolean; set?: StoredAllowSet })
  | (AllowSetDecisionBase & { kind: 'refused'; reason: string; message: string });

/** Open sets that passed their deadline end `expired`; closed sets older than 7 days go. A bound of 50 sets is kept by the caller of `room`. */
export function sweepAllowSets(data: AllowSetsData, now: number): { data: AllowSetsData; expired: StoredAllowSet[]; changed: boolean } {
  const expired: StoredAllowSet[] = [];
  let changed = false;
  const sets: StoredAllowSet[] = [];
  for (const set of data.sets) {
    if (set.closed === undefined && set.expiresAt <= now) {
      const closed = { ...set, closed: { state: 'expired' as const, at: now } };
      expired.push(closed);
      sets.push(closed);
      changed = true;
    } else if (set.closed !== undefined && now - set.closed.at > CLOSED_SET_KEEP_SECONDS) {
      changed = true;
    } else {
      sets.push(set);
    }
  }
  return { data: changed ? { v: 1, sets } : data, expired, changed };
}

export interface DecideRequestInput {
  data: AllowSetsData;
  peer: { id: string; name: string };
  mode: Mode;
  ttl: number;
  manifest: Manifest;
  why?: string;
  ctx: EntryContext;
  newId: () => string;
  /** The id of the request, echoed in the answer. Absent: a nil UUID (tests of the logic only). */
  requestId?: string;
}

const NIL_UUID = '00000000-0000-4000-8000-000000000000';

/**
 * The target's decision for a verified `allow-set-request`. Idempotent by (peer, digest): the open set is returned, never duplicated; a set that ended starts
 * a new one only if some entry is not allowed. `status` never creates a set. A peer sees and touches ONLY its own sets. The policy is read, never written.
 */
export function decideAllowSetRequest(input: DecideRequestInput): AllowSetDecision {
  const { peer, ctx } = input;
  const swept = sweepAllowSets(input.data, ctx.now);
  const base = (over: Partial<AllowSetDecisionBase> = {}): AllowSetDecisionBase => ({ data: swept.data, changed: swept.changed, expired: swept.expired, ...over });
  const digest = allowSetDigest(input.manifest);
  const items = itemsOf(input.manifest);
  const requestId = input.requestId ?? NIL_UUID;
  const own = swept.data.sets.filter((s) => s.peer === peer.id && s.digest === digest);
  const open = own.find((s) => isOpen(s, ctx));
  const ackOf = (set: StoredAllowSet | undefined, created: boolean): AllowSetAck => {
    const entries = resultsOf(items, set?.closed, declinedKeysOf(set), alreadyKeysOf(set), ctx);
    return buildAllowSetAck({ id: requestId, digest, ...(set === undefined ? {} : { setId: set.id, expiresAt: set.expiresAt }), state: setStateOf(set, entries), created, name: set?.name ?? input.manifest.name, ...(set?.closed?.reason === undefined ? {} : { reason: set.closed.reason }), entries });
  };
  if (open !== undefined) {
    return { kind: 'ack', ack: ackOf(open, false), created: false, set: open, ...base() };
  }
  const newest = [...own].sort((a, b) => b.createdAt - a.createdAt)[0];
  // A set (or a question about one that is not stored) that names a command alias this machine does not define is refused at once with the fix, and not stored
  // (command-aliases.md section 7). A stored set answers with the note on its entry instead (its state is worth reading).
  if (input.mode === 'submit' || newest === undefined) {
    // A definition the manifest proposes for a name this machine defines with ANOTHER text changes a meaning: refused with the fix (#388), even when no entry uses it.
    const conflicts = proposalConflicts(input.manifest.aliases, ctx.policy?.aliases);
    if (conflicts.length > 0) {
      return { kind: 'refused', reason: 'alias-conflict', message: `refused: ${conflicts.map((c) => proposalConflictMessage(c)).join(' | ')}. Nothing was stored`, ...base() };
    }
    for (const item of items) {
      if (item.uses === undefined) {
        continue;
      }
      const r = expandAliases(item.text, effectiveTable(ctx.policy?.aliases, input.manifest.aliases));
      if (!r.ok) {
        const entry = input.manifest.entries.find((e) => e.index === item.index);
        return { kind: 'refused', reason: 'unknown-alias', message: `refused: entry "${entry?.id ?? item.index}" (#${item.index}): ${unknownAliasNote(r.alias)}. Nothing was stored`, ...base() };
      }
    }
  }
  const everyAllowed = resultsOf(items, undefined, NO_DECLINED, 'all', ctx).every((e) => e.state === 'already-allowed');
  if (input.mode === 'status') {
    // #377: a manifest with alias entries is answered even with no stored set: the target tells what each alias stands for, nothing is created.
    if (newest === undefined && !everyAllowed && items.some((i) => i.uses !== undefined)) {
      return { kind: 'ack', ack: ackOf(undefined, false), created: false, ...base() };
    }
    if (newest === undefined && !everyAllowed) {
      return { kind: 'refused', reason: 'unknown-set', message: `this machine holds no set from you for this manifest (it was never sent, it ended and aged out, or its manifest changed): send it with \`machine batch-allow <machine> --manifest <file|->\` (without --status)`, ...base() };
    }
    return { kind: 'ack', ack: ackOf(newest, false), created: false, ...(newest === undefined ? {} : { set: newest }), ...base() };
  }
  if (everyAllowed) {
    return { kind: 'ack', ack: ackOf(undefined, false), created: false, ...base() };
  }
  const pendingOfPeer = swept.data.sets.filter((s) => s.peer === peer.id && isOpen(s, ctx)).length;
  if (pendingOfPeer >= MAX_PENDING_SETS_PER_PEER) {
    return { kind: 'refused', reason: 'allow-set-limit-peer', message: `you already have ${pendingOfPeer} sets waiting on this machine (the limit is ${MAX_PENDING_SETS_PER_PEER} per machine): withdraw one with \`machine batch-allow <machine> --withdraw <set-id>\` (the ids are printed when a set is sent), or wait until one expires`, ...base() };
  }
  const pendingAll = swept.data.sets.filter((s) => isOpen(s, ctx)).length;
  if (pendingAll >= MAX_PENDING_SETS) {
    return { kind: 'refused', reason: 'allow-set-limit-machine', message: `this machine already holds ${pendingAll} sets waiting for its owner (the limit is ${MAX_PENDING_SETS} for all machines together): ask its owner to allow, or let them expire, then send the manifest again`, ...base() };
  }
  // The bound of the file: closed sets make room, the one that ended first goes first.
  let sets = [...swept.data.sets];
  while (sets.length >= MAX_STORED_SETS) {
    const oldestClosed = sets.filter((s) => s.closed !== undefined).sort((a, b) => (a.closed as { at: number }).at - (b.closed as { at: number }).at)[0];
    if (oldestClosed === undefined) {
      return { kind: 'refused', reason: 'allow-set-limit-machine', message: `this machine holds ${sets.length} sets: its owner clears \`allow-sets.json\`, then send the manifest again`, ...base() };
    }
    sets = sets.filter((s) => s !== oldestClosed);
  }
  // What is in force right now stays `already-allowed` on every later read: an entry signed AFTER the set was stored reads `allowed`.
  const inForceNow = resultsOf(items, undefined, NO_DECLINED, 'all', ctx).filter((e) => e.state === 'already-allowed').map((e) => e.index);
  const set: StoredAllowSet = {
    id: input.newId(),
    peer: peer.id,
    peerName: peer.name,
    digest,
    name: input.manifest.name,
    ...(input.why === undefined ? {} : { why: input.why }),
    createdAt: ctx.now,
    expiresAt: ctx.now + input.ttl,
    manifest: manifestToWire(input.manifest),
    ...(inForceNow.length === 0 ? {} : { already: inForceNow }),
  };
  sets.push(set);
  return { kind: 'ack', ack: ackOf(set, true), created: true, set, data: { v: 1, sets }, changed: true, expired: swept.expired };
}

export interface DecideWithdrawInput {
  data: AllowSetsData;
  peer: string;
  setId: string;
  ctx: EntryContext;
  requestId: string;
}

/**
 * The caller withdraws ITS OWN set (restricting, no signature of an admin needed). Another peer's set, a set that does not exist and a set that aged out all
 * answer the same `unknown-set`: a peer learns nothing about the sets of others. An entry that is already allowed stays allowed (the policy is not touched).
 */
export function decideAllowSetWithdraw(input: DecideWithdrawInput): AllowSetDecision {
  const { ctx, peer } = input;
  const swept = sweepAllowSets(input.data, ctx.now);
  const base = (over: Partial<AllowSetDecisionBase> = {}): AllowSetDecisionBase => ({ data: swept.data, changed: swept.changed, expired: swept.expired, ...over });
  const mine = swept.data.sets.filter((s) => s.peer === peer && s.id.startsWith(input.setId));
  if (mine.length > 1) {
    return { kind: 'refused', reason: 'ambiguous', message: `"${ascii(input.setId, 36)}" starts ${mine.length} of your sets on this machine: give more characters of the id`, ...base() };
  }
  const set = mine[0];
  if (set === undefined) {
    return { kind: 'refused', reason: 'unknown-set', message: `this machine holds no set of yours with the id "${ascii(input.setId, 36)}": it was never sent from this machine, it ended and aged out, or the id is wrong (\`machine batch-allow <machine> --manifest <file|-> --status\` prints the id of a set)`, ...base() };
  }
  if (set.closed !== undefined) {
    const entries = entriesOfSet(set, ctx);
    return { kind: 'ack', ack: buildAllowSetAck({ id: input.requestId, digest: set.digest, setId: set.id, state: set.closed.state, created: false, expiresAt: set.expiresAt, name: set.name, ...(set.closed.reason === undefined ? {} : { reason: set.closed.reason }), entries }), created: false, set, ...base() };
  }
  const closedSet: StoredAllowSet = { ...set, closed: { state: 'withdrawn', at: ctx.now } };
  const entries = entriesOfSet(closedSet, ctx);
  const data: AllowSetsData = { v: 1, sets: swept.data.sets.map((s) => (s === set ? closedSet : s)) };
  return { kind: 'ack', ack: buildAllowSetAck({ id: input.requestId, digest: set.digest, setId: set.id, state: 'withdrawn', created: false, expiresAt: set.expiresAt, name: set.name, entries }), created: false, set: closedSet, data, changed: true, expired: swept.expired };
}

// ---------------------------------------------------------------------------------------------------------------------
// The admin side: the view of the open sets, and the frame `allow-set-resolve`

/**
 * One open set as `requests-list` carries it to the admin machine: the stored manifest (wire form) and the owner's marks. The admin machine re-parses every
 * entry itself and signs what it parsed, never a field computed here (allow-set-request.md, "Authorization").
 */
export interface AllowSetView {
  id: string;
  peer: string;
  peerName: string;
  digest: string;
  name: string;
  why?: string;
  createdAt: number;
  expiresAt: number;
  declined: number[];
  manifest: Json;
}

/** The sets still waiting for a decision, oldest first, at most `max` of them (never a set cut in two); `total` counts them all. */
export function openSetViews(data: AllowSetsData, ctx: EntryContext, max: number): { views: AllowSetView[]; total: number } {
  const open = data.sets.filter((s) => isOpen(s, ctx)).sort((a, b) => a.createdAt - b.createdAt);
  return {
    total: open.length,
    views: open.slice(0, max).map((s) => ({ id: s.id, peer: s.peer, peerName: s.peerName, digest: s.digest, name: s.name, ...(s.why === undefined ? {} : { why: s.why }), createdAt: s.createdAt, expiresAt: s.expiresAt, declined: [...(s.declined ?? [])], manifest: s.manifest })),
  };
}

/** `allow-set-resolve` (admin machine to target): unsigned, accepted only from a machine of the notice-recipients list. It can only restrict: mark entries declined or end the set. */
export interface AllowSetResolve {
  type: 'allow-set-resolve';
  /** The set id, or its first 8 or more characters. */
  id: string;
  declined?: number[];
  deny?: true;
  reason?: string;
}

const SET_ID_PREFIX = /^[0-9a-f][0-9a-f-]{7,35}$/;

export function buildAllowSetResolve(input: { id: string; declined?: readonly number[]; deny?: boolean; reason?: string }): AllowSetResolve {
  const declined = [...new Set(input.declined ?? [])].sort((a, b) => a - b);
  const reason = input.reason?.trim();
  return { type: 'allow-set-resolve', id: input.id, ...(declined.length === 0 ? {} : { declined }), ...(input.deny === true ? { deny: true as const } : {}), ...(reason === undefined || reason === '' ? {} : { reason }) };
}

export interface ParsedAllowSetResolve {
  id: string;
  declined: number[];
  deny: boolean;
  reason: string | undefined;
}

export function parseAllowSetResolve(message: unknown): { ok: true; resolve: ParsedAllowSetResolve } | { ok: false; message: string } {
  const no = (m: string): { ok: false; message: string } => ({ ok: false, message: `allow-set-resolve: ${m}` });
  if (!isObject(message)) {
    return no('the frame must be an object');
  }
  const problem = keysProblem(message, ['type', 'id'], ['declined', 'deny', 'reason'], 'allow-set-resolve');
  if (problem !== undefined) {
    return { ok: false, message: problem };
  }
  if (message.type !== 'allow-set-resolve') {
    return no('type must be "allow-set-resolve"');
  }
  if (typeof message.id !== 'string' || !SET_ID_PREFIX.test(message.id)) {
    return no('id must be a set id (8 to 36 characters of 0-9, a-f and -)');
  }
  let declined: number[] = [];
  if ('declined' in message) {
    const list = message.declined;
    if (!Array.isArray(list) || list.length > MANIFEST_MAX_ENTRIES || !list.every((n) => Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= MANIFEST_MAX_ENTRIES)) {
      return no(`declined must be a list of at most ${MANIFEST_MAX_ENTRIES} entry numbers from 1 to ${MANIFEST_MAX_ENTRIES}`);
    }
    declined = [...new Set(list as number[])].sort((a, b) => a - b);
  }
  if ('deny' in message && message.deny !== true && message.deny !== false) {
    return no('deny must be true or false');
  }
  const deny = message.deny === true;
  if (deny && declined.length > 0) {
    return no('a deny ends the whole set: it cannot also list declined entries');
  }
  if ('reason' in message && !deny) {
    return no('a reason belongs to a deny');
  }
  let reason: string | undefined;
  if ('reason' in message) {
    const checked = typeof message.reason === 'string' ? checkDenyReason(message.reason) : { ok: false as const, message: 'the reason must be text' };
    if (!checked.ok) {
      return no(checked.message);
    }
    reason = checked.reason;
  }
  return { ok: true, resolve: { id: message.id, declined, deny, reason } };
}

export interface AllowSetResolveAck {
  type: 'allow-set-resolve-ack';
  /** The full id of the set. */
  id: string;
  /** Display data: the name of the set, for the sentence that tells the owner what was resolved. */
  name: string;
  state: SetState;
  /** Every entry of the set the owner declined so far. */
  declined: number[];
}

export function buildAllowSetResolveAck(input: Omit<AllowSetResolveAck, 'type'>): AllowSetResolveAck {
  return { type: 'allow-set-resolve-ack', id: input.id, name: input.name, state: input.state, declined: [...input.declined] };
}

export function parseAllowSetResolveAck(message: unknown): { ok: true; ack: AllowSetResolveAck } | { ok: false; message: string } {
  const no = (m: string): { ok: false; message: string } => ({ ok: false, message: m });
  if (!isObject(message)) {
    return no('allow-set-resolve-ack: the frame must be an object');
  }
  const problem = keysProblem(message, ['type', 'id', 'name', 'state', 'declined'], [], 'allow-set-resolve-ack');
  if (problem !== undefined) {
    return no(problem);
  }
  if (message.type !== 'allow-set-resolve-ack') {
    return no('allow-set-resolve-ack: type must be "allow-set-resolve-ack"');
  }
  if (typeof message.id !== 'string' || !isUuid(message.id)) {
    return no('allow-set-resolve-ack: id must be a UUID');
  }
  if (typeof message.state !== 'string' || !(SET_STATES as readonly string[]).includes(message.state)) {
    return no(`allow-set-resolve-ack: state must be one of ${SET_STATES.join(', ')}`);
  }
  if (typeof message.name !== 'string' || message.name.length === 0 || message.name.length > MANIFEST_MAX_NAME || !PRINTABLE.test(message.name)) {
    return no(`allow-set-resolve-ack: name must be 1 to ${MANIFEST_MAX_NAME} printable ASCII characters`);
  }
  const list = message.declined;
  if (!Array.isArray(list) || list.length > MANIFEST_MAX_ENTRIES || !list.every((n) => Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= MANIFEST_MAX_ENTRIES)) {
    return no('allow-set-resolve-ack: declined must be a list of entry numbers');
  }
  return { ok: true, ack: message as unknown as AllowSetResolveAck };
}

export type AllowSetResolveDecision = (AllowSetDecisionBase & { kind: 'ack'; ack: AllowSetResolveAck; set: StoredAllowSet }) | (AllowSetDecisionBase & { kind: 'refused'; reason: string; message: string });

export interface DecideResolveInput {
  data: AllowSetsData;
  /** The set id or its prefix (the sender is a notice recipient: it may name any peer's set). */
  setId: string;
  declined: number[];
  deny: boolean;
  reason?: string;
  ctx: EntryContext;
}

/**
 * The admin machine resolves a set: it marks entries declined, or ends the set `denied` with the owner's words. RESTRICTING only (hard rule 4): the policy is
 * only read, an entry already allowed stays allowed, no entry is ever added by this call. The same call twice changes nothing.
 */
export function decideAllowSetResolve(input: DecideResolveInput): AllowSetResolveDecision {
  const { ctx } = input;
  const swept = sweepAllowSets(input.data, ctx.now);
  const base = (over: Partial<AllowSetDecisionBase> = {}): AllowSetDecisionBase => ({ data: swept.data, changed: swept.changed, expired: swept.expired, ...over });
  const matches = swept.data.sets.filter((s) => s.id.startsWith(input.setId));
  if (matches.length > 1) {
    return { kind: 'refused', reason: 'ambiguous', message: `"${ascii(input.setId, 36)}" starts ${matches.length} sets on this machine: give more characters of the id (\`machine requests <machine>\` prints them)`, ...base() };
  }
  const set = matches[0];
  if (set === undefined) {
    return { kind: 'refused', reason: 'unknown-set', message: `this machine holds no set with the id "${ascii(input.setId, 36)}": it was withdrawn, it expired and aged out, or the id is wrong (\`machine requests <machine>\` lists the sets that wait)`, ...base() };
  }
  if (set.closed !== undefined) {
    return { kind: 'refused', reason: 'set-closed', message: `the set "${ascii(set.name, 60)}" already ended: ${set.closed.state}${set.closed.reason === undefined ? '' : ` (${ascii(set.closed.reason, 200)})`}. Nothing to resolve`, ...base() };
  }
  const count = itemsOfStored(set).length;
  const outside = input.declined.find((n) => !Number.isSafeInteger(n) || n < 1 || n > count);
  if (outside !== undefined) {
    return { kind: 'refused', reason: 'bad-entry', message: `entry ${String(outside)} does not exist: the set "${ascii(set.name, 60)}" has ${count} entries (1 to ${count})`, ...base() };
  }
  const answer = (updated: StoredAllowSet): AllowSetResolveAck => buildAllowSetResolveAck({ id: updated.id, name: updated.name, state: setStateOf(updated, entriesOfSet(updated, ctx)), declined: updated.declined ?? [] });
  if (input.deny) {
    const closedSet: StoredAllowSet = { ...set, closed: { state: 'denied', at: ctx.now, ...(input.reason === undefined ? {} : { reason: input.reason }) } };
    return { kind: 'ack', ack: answer(closedSet), set: closedSet, ...base({ data: { v: 1, sets: swept.data.sets.map((s) => (s === set ? closedSet : s)) }, changed: true }) };
  }
  const union = [...new Set([...(set.declined ?? []), ...input.declined])].sort((a, b) => a - b);
  if (union.length === (set.declined ?? []).length) {
    return { kind: 'ack', ack: answer(set), set, ...base() };
  }
  const updated: StoredAllowSet = { ...set, declined: union };
  return { kind: 'ack', ack: answer(updated), set: updated, ...base({ data: { v: 1, sets: swept.data.sets.map((s) => (s === set ? updated : s)) }, changed: true }) };
}
