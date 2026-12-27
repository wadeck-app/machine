import type { DocumentBody, DocumentInput, PolicyBody, PolicyEntry, RegistrationBody, RevocationBody, SignedDocument, SignedPolicy, SignedRegistration, SignedRevocation } from '@wadeck-app/machine-core';
import { decodeBase64urlAny, decodeBase64urlStrict, encodeBase64url } from './base64url.js';
import { assertAliasesBody } from './aliases.js';
import { canonicalize, type Json } from './canonical.js';
import { aliasTableProblem, expandAliases, hasAliasMarker, type CommandAlias } from '@wadeck-app/machine-core/src/commandAlias.js';
import { InputDeclarationError, assertInputDeclaration } from '@wadeck-app/machine-core/src/inputDeclaration.js';
import { sha256 } from './keys.js';
import { sealTo } from './seal.js';
import { signBody, type AdminSigner } from './signed.js';
import { canonicalEntry, looksLikePlaceholder, parseTemplate, type Template } from '@wadeck-app/machine-core/src/template.js';
import { TemplateError } from '@wadeck-app/machine-core/src/typedParams.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// Signing of what the admin page produces: registrations, policies, revocation lists, network aliases and the documents that carry them.
// The shape validators are copies of the pure validators of machine-core (registration.ts, policy.ts, revocation.ts,
// document.ts), kept message for message; documents.test.ts proves they accept and refuse the same bodies with the same messages.
// A body that no machine would accept is refused here, before it is signed.

export const REGISTRATION_DOMAIN = 'machine/registration/v1';
export const POLICY_DOMAIN = 'machine/policy/v1';
export const REVOCATION_DOMAIN = 'machine/revocation/v1';
// Envelope version 2: the payload of every document is sealed to the identity key of the addressee (decision 78). The version 1 domain
// (clear payload) is not built any more: machine-core only recognises it to refuse it.
export const DOCUMENT_DOMAIN_V2 = 'machine/document/v2';
export const DOCUMENT_KINDS = ['peer', 'policy', 'revocation', 'notice-recipients', 'self-registration', 'aliases', 'admin-key-copy', 'policy-op', 'message-rights'] as const;
export const SHELLS = ['cmd', 'ps', 'bash', 'sh'] as const;
/** What the relay accepts for one document. */
export const MAX_DOCUMENT_BYTES = 64 * 1024;
/** The relay drops a document after 30 days: no document is built to live longer. */
export const DOCUMENT_RETENTION_SECONDS = 30 * 86_400;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const KEY_ID = /^[0-9a-f]{32}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const MAX_COMMAND = 2048;
/** The cap of one list when the body does not say otherwise (machine-core POLICY_DEFAULT_MAX_ENTRIES_PER_LIST). */
export const POLICY_DEFAULT_MAX_ENTRIES_PER_LIST = 500;
/** The lowest explicit `maxEntriesPerList` a policy is READ with (machine-core POLICY_MIN_READ_CAP): the old default was 200, so explicit 201 to 500 stay valid. */
export const POLICY_MIN_READ_CAP = 201;
/** The highest `maxEntriesPerList` (machine-core POLICY_HARD_MAX_ENTRIES_PER_LIST). */
export const POLICY_HARD_MAX_ENTRIES_PER_LIST = 1000;
const MAX_PEERS = 64;
const REGISTRATION_FIELDS = ['v', 'uuid', 'name', 'identityPublicKey', 'serial', 'validFrom', 'validTo', 'adminKeyId'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonNegativeInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const posInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const isEpoch = posInt;

// ---- registration

export function assertRegistrationBody(value: unknown): asserts value is RegistrationBody {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('registration: the body must be an object');
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!REGISTRATION_FIELDS.includes(key)) {
      throw new Error(`registration: unknown field "${key}"`);
    }
  }
  for (const key of REGISTRATION_FIELDS) {
    if (!(key in record)) {
      throw new Error(`registration: missing field "${key}"`);
    }
  }
  if (record.v !== 1) {
    throw new Error(`registration: unsupported version ${String(record.v)} (this build reads version 1): run \`machine cli update\` on this machine`);
  }
  if (typeof record.uuid !== 'string' || !UUID_V4.test(record.uuid)) {
    throw new Error('registration: uuid must be a lowercase version 4 UUID');
  }
  if (typeof record.name !== 'string' || !NAME.test(record.name)) {
    throw new Error('registration: name must be 1 to 32 characters (letters, digits, "_" or "-"), starting with a letter or a digit');
  }
  if (typeof record.identityPublicKey !== 'string') {
    throw new Error('registration: identityPublicKey must be a string');
  }
  try {
    decodeBase64urlStrict(record.identityPublicKey, 32, 'public key');
  } catch (e) {
    throw new Error(`registration: identityPublicKey is invalid: ${(e as Error).message}`);
  }
  if (!isNonNegativeInt(record.serial) || record.serial < 1) {
    throw new Error('registration: serial must be a positive integer');
  }
  if (!isNonNegativeInt(record.validFrom)) {
    throw new Error('registration: validFrom must be epoch seconds (a non-negative integer)');
  }
  if (!isNonNegativeInt(record.validTo) || record.validTo <= record.validFrom) {
    throw new Error('registration: validTo must be epoch seconds after validFrom');
  }
  if (typeof record.adminKeyId !== 'string' || !KEY_ID.test(record.adminKeyId)) {
    throw new Error('registration: adminKeyId must be 32 lowercase hex characters');
  }
}

export async function signRegistration(body: RegistrationBody, adminPrivateKey: AdminSigner): Promise<SignedRegistration> {
  assertRegistrationBody(body);
  return signBody(REGISTRATION_DOMAIN, body as unknown as Json, adminPrivateKey) as unknown as Promise<SignedRegistration>;
}

// ---- revocation

export function assertRevocationBody(value: unknown): asserts value is RevocationBody {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('revocation: the body must be an object');
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!['v', 'adminKeyId', 'issuedAt', 'entries'].includes(key)) {
      throw new Error(`revocation: unknown field "${key}"`);
    }
  }
  if (record.v !== 1) {
    throw new Error(`revocation: unsupported version ${String(record.v)} (this build reads version 1): run \`machine cli update\` on this machine`);
  }
  if (typeof record.adminKeyId !== 'string' || !KEY_ID.test(record.adminKeyId)) {
    throw new Error('revocation: adminKeyId must be 32 lowercase hex characters');
  }
  if (typeof record.issuedAt !== 'number' || !Number.isSafeInteger(record.issuedAt) || record.issuedAt < 0) {
    throw new Error('revocation: issuedAt must be epoch seconds');
  }
  if (!Array.isArray(record.entries)) {
    throw new Error('revocation: entries must be a list');
  }
  let previous: string | undefined;
  for (const entry of record.entries as unknown[]) {
    const e = entry as Record<string, unknown>;
    if (typeof e !== 'object' || e === null) {
      throw new Error('revocation: every entry must be an object');
    }
    for (const key of Object.keys(e)) {
      if (key !== 'uuid' && key !== 'serial') {
        throw new Error(`revocation: unknown entry field "${key}"`);
      }
    }
    if (typeof e.uuid !== 'string' || !UUID_V4.test(e.uuid)) {
      throw new Error('revocation: entry uuid must be a lowercase version 4 UUID');
    }
    if (typeof e.serial !== 'number' || !Number.isSafeInteger(e.serial) || e.serial < 1) {
      throw new Error('revocation: entry serial must be a positive integer');
    }
    if (previous !== undefined && e.uuid === previous) {
      throw new Error(`revocation: duplicate entry for ${e.uuid}; keep only the highest serial`);
    }
    if (previous !== undefined && e.uuid < previous) {
      throw new Error('revocation: entries must be sorted by uuid');
    }
    previous = e.uuid;
  }
}

export async function signRevocation(body: RevocationBody, adminPrivateKey: AdminSigner): Promise<SignedRevocation> {
  assertRevocationBody(body);
  return signBody(REVOCATION_DOMAIN, body as unknown as Json, adminPrivateKey) as unknown as Promise<SignedRevocation>;
}

// ---- policy

/** Why a command text cannot be allowed or launched, or undefined when it is acceptable. */
export function commandTextProblem(command: string): string | undefined {
  if (command.length === 0) {
    return 'command must not be empty';
  }
  if (command.length > MAX_COMMAND) {
    return `command is longer than ${MAX_COMMAND} characters`;
  }
  if (!PRINTABLE_ASCII.test(command)) {
    return 'command must use printable ASCII only (no control or non-ASCII characters)';
  }
  return undefined;
}

function assertCommand(command: unknown, where: string): asserts command is string {
  if (typeof command !== 'string') {
    throw new Error(`policy: ${where} command must be a string`);
  }
  const problem = commandTextProblem(command);
  if (problem) {
    throw new Error(`policy: ${where} ${problem}`);
  }
}

/**
 * The text of one entry (exact or typed) read strictly: exactly one of `command` and `template`, parsed, with the canonical form that decides what a
 * duplicate is. One reader for the allow lists and the deny list (copy of machine-core policy.ts, message for message).
 */
function readEntryText(entry: Record<string, unknown>, where: string, version: number, aliases: readonly CommandAlias[] = []): { canonical: string; shown: string } {
  if (('command' in entry) === ('template' in entry)) {
    throw new Error(`policy: an entry of ${where} must hold exactly one of command (exact) or template (typed)`);
  }
  if ('template' in entry) {
    if (version < 2) {
      throw new Error(`policy: ${where} holds a typed entry but the body is version ${version}: typed entries need version 2`);
    }
    const text = entry.template;
    if (typeof text !== 'string') {
      throw new Error(`policy: ${where} template must be a string`);
    }
    // Command aliases (version 5) are expanded FIRST: the parse below sees only the line that would run, never pieces.
    const line = expandedLine(text, where, version, aliases);
    let parsed: Template;
    try {
      parsed = parseTemplate(line.text, entry.shell as PolicyEntry['shell']);
    } catch (e) {
      if (e instanceof TemplateError) {
        throw new Error(`policy: ${where} template "${text}" is refused: ${e.detail}${line.uses.length === 0 ? '' : `; the entry reads "${line.text}" after expanding ${line.uses.map((n) => `<@${n}>`).join(', ')}`}`);
      }
      throw e;
    }
    return { canonical: canonicalEntry(entry.shell as PolicyEntry['shell'], { kind: 'typed', template: parsed }), shown: text };
  }
  assertCommand(entry.command, where);
  const line = expandedLine(entry.command, where, version, aliases);
  // An exact entry that looks like a placeholder would be read differently by a reader that knows typed entries.
  if (looksLikePlaceholder(line.text)) {
    throw new Error(`policy: ${where} exact command "${entry.command}" holds a <label:type> placeholder${line.uses.length === 0 ? '' : ` (after expanding ${line.uses.map((n) => `<@${n}>`).join(', ')}: "${line.text}")`}: write it as a typed entry (policy version 2) or remove the angle brackets`);
  }
  return { canonical: canonicalEntry(entry.shell as PolicyEntry['shell'], { kind: 'exact', command: line.text }), shown: entry.command };
}

/** The line an entry text stands for after expansion of its command aliases (the text itself when it holds none). Throws, naming the entry and the fix. */
function expandedLine(text: string, where: string, version: number, aliases: readonly CommandAlias[]): { text: string; uses: string[] } {
  if (!hasAliasMarker(text)) {
    return { text, uses: [] };
  }
  if (version < 5) {
    throw new Error(`policy: ${where} entry "${text}" holds <@ but the body is version ${version}: command aliases need body version 5 (an older reader would take the text literally): define the alias and write the policy at version 5, or remove the <@`);
  }
  const r = expandAliases(text, aliases);
  if (!r.ok) {
    const fix = r.kind === 'unknown' ? ' (an entry never comes before its alias: define it first with machine admin cmd-alias set <machine> <name> "<text>", or sign the definition in the same body)' : '';
    throw new Error(`policy: ${where} entry "${text}" is refused: ${r.rule}${fix}`);
  }
  return r;
}

/** At most this many entries in the deny list (machine-core MAX_DENY_ENTRIES). */
export const MAX_DENY_ENTRIES = 50;
/** A deny reason: printable ASCII, 1 to this many characters (machine-core MAX_DENY_REASON). */
export const MAX_DENY_REASON = 120;

/** Why a deny reason is refused, or undefined: printable ASCII, 1 to MAX_DENY_REASON characters. */
export function denyReasonProblem(reason: unknown): string | undefined {
  if (typeof reason !== 'string') {
    return 'reason must be a string (omit it when there is none)';
  }
  if (reason.length === 0) {
    return `reason must not be empty (1 to ${MAX_DENY_REASON} characters, or omit it)`;
  }
  if (reason.length > MAX_DENY_REASON) {
    return `reason is ${reason.length} characters, the limit is ${MAX_DENY_REASON}: shorten it`;
  }
  if (!PRINTABLE_ASCII.test(reason)) {
    return 'reason must use printable ASCII only (no control or non-ASCII characters)';
  }
  return undefined;
}

function assertDeny(list: unknown, version: number, aliases: readonly CommandAlias[]): void {
  if (list === undefined) {
    throw new Error('policy: deny must be omitted, not undefined');
  }
  if (!Array.isArray(list)) {
    throw new Error('policy: deny must be a list (omit the field when nothing is blocked)');
  }
  if (list.length === 0) {
    throw new Error('policy: deny is empty: omit the field (a body without block is written without it, at its lowest version)');
  }
  if (list.length > MAX_DENY_ENTRIES) {
    throw new Error(`policy: deny has ${list.length} entries, the limit is ${MAX_DENY_ENTRIES}: remove blocks, or cover several commands with one typed entry`);
  }
  const where = 'deny';
  const seen = new Set<string>();
  for (const raw of list as unknown[]) {
    const entry = raw as Record<string, unknown>;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`policy: every entry of ${where} must be an object`);
    }
    if ('limits' in entry) {
      throw new Error(`policy: limits are not allowed on an entry of ${where}: a block has no limits (it never expires and counts no call, so that only a signature can lift it)`);
    }
    if ('input' in entry) {
      throw new Error(`policy: input is not allowed on an entry of ${where}: a block judges the command text only, the payload is never read for it`);
    }
    for (const key of Object.keys(entry)) {
      if (!['shell', 'command', 'template', 'reason'].includes(key)) {
        throw new Error(`policy: unknown field "${key}" in an entry of ${where}`);
      }
    }
    if (!(SHELLS as readonly unknown[]).includes(entry.shell)) {
      throw new Error(`policy: shell must be one of ${SHELLS.join(', ')} (got ${String(entry.shell)})`);
    }
    const { canonical, shown } = readEntryText(entry, where, Math.max(version, 4), aliases);
    if ('reason' in entry) {
      const problem = denyReasonProblem(entry.reason);
      if (problem !== undefined) {
        throw new Error(`policy: an entry of ${where} (${entry.shell as string} "${shown}"): ${problem}`);
      }
    }
    if (seen.has(canonical)) {
      throw new Error(`policy: duplicate entry in ${where}: ${entry.shell as string} "${shown}" (labels and the order of enum members do not make an entry different, the reason does not either)`);
    }
    seen.add(canonical);
  }
}

export function assertEntries(list: unknown, where: string, version: number, aliases: readonly CommandAlias[], cap: number = POLICY_DEFAULT_MAX_ENTRIES_PER_LIST): void {
  if (!Array.isArray(list)) {
    throw new Error(`policy: ${where} must be a list`);
  }
  if (list.length > cap) {
    const raise = cap < POLICY_HARD_MAX_ENTRIES_PER_LIST ? ` (raise it with machine admin allow <machine> --max-entries <n>, up to ${POLICY_HARD_MAX_ENTRIES_PER_LIST})` : '';
    throw new Error(`policy: ${where} has ${list.length} entries, the cap of this policy is ${cap}${raise}: remove entries (machine admin allow <machine> --remove --index <n>,<n>)`);
  }
  const seen = new Set<string>();
  for (const raw of list as unknown[]) {
    const entry = raw as Record<string, unknown>;
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`policy: every entry of ${where} must be an object`);
    }
    for (const key of Object.keys(entry)) {
      if (!['shell', 'command', 'template', 'limits', 'input'].includes(key)) {
        throw new Error(`policy: unknown field "${key}" in an entry of ${where}`);
      }
    }
    if (!(SHELLS as readonly unknown[]).includes(entry.shell)) {
      throw new Error(`policy: shell must be one of ${SHELLS.join(', ')} (got ${String(entry.shell)})`);
    }
    const { canonical, shown } = readEntryText(entry, where, version, aliases);
    if ('input' in entry) {
      if (entry.input === undefined) {
        throw new Error(`policy: input of an entry of ${where} must be omitted, not undefined`);
      }
      if (version < 3) {
        throw new Error(`policy: ${where} holds an input declaration but the body is version ${version}: input needs version 3 (${UPDATE_HINT} on the target)`);
      }
      try {
        assertInputDeclaration(entry.input, where);
      } catch (e) {
        if (e instanceof InputDeclarationError) {
          throw new Error(getErrorMessage(e));
        }
        throw e;
      }
    }
    if ('limits' in entry && entry.limits === undefined) {
      throw new Error(`policy: limits of an entry of ${where} must be omitted, not undefined`);
    }
    if (entry.limits !== undefined) {
      const limits = entry.limits as Record<string, unknown>;
      if (typeof limits !== 'object' || limits === null) {
        throw new Error(`policy: limits of an entry of ${where} must be an object`);
      }
      for (const key of Object.keys(limits)) {
        if (key !== 'maxCalls' && key !== 'expiresAt' && key !== 'renewals') {
          throw new Error(`policy: unknown limit "${key}"`);
        }
        if (limits[key] === undefined) {
          throw new Error(`policy: limits.${key} must be omitted, not undefined`);
        }
      }
      if (limits.maxCalls !== undefined && !posInt(limits.maxCalls)) {
        throw new Error('policy: limits.maxCalls must be a positive integer');
      }
      if (limits.expiresAt !== undefined && !posInt(limits.expiresAt)) {
        throw new Error('policy: limits.expiresAt must be epoch seconds (a positive integer)');
      }
      if (limits.renewals !== undefined) {
        if (!posInt(limits.renewals)) {
          throw new Error('policy: limits.renewals must be a positive integer');
        }
        if (version < 2) {
          throw new Error(`policy: limits.renewals need version 2 (an entry of ${where} was renewed but the body is version ${version}): ${UPDATE_HINT}`);
        }
      }
    }
    if (seen.has(canonical)) {
      throw new Error(`policy: duplicate entry in ${where}: ${entry.shell as string} "${shown}" (labels and the order of enum members do not make an entry different)`);
    }
    seen.add(canonical);
  }
}

/** The highest policy body version this build reads (the same constants as machine-core policy.ts). */
export const POLICY_MAX_VERSION = 7;
export const UPDATE_HINT = 'run `machine cli update` on this machine';
/** The most op ids one policy names (machine-core MAX_READ_IDS). */
export const MAX_READ_IDS = 512;
/** An op id and a reset token: 128 random bits, 22 base64url characters (machine-core OP_ID_PATTERN). */
export const OP_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** `reads` and `resets` (body version 6): copy of machine-core assertReadsAndResets, message for message. */
function assertReadsAndResets(r: Record<string, unknown>, bodyVersion: number): void {
  const hasReads = 'reads' in r;
  const hasResets = 'resets' in r;
  if (hasReads && bodyVersion < 6) {
    throw new Error(`policy: reads need body version 6 but the body is version ${bodyVersion}: write the policy at version 6 (an older build refuses it by name, never ignores it)`);
  }
  if (hasResets && bodyVersion < 6) {
    throw new Error(`policy: resets need body version 6 but the body is version ${bodyVersion}: write the policy at version 6 (an older build refuses it by name, never ignores it)`);
  }
  if (bodyVersion === 6 && !hasReads && !hasResets) {
    throw new Error('policy: a version 6 body must hold reads or resets (version 6 exists only for them): write the lowest version that holds the lists');
  }
  if (hasReads && hasResets) {
    throw new Error('policy: a policy cannot hold reads and resets together: a reset replaces a store that cannot be read, so it names no retained restriction (sign the reset, then read and sign again)');
  }
  if (hasReads) {
    const reads = r.reads;
    if (typeof reads !== 'object' || reads === null || Array.isArray(reads)) {
      throw new Error('policy: reads must be an object { ids, digest } (omit the field when no restriction was read)');
    }
    for (const key of Object.keys(reads)) if (key !== 'ids' && key !== 'digest') {
      throw new Error(`policy: unknown field "${key}" in reads`);
    }
    const { ids, digest } = reads as { ids?: unknown; digest?: unknown };
    if (!Array.isArray(ids)) {
      throw new Error('policy: reads.ids must be a list of op ids');
    }
    if (ids.length === 0) {
      throw new Error('policy: reads.ids is empty: omit reads when no restriction was read (a body without reads is written at its lowest version)');
    }
    if (ids.length > MAX_READ_IDS) {
      throw new Error(`policy: reads names ${ids.length} op ids, the limit is ${MAX_READ_IDS}: name fewer (the others stay retained and a later policy reads them)`);
    }
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (typeof id !== 'string' || !OP_ID_PATTERN.test(id)) {
        throw new Error(`policy: reads.ids[${i}] must be an op id of 22 characters (A-Z a-z 0-9 _ -)`);
      }
      if (i > 0 && (ids[i - 1] as string) >= id) {
        throw new Error('policy: reads.ids must be sorted and unique (the digest is computed over that order)');
      }
    }
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      throw new Error('policy: reads.digest must be 64 lowercase hex characters (sha256)');
    }
  }
  if (hasResets && (typeof r.resets !== 'string' || !OP_ID_PATTERN.test(r.resets))) {
    throw new Error('policy: resets must be a 22 character token (as given by `policy-read` on a damaged store)');
  }
}
/** The whole body as JSON: the default cap (500 entries) of up to 1000 characters is about 500 KiB; the sealed 64 KiB document is the tighter bound in practice. */
const MAX_BODY_CHARS = 512 * 1024;

/** `maxEntriesPerList` (body version 7): copy of machine-core assertMaxEntries, message for message. Returns the cap of the body. */
function assertMaxEntries(r: Record<string, unknown>, bodyVersion: number): number {
  const has = 'maxEntriesPerList' in r;
  if (has && bodyVersion < 7) {
    throw new Error(`policy: maxEntriesPerList needs body version 7 but the body is version ${bodyVersion}: write the policy at version 7 (an older build refuses it by name, never ignores it)`);
  }
  if (!has) {
    if (bodyVersion === 7) {
      throw new Error('policy: a version 7 body must hold maxEntriesPerList (version 7 exists only for it): write the lowest version that holds the lists, or add the cap');
    }
    return POLICY_DEFAULT_MAX_ENTRIES_PER_LIST;
  }
  const value = r.maxEntriesPerList;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < POLICY_MIN_READ_CAP || value > POLICY_HARD_MAX_ENTRIES_PER_LIST) {
    throw new Error(`policy: maxEntriesPerList must be a whole number from ${POLICY_MIN_READ_CAP} to ${POLICY_HARD_MAX_ENTRIES_PER_LIST} (got ${JSON.stringify(value)}): omit the field for the default of ${POLICY_DEFAULT_MAX_ENTRIES_PER_LIST}`);
  }
  return value;
}

export interface PolicyReadOptions {
  /** The highest body version the reader knows (default POLICY_MAX_VERSION). A lower value simulates an older build. */
  readsUpTo?: number;
}

export function assertPolicyBody(value: unknown, options: PolicyReadOptions = {}): asserts value is PolicyBody {
  const readsUpTo = options.readsUpTo ?? POLICY_MAX_VERSION;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('policy: the body must be an object');
  }
  const size = JSON.stringify(value).length;
  if (size > MAX_BODY_CHARS) {
    throw new Error(`policy: the body is ${size} characters, above the limit of ${MAX_BODY_CHARS} characters (512 KiB): remove entries or peer lists`);
  }
  const r = value as Record<string, unknown>;
  const fields = ['v', 'target', 'version', 'baseVersion', 'adminKeyId', 'issuedAt', 'notBefore', 'notAfter', 'defaults', 'peers'];
  // A reader older than the deny list does not know the field: it refuses the whole document (nothing changes, its previous list stays in force).
  const known = [...fields, ...(readsUpTo >= 4 ? ['deny'] : []), ...(readsUpTo >= 5 ? ['aliases'] : []), ...(readsUpTo >= 6 ? ['reads', 'resets'] : []), ...(readsUpTo >= 7 ? ['maxEntriesPerList'] : [])];
  for (const key of Object.keys(r)) {
    if (!known.includes(key)) {
      throw new Error(`policy: unknown field "${key}"`);
    }
  }
  for (const key of fields) {
    if (!(key in r)) {
      throw new Error(`policy: missing field "${key}"`);
    }
  }
  if (r.v !== 1 && r.v !== 2 && r.v !== 3 && r.v !== 4 && r.v !== 5 && r.v !== 6 && r.v !== 7) {
    throw new Error(`policy: unsupported version ${String(r.v)} (this build reads versions 1 to ${readsUpTo}): ${UPDATE_HINT}`);
  }
  if (r.v > readsUpTo) {
    throw new Error(`policy: unsupported version ${String(r.v)} (this reader knows versions 1 to ${readsUpTo}): ${UPDATE_HINT}, then apply the policy again`);
  }
  const bodyVersion = r.v;
  let aliases: CommandAlias[] = [];
  if ('aliases' in r) {
    const problem = aliasTableProblem(r.aliases);
    if (problem !== undefined) {
      throw new Error(`policy: ${problem}`);
    }
    if (bodyVersion < 5) {
      throw new Error(`policy: aliases need body version 5 but the body is version ${bodyVersion}: write the policy at version 5 (a command alias is never read by an older build: it would take <@name> literally)`);
    }
    aliases = r.aliases as CommandAlias[];
  } else if (bodyVersion === 5) {
    throw new Error('policy: a version 5 body must hold aliases (version 5 exists only for them): write the lowest version that holds the lists, or add the aliases');
  }
  assertReadsAndResets(r, bodyVersion);
  const cap = assertMaxEntries(r, bodyVersion);
  if ('deny' in r) {
    assertDeny(r.deny, bodyVersion, aliases);
    if (bodyVersion < 4) {
      throw new Error(`policy: deny needs body version 4 but the body is version ${bodyVersion}: write the policy at version 4 (a block is never read by an older build)`);
    }
  } else if (bodyVersion === 4) {
    throw new Error('policy: a version 4 body must hold a deny list (version 4 exists only for it): write the lowest version that holds the lists, or add the blocks');
  }
  if (typeof r.target !== 'string' || !UUID_V4.test(r.target)) {
    throw new Error('policy: target must be a lowercase version 4 UUID');
  }
  if (typeof r.version !== 'number' || !Number.isSafeInteger(r.version) || r.version < 1) {
    throw new Error('policy: version must be a positive integer');
  }
  if (typeof r.baseVersion !== 'number' || !Number.isSafeInteger(r.baseVersion) || r.baseVersion < 0) {
    throw new Error('policy: baseVersion must be a non-negative integer');
  }
  if (r.version !== r.baseVersion + 1) {
    throw new Error('policy: version must be baseVersion + 1');
  }
  if (typeof r.adminKeyId !== 'string' || !KEY_ID.test(r.adminKeyId)) {
    throw new Error('policy: adminKeyId must be 32 lowercase hex characters');
  }
  for (const key of ['issuedAt', 'notBefore', 'notAfter']) {
    if (!posInt(r[key])) {
      throw new Error(`policy: ${key} must be epoch seconds`);
    }
  }
  if ((r.notAfter as number) <= (r.notBefore as number)) {
    throw new Error('policy: notAfter must be after notBefore');
  }
  assertEntries(r.defaults, 'defaults', bodyVersion, aliases, cap);
  if (typeof r.peers !== 'object' || r.peers === null || Array.isArray(r.peers)) {
    throw new Error('policy: peers must be an object keyed by peer UUID');
  }
  const peerLists = Object.entries(r.peers);
  if (peerLists.length > MAX_PEERS) {
    throw new Error(`policy: more than ${MAX_PEERS} peers`);
  }
  for (const [id, list] of peerLists) {
    if (!UUID_V4.test(id)) {
      throw new Error(`policy: peer key "${id}" is not a lowercase version 4 UUID`);
    }
    assertEntries(list, `peers.${id}`, bodyVersion, aliases, cap);
  }
}

/** The longest admission window of a whole policy: 30 days (copy of machine-core `POLICY_MAX_WINDOW_SECONDS`; a test proves they are equal). */
export const POLICY_MAX_WINDOW_SECONDS = 30 * 86_400;

/** Copy of machine-core `assertPolicyWindow`: checked where a policy is signed, not in `assertPolicyBody` (a policy installed before the cap stays readable). */
export function assertPolicyWindow(body: { issuedAt: number; notBefore: number; notAfter: number }): void {
  const window = body.notAfter - Math.min(body.issuedAt, body.notBefore);
  if (window > POLICY_MAX_WINDOW_SECONDS) {
    throw new Error(`policy: the window is ${Math.ceil(window / 86_400)} days, the maximum is 30 days (a longer window would keep an old write alive): sign it again with a window of at most 30 days`);
  }
}

export async function signPolicy(body: PolicyBody, adminPrivateKey: AdminSigner): Promise<SignedPolicy> {
  assertPolicyBody(body);
  assertPolicyWindow(body);
  return signBody(POLICY_DOMAIN, body as unknown as Json, adminPrivateKey) as unknown as Promise<SignedPolicy>;
}

// ---- documents distributed through the relay

/** The id of a document: the first 16 bytes of the SHA-256 of a stable string, base64url (22 characters). Same string, same id. */
export async function documentId(stableString: string): Promise<string> {
  return encodeBase64url((await sha256(new TextEncoder().encode(stableString))).subarray(0, 16));
}

/** The purpose a pair secret of a `peer` document is sealed for: the admin machine (sender), the addressee and the peer it is about. */
export function pairSecretDocumentContext(adminUuid: string | null, to: string, peerUuid: string): string {
  return `pair-secret:${adminUuid ?? 'none'}:${to}:${peerUuid}`;
}

function assertKeys(o: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.keys(o)) if (!allowed.includes(key)) {
    throw new Error(`${where}: unknown field "${key}"`);
  }
  for (const key of allowed) if (!(key in o)) {
    throw new Error(`${where}: missing field "${key}"`);
  }
}

function isCanonicalBase64url(text: string, expectedBytes?: number): boolean {
  try {
    const bytes = decodeBase64urlAny(text, 'value');
    return expectedBytes === undefined || bytes.length === expectedBytes;
  } catch {
    return false;
  }
}

function assertId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !ID_PATTERN.test(id) || !isCanonicalBase64url(id, 16)) {
    throw new Error('document: id must be 22 characters of unpadded base64url (16 bytes), made by documentId()');
  }
}

/** The purpose the payload of a document is sealed for: the envelope version, the type, the addressee and the id. Equal to machine-core `documentSealContext`. */
export function documentSealContext(kind: string, to: string, id: string): string {
  return `document-payload:v2:${kind}:${to}:${id}`;
}

/** Shape of the body, payload excluded. Throws an Error naming the first problem. */
export function assertEnvelope(body: unknown): void {
  if (!isObject(body)) {
    throw new Error('document: the body must be an object');
  }
  assertKeys(body, ['v', 'kind', 'to', 'id', 'issuedAt', 'expiresAt', 'payload'], 'document');
  if (body.v !== 2) {
    throw new Error(`document: unsupported envelope version ${String(body.v)} (this build reads version 2, sealed payloads): update machine on this machine, or on the admin machine if it is the older one (\`machine cli update\`)`);
  }
  if (typeof body.kind !== 'string' || !(DOCUMENT_KINDS as readonly string[]).includes(body.kind)) {
    throw new Error(`document: kind must be one of ${DOCUMENT_KINDS.join(', ')} (got ${JSON.stringify(body.kind)}): update machine if the sender is newer`);
  }
  if (typeof body.to !== 'string' || !UUID_V4.test(body.to)) {
    throw new Error('document: to must be a lowercase version 4 UUID');
  }
  assertId(body.id);
  if (!isEpoch(body.issuedAt)) {
    throw new Error('document: issuedAt must be epoch seconds');
  }
  if (!isEpoch(body.expiresAt) || body.expiresAt <= body.issuedAt) {
    throw new Error('document: expiresAt must be epoch seconds after issuedAt');
  }
  if (body.expiresAt - body.issuedAt > DOCUMENT_RETENTION_SECONDS) {
    throw new Error('document: it must not live longer than the 30 days the relay keeps a document');
  }
}

function assertPeerPayload(payload: unknown): void {
  if (!isObject(payload)) {
    throw new Error('document: the payload of a peer document must be an object');
  }
  assertKeys(payload, ['registration', 'sealedPairSecret', 'adminUuid'], 'document peer payload');
  if (!isObject(payload.registration) || !isObject(payload.registration.body) || typeof payload.registration.signature !== 'string') {
    throw new Error('document peer payload: registration must be a signed registration');
  }
  const sealed = payload.sealedPairSecret;
  if (typeof sealed !== 'string' || sealed.length === 0 || !isCanonicalBase64url(sealed)) {
    throw new Error('document peer payload: sealedPairSecret must be unpadded base64url text');
  }
  if (payload.adminUuid !== null && (typeof payload.adminUuid !== 'string' || !UUID_V4.test(payload.adminUuid))) {
    throw new Error('document peer payload: adminUuid must be a lowercase UUID, or null when the admin machine has no identity');
  }
}

function assertSignedPayload(payload: unknown, kind: 'policy' | 'revocation' | 'notice-recipients' | 'aliases'): Record<string, unknown> {
  if (!isObject(payload)) {
    throw new Error(`document: the payload of a ${kind} document must be an object`);
  }
  assertKeys(payload, ['body', 'signature'], `document ${kind} payload`);
  if (!isObject(payload.body) || typeof payload.signature !== 'string') {
    throw new Error(`document ${kind} payload: expected a signed ${kind} ({ body, signature })`);
  }
  return payload.body;
}

function assertSelfRegistrationPayload(payload: unknown): void {
  if (!isObject(payload)) {
    throw new Error('document: the payload of a self-registration document must be an object');
  }
  assertKeys(payload, ['registration'], 'document self-registration payload');
  if (!isObject(payload.registration) || !isObject(payload.registration.body) || typeof payload.registration.signature !== 'string') {
    throw new Error('document self-registration payload: registration must be a signed registration');
  }
}

function assertPayloadShape(kind: string, payload: unknown): void {
  if (kind === 'peer') {
    assertPeerPayload(payload);
  } else if (kind === 'policy') {
    assertPolicyBody(assertSignedPayload(payload, 'policy'));
  } else if (kind === 'self-registration') {
    assertSelfRegistrationPayload(payload);
  } else if (kind === 'aliases') {
    assertAliasesBody(assertSignedPayload(payload, 'aliases'));
  } else if (kind === 'admin-key-copy') {
    // The kind exists so that the two builders agree on the list of kinds; the page never builds one (the encrypted key file is sent by the CLI of the machine that holds it).
    throw new Error('document: the browser does not build admin-key-copy documents: they are built by `machine admin share-key` on a machine that holds the encrypted admin key (decision 177)');
  } else if (kind === 'message-rights') {
    // Same: the manifest is signed on the admin machine by `machine admin message-rights`, which sends it (distributed-mode.md step 6); a loud refusal, never a silent fallback.
    throw new Error('document: the browser does not build message-rights documents: they are signed and sent by `machine admin message-rights allow|remove|set` on the admin machine');
  } else if (kind === 'policy-op') {
    // Same as above: the kind exists so that the two builders agree on the list; the op builders of the page are package 6 (a loud refusal, never a silent fallback).
    throw new Error('document: the browser does not build policy-op documents yet: send the restriction as a whole policy (remove the entry or add the block in a policy built on a fresh read of the target)');
  } else {
    assertSignedPayload(payload, kind === 'notice-recipients' ? 'notice-recipients' : 'revocation');
  }
}

/**
 * The inbox document of a policy signed by the page, sealed to the target (decision 78). Same rule as `distributePolicy` of machine-cli: the id comes
 * from the policy (`v2:` keeps it apart from the id of an older, clear document), it lives until the policy can no longer be applied (at most the 30 days
 * the relay keeps it). `now` only refuses an already expired one. `recipientIdentityPublicKey` is the key of the target from the registration the admin signed.
 */
export async function sealedPolicyDocument(signed: SignedPolicy, now: number, adminPrivateKey: AdminSigner, recipientIdentityPublicKey: string): Promise<SignedDocument> {
  const to = signed.body.target;
  const issuedAt = signed.body.issuedAt;
  const expiresAt = Math.min(issuedAt + DOCUMENT_RETENTION_SECONDS, signed.body.notAfter);
  if (expiresAt <= now) {
    throw new Error(`the policy could be applied until ${new Date(signed.body.notAfter * 1000).toISOString()}, which has passed: sign it again`);
  }
  return buildDocument(
    { kind: 'policy', to, id: await documentId(`v2:policy:${to}:${signed.body.version}:${signed.signature}`), issuedAt, expiresAt, payload: signed as never, recipientIdentityPublicKey },
    adminPrivateKey,
  );
}

/** The entries of the allow lists of a policy payload (the default list and every own list), or undefined when the payload is not a policy. */
function policyEntryCount(input: { kind: string; payload: unknown }): number | undefined {
  if (input.kind !== 'policy') {
    return undefined;
  }
  const body = (input.payload as { body?: { defaults?: unknown; peers?: unknown } } | undefined)?.body;
  if (!Array.isArray(body?.defaults)) {
    return undefined;
  }
  const own = typeof body?.peers === 'object' && body.peers !== null ? Object.values(body.peers as Record<string, unknown>) : [];
  return body.defaults.length + own.reduce<number>((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);
}

/** The refusal of a document over the relay limit. A policy says what is left and the fix (expired entries were already dropped when the body was built). */
function tooLargeMessage(input: { id: string; kind: string; payload: unknown }, size: number): string {
  const entries = policyEntryCount(input);
  if (entries !== undefined) {
    return `the policy has ${entries} entries (${size} bytes sealed, limit ${MAX_DOCUMENT_BYTES}): remove entries you no longer need on the Allowed page (or machine admin allow <machine> --remove --index <n>)`;
  }
  return `document ${input.id} is too large: ${size} bytes once sealed (the sealed form is a third bigger than the clear one), the relay accepts at most ${MAX_DOCUMENT_BYTES} bytes (64 KiB). A revocation list this big must be split or reduced`;
}

/**
 * Admin side: validate the real payload, seal it to the addressee and sign the envelope. Refuses to sign what no machine would accept
 * (shape, lifetime, relay size limit). There is no plaintext mode: an input without the key of the addressee is an error.
 */
export async function buildDocument(input: DocumentInput, adminPrivateKey: AdminSigner): Promise<SignedDocument> {
  if (typeof input.recipientIdentityPublicKey !== 'string' || input.recipientIdentityPublicKey.length === 0) {
    throw new Error(
      'document: recipientIdentityPublicKey is required: every document is sealed to the identity key of its addressee because the relay must not read it, and there is no plaintext mode. Take the key from the registration of the addressee that this machine signed',
    );
  }
  assertEnvelope({ v: 2, kind: input.kind, to: input.to, id: input.id, issuedAt: input.issuedAt, expiresAt: input.expiresAt, payload: {} });
  assertPayloadShape(input.kind, input.payload);
  const sealed = await sealTo(input.recipientIdentityPublicKey, new TextEncoder().encode(canonicalize(input.payload as Json)), documentSealContext(input.kind, input.to, input.id));
  const body: DocumentBody = { v: 2, kind: input.kind, to: input.to, id: input.id, issuedAt: input.issuedAt, expiresAt: input.expiresAt, payload: { sealed } };
  const signed = (await signBody(DOCUMENT_DOMAIN_V2, body as unknown as Json, adminPrivateKey)) as unknown as SignedDocument;
  const size = new TextEncoder().encode(JSON.stringify(signed)).length;
  if (size > MAX_DOCUMENT_BYTES) {
    throw new Error(
      tooLargeMessage(input, size),
    );
  }
  return signed;
}
