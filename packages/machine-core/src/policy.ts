import { createHash } from 'node:crypto';
import { actorNameProblem } from './actorDefinition.js';
import type { Json } from './canonical.js';
import { aliasTableProblem, expandAliases, hasAliasMarker, type CommandAlias } from './commandAlias.js';
import { NOT_YET_VALID_LEEWAY_SECONDS, TIME_SYNC_FIX, formatDuration } from './clockSkew.js';
import { InputDeclarationError, assertInputDeclaration, type InputDeclaration } from './inputDeclaration.js';
import { INVALID_ADMIN_KEY_MESSAGE, tryKeyId } from './keys.js';
import { MAX_DOCUMENT_BYTES } from './document.js';
import { signDocument, verifyDocument } from './signed.js';
import { canonicalEntry, looksLikePlaceholder, matchTemplate, parseTemplate, type Template } from './template.js';
import { TemplateError, type Platform } from './typedParams.js';
import { getErrorMessage } from './errors.js';
import { isRecord } from './isRecord.js';

export const POLICY_DOMAIN = 'machine/policy/v1';
/**
 * Policy mode `local` (hard rule 4 as amended): a policy signed by the policy key of the machine itself. A DISTINCT domain string, so that a
 * signature made for one mode never verifies in the other, even with the same private key (the signed bytes begin with the domain).
 */
export const LOCAL_POLICY_DOMAIN = 'machine/policy-local/v1';

/** Who manages the allow list of a machine: `admin` (delegation, the default) or `local` (the machine itself, with its own policy key). */
export type PolicyMode = 'admin' | 'local';
export const POLICY_MODES: readonly PolicyMode[] = ['admin', 'local'];

const domainOf = (mode: PolicyMode): string => (mode === 'local' ? LOCAL_POLICY_DOMAIN : POLICY_DOMAIN);

/** The exact refusal shown, audited and returned when an admin-signed policy reaches a machine that manages its own list. */
export const MANAGED_LOCALLY_MESSAGE = 'this machine manages its own allow list (machine policy delegate to give it back to the admin)';

export const SHELLS = ['cmd', 'ps', 'bash', 'sh'] as const;
export type Shell = (typeof SHELLS)[number];

export interface Limits {
  /** Maximum number of accepted calls over the life of the entry. */
  maxCalls?: number;
  /** Epoch seconds; a call after this instant is refused. */
  expiresAt?: number;
  /**
   * How many times the owner renewed this entry (hold-for-approval.md, "Renewal"): written by the Allow of a renewal, never by a first allow. It is part of the
   * key of the call counter, so a renewal with the SAME limits still starts the counter again. Needs a version 2 body (an older reader refuses it by name).
   */
  renewals?: number;
}

/** One exact command: the shell and the full command line, compared byte for byte (decision 13). */
export interface ExactEntry {
  shell: Shell;
  command: string;
  template?: never;
  limits?: Limits;
  /** The payload this command accepts on stdin (policy version 3, stdin-input.md). Absent: no input is accepted, stdin is closed as before. */
  input?: InputDeclaration;
  /** The entry allows a MESSAGE to this actor (MACH-331), never a command run in a shell. Absent: a command, never a message. */
  actor?: string;
}

/** A typed entry (policy version 2): fixed words and `<label:type>` placeholders, see typed-parameters.md. */
export interface TypedEntry {
  shell: Shell;
  template: string;
  command?: never;
  limits?: Limits;
  input?: InputDeclaration;
  actor?: string;
}

export type PolicyEntry = ExactEntry | TypedEntry;

/** The text of an entry as written and signed: the command of an exact entry, the template of a typed one. */
export const entryText = (entry: PolicyEntry): string => (entry.template !== undefined ? entry.template : (entry.command as string));
export const isTyped = (entry: PolicyEntry): entry is TypedEntry => entry.template !== undefined;
/** True when a list holds a typed entry (such a policy needs body version 2). */
export const hasTypedEntry = (lists: PolicyEntry[][]): boolean => lists.some((list) => list.some(isTyped));

/** True when a list holds an entry that declares an input (such a policy needs body version 3). */
export const hasInputEntry = (lists: PolicyEntry[][]): boolean => lists.some((list) => list.some((e) => e.input !== undefined));
/** True when a list holds a renewed entry (limits.renewals: body version 2). */
const hasRenewedEntry = (lists: PolicyEntry[][]): boolean => lists.some((list) => list.some((e) => e.limits?.renewals !== undefined));

/** At most this many entries in the deny list (deny-list.md, DL-13). */
export const MAX_DENY_ENTRIES = 50;
/** A deny reason: printable ASCII, 1 to this many characters. */
export const MAX_DENY_REASON = 120;

/** An exact blocked command: same forms as an allow entry, NO limits (a clock must not lift a block) and NO input (the payload is never read for a block). */
export interface DenyExact {
  shell: Shell;
  command: string;
  template?: never;
  /** Why it is blocked: admin text, printable ASCII, 1 to MAX_DENY_REASON characters, no secret by contract (the caller reads it). */
  reason?: string;
}
/** A typed blocked command (fixed words and `<label:type>` placeholders), matched by the same whitelist as an allow entry. */
export interface DenyTyped {
  shell: Shell;
  template: string;
  command?: never;
  reason?: string;
}
export type DenyEntry = DenyExact | DenyTyped;

/**
 * What a whole policy says about the retained restriction ops of its target (policy-deltas-candidate.md 2.3): the ids it folded and ONE aggregate digest over
 * the retained ones it names. Body version 6 only.
 */
export interface PolicyReads {
  /** Op ids, sorted, unique, at least one. */
  ids: string[];
  /** sha256 (hex) over the sorted `id:opDigest` pairs of the RETAINED ops named (covered ids are skipped). */
  digest: string;
}

/** The most op ids one policy names (partial reads: the others stay retained on top). 256 ids are about 7 KiB sealed. */
export const MAX_READ_IDS = 512;
/** An op id and a reset token: 128 random bits, 22 base64url characters. */
export const OP_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * The lowest body version that can hold these lists: 1 exact entries only, 2 a typed entry or a renewal, 3 an input declaration, 4 a non-empty deny list,
 * 5 a non-empty table of command aliases, 6 reads or resets (version 6 exists only for them), 7 a per-list cap above the default (version 7 exists only for it).
 * Older targets keep reading what they can.
 */
export function policyBodyVersion(lists: PolicyEntry[][], deny?: readonly DenyEntry[], aliases?: readonly CommandAlias[], extras: { reads?: unknown; resets?: unknown; maxEntriesPerList?: unknown } = {}): 1 | 2 | 3 | 4 | 5 | 6 | 7 {
  // Version 7 exists only for the cap and is the highest: a body that holds it is a superset of every lower feature (each check below tests `version >= n`).
  if (extras.maxEntriesPerList !== undefined) {
    return 7;
  }
  if (extras.reads !== undefined || extras.resets !== undefined) {
    return 6;
  }
  if (aliases !== undefined && aliases.length > 0) {
    return 5;
  }
  if (deny !== undefined && deny.length > 0) {
    return 4;
  }
  if (hasInputEntry(lists)) {
    return 3;
  }
  return hasTypedEntry(lists) || hasRenewedEntry(lists) ? 2 : 1;
}

/** The highest policy body version this build reads. */
export const POLICY_MAX_VERSION = 7;
export const UPDATE_HINT = 'run `machine cli update` on this machine';

export type { CommandAlias } from './commandAlias.js';

export interface PolicyBody {
  v: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** UUID of the ONE machine this policy is written for. */
  target: string;
  version: number;
  /** The version this document was edited from; the target applies it only if this equals its current version. */
  baseVersion: number;
  adminKeyId: string;
  issuedAt: number;
  /** Window in which the document may be APPLIED (not how long its entries live: see limits.expiresAt). */
  notBefore: number;
  notAfter: number;
  defaults: PolicyEntry[];
  /** Per-peer lists, keyed by peer UUID; a listed peer uses ONLY its own list. */
  peers: Record<string, PolicyEntry[]>;
  /**
   * Version 4 only, omitted when empty: the commands that are refused at once, machine-wide, before any allow entry is looked at (deny-list.md). It wins over
   * the default list and over every own list of a peer.
   */
  deny?: DenyEntry[];
  /**
   * Version 5 only, omitted when empty: the command aliases of this TARGET machine (command-aliases.md), `[{ name, text }]` sorted by name. An entry, a deny entry
   * or a request names one as a whole token `<@name>`; the text comes only from here, signed with the rest of the body, never from a request.
   */
  aliases?: CommandAlias[];
  /** Version 6 only: the retained restriction ops this policy folded (2.3). A policy built without a fetch has none. */
  reads?: PolicyReads;
  /** Version 6 only: the reset token (bound to the digest of the damaged store file) this policy answers (2.3). Never together with `reads`. */
  resets?: string;
  /**
   * Version 7 only, omitted when the default (500) applies: the most entries ONE list of this policy may hold (D-257-1). It travels with the signed body so that
   * every machine judges a list by the same number; an older build refuses the whole document by name and keeps its previous list.
   */
  maxEntriesPerList?: number;
}

/** The most entries one list of a policy holds when the body does not say otherwise. */
export const POLICY_DEFAULT_MAX_ENTRIES_PER_LIST = 500;
/**
 * The lowest explicit `maxEntriesPerList` a policy is READ with. The default was 200 before it became 500, so signed policies with an explicit 201 to 500 stay valid
 * (their own cap applies); a NEW cap must be above the default (`maxEntriesCapProblem`).
 */
export const POLICY_MIN_READ_CAP = 201;
/**
 * The highest value of `maxEntriesPerList`. The real ceiling is the sealed document (64 KiB, `MAX_DOCUMENT_BYTES`): the shortest possible entry is about 40 bytes
 * sealed, so 1000 of them (about 40 KiB) always fit, and a list of longer entries reaches the document ceiling first (said when the policy is sized).
 */
export const POLICY_HARD_MAX_ENTRIES_PER_LIST = 1000;

/** The cap of a policy: its field, else the default. */
export const entryCapOf = (body: { maxEntriesPerList?: number | undefined }): number => body.maxEntriesPerList ?? POLICY_DEFAULT_MAX_ENTRIES_PER_LIST;

/** The sealed size of the shortest valid entry as it sits in a list (`{"command":"x","shell":"sh"},` is 29 characters, a third bigger once sealed, rounded up). */
const SHORTEST_ENTRY_SEALED_BYTES = 40;

/**
 * Why `value` cannot be the cap of a list, or undefined. The rule: a whole number from 501 (500 is the default: it is written by OMITTING the field) to
 * POLICY_HARD_MAX_ENTRIES_PER_LIST, and a ceiling whose shortest possible entries (about 40 bytes sealed each) could not fit one sealed document is refused with the
 * largest value that does. `documentBytes` is the document limit (default 64 KiB; a parameter so the rule is testable).
 */
export function maxEntriesCapProblem(value: unknown, documentBytes: number = MAX_DOCUMENT_BYTES): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    return `the cap must be a whole number from ${POLICY_DEFAULT_MAX_ENTRIES_PER_LIST + 1} to ${POLICY_HARD_MAX_ENTRIES_PER_LIST} (got ${String(value)})`;
  }
  if (value <= POLICY_DEFAULT_MAX_ENTRIES_PER_LIST) {
    return `${value} is not above the default: ${POLICY_DEFAULT_MAX_ENTRIES_PER_LIST} is the default and needs no setting; the cap is a whole number from ${POLICY_DEFAULT_MAX_ENTRIES_PER_LIST + 1} to ${POLICY_HARD_MAX_ENTRIES_PER_LIST}`;
  }
  if (value > POLICY_HARD_MAX_ENTRIES_PER_LIST) {
    return `a list holds at most ${POLICY_HARD_MAX_ENTRIES_PER_LIST} entries whatever the setting (got ${value}): one sealed policy document is limited to 64 KiB, so a larger list could not be sent`;
  }
  const fits = Math.floor(documentBytes / SHORTEST_ENTRY_SEALED_BYTES);
  if (value > fits) {
    return `a list of ${value} entries could not fit one sealed policy document (${documentBytes / 1024} KiB): at most ${fits} entries of the shortest form fit, so use a cap of ${fits} or less`;
  }
  return undefined;
}

export interface SignedPolicy {
  body: PolicyBody;
  signature: string;
}

export type PolicyFailure = 'malformed' | 'invalid-admin-key' | 'wrong-admin-key' | 'wrong-mode' | 'bad-signature' | 'wrong-target' | 'not-yet-valid' | 'expired' | 'stale-base' | 'rollback';
export type PolicyResult = { ok: true; body: PolicyBody } | { ok: false; reason: PolicyFailure; message: string };

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEY_ID = /^[0-9a-f]{32}$/;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const MAX_COMMAND = 2048;
const MAX_PEERS = 64;
/** The whole body as JSON: the default cap (500 entries) of up to 1000 characters is about 500 KiB; the sealed 64 KiB document is the tighter bound in practice. */
const MAX_BODY_CHARS = 512 * 1024;

function posInt(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
}

/** Why a command text cannot be allowed or launched, or undefined when it is acceptable. One rule for policy and launcher. */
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
 * duplicate is. One reader for the allow lists and the deny list, so the two cannot disagree on what a text means.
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
      parsed = parseTemplate(line.text, entry.shell as Shell);
    } catch (e) {
      if (e instanceof TemplateError) {
        throw new Error(`policy: ${where} template "${text}" is refused: ${e.detail}${line.uses.length === 0 ? '' : `; the entry reads "${line.text}" after expanding ${line.uses.map((n) => `<@${n}>`).join(', ')}`}`);
      }
      throw e;
    }
    return { canonical: canonicalEntry(entry.shell as Shell, { kind: 'typed', template: parsed }), shown: text };
  }
  assertCommand(entry.command, where);
  const line = expandedLine(entry.command, where, version, aliases);
  // An exact entry that looks like a placeholder would be read differently by a reader that knows typed entries.
  if (looksLikePlaceholder(line.text)) {
    throw new Error(`policy: ${where} exact command "${entry.command}" holds a <label:type> placeholder${line.uses.length === 0 ? '' : ` (after expanding ${line.uses.map((n) => `<@${n}>`).join(', ')}: "${line.text}")`}: write it as a typed entry (policy version 2) or remove the angle brackets`);
  }
  return { canonical: canonicalEntry(entry.shell as Shell, { kind: 'exact', command: line.text }), shown: entry.command };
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

function assertDeny(list: unknown, version: number, aliases: readonly CommandAlias[]): asserts list is DenyEntry[] {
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
  for (const entry of list as unknown[]) {
    if (!isRecord(entry)) {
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
    if (!SHELLS.includes(entry.shell as Shell)) {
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

export function assertEntries(list: unknown, where: string, version: number, aliases: readonly CommandAlias[], cap: number = POLICY_DEFAULT_MAX_ENTRIES_PER_LIST): asserts list is PolicyEntry[] {
  if (!Array.isArray(list)) {
    throw new Error(`policy: ${where} must be a list`);
  }
  if (list.length > cap) {
    const raise = cap < POLICY_HARD_MAX_ENTRIES_PER_LIST ? ` (raise it with machine admin allow <machine> --max-entries <n>, up to ${POLICY_HARD_MAX_ENTRIES_PER_LIST})` : '';
    throw new Error(`policy: ${where} has ${list.length} entries, the cap of this policy is ${cap}${raise}: remove entries (machine admin allow <machine> --remove --index <n>,<n>)`);
  }
  const seen = new Set<string>();
  for (const entry of list as unknown[]) {
    if (!isRecord(entry)) {
      throw new Error(`policy: every entry of ${where} must be an object`);
    }
    for (const key of Object.keys(entry)) {
      if (!['shell', 'command', 'template', 'limits', 'input', 'actor'].includes(key)) {
        throw new Error(`policy: unknown field "${key}" in an entry of ${where}`);
      }
    }
    if (!SHELLS.includes(entry.shell as Shell)) {
      throw new Error(`policy: shell must be one of ${SHELLS.join(', ')} (got ${String(entry.shell)})`);
    }
    if ('actor' in entry) {
      const problem = actorNameProblem(entry.actor);
      if (problem !== undefined) {
        throw new Error(`policy: an entry of ${where}: ${problem}`);
      }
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
      const limits: unknown = entry.limits;
      if (!isRecord(limits)) {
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

/** `reads` and `resets` (body version 6, policy-deltas-candidate.md 2.3): strict, and version 6 exists only for them. */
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

/** `maxEntriesPerList` (body version 7): strict, and version 7 exists only for it. Returns the cap of the body. */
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
  if (!isRecord(value)) {
    throw new Error('policy: the body must be an object');
  }
  const size = JSON.stringify(value).length;
  if (size > MAX_BODY_CHARS) {
    throw new Error(`policy: the body is ${size} characters, above the limit of ${MAX_BODY_CHARS} characters (512 KiB): remove entries or peer lists`);
  }
  const r = value;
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

/** Sign with the admin key (mode `admin`, the default) or with the local policy key of the target machine (mode `local`). */
export function signPolicy(body: PolicyBody, privateKeyPkcs8: Uint8Array, mode: PolicyMode = 'admin'): SignedPolicy {
  assertPolicyBody(body);
  assertPolicyWindow(body);
  return { body, signature: signDocument(domainOf(mode), body as unknown as Json, privateKeyPkcs8) };
}

/** True when `signed` carries a valid signature of `publicKey` in the domain of `mode`. */
export function verifyPolicySignature(signed: SignedPolicy, publicKey: string, mode: PolicyMode): boolean {
  return typeof signed.signature === 'string' && verifyDocument(domainOf(mode), signed.body as unknown as Json, publicKey, signed.signature);
}

export interface PolicyState {
  /** Version currently applied on this machine (0 when none). */
  version: number;
  /** Highest version ever applied, kept apart from the policy store so that a wipe or restore cannot lower it. */
  highestSeen: number;
}

export interface ApplyPolicyContext {
  /** The mode of THIS machine (default `admin`): it alone chooses the accepted signer and the signature domain. */
  mode?: PolicyMode;
  /** Mode `admin`: the pinned admin public key. */
  adminPublicKey: string;
  /** Mode `local`: the pinned public key of the local policy key. Absent in mode `local` is a failure, never a fallback to the admin key. */
  localPublicKey?: string;
  now: number;
  targetUuid: string;
}

/** The longest admission window of a whole policy (`notAfter` - `issuedAt`): 30 days, the same cap as the fold (`WINDOW_MAX_SECONDS`; the relay drops a document after 30 days). */
export const POLICY_MAX_WINDOW_SECONDS = 30 * 86_400;

/**
 * The window cap of a whole policy (convergent-policy-model.md section 6), checked where a policy is SIGNED and where it is APPLIED, not in `assertPolicyBody`: a policy
 * installed before the cap must stay readable. Throws with the cause and the fix.
 */
export function assertPolicyWindow(body: { issuedAt: number; notBefore: number; notAfter: number }): void {
  const window = body.notAfter - Math.min(body.issuedAt, body.notBefore);
  if (window > POLICY_MAX_WINDOW_SECONDS) {
    throw new Error(`policy: the window is ${Math.ceil(window / 86_400)} days, the maximum is 30 days (a longer window would keep an old write alive): sign it again with a window of at most 30 days`);
  }
}

/** Compare-and-set (decision 27): every refusal says what to do. */
export function applyPolicy(state: PolicyState, signed: SignedPolicy, ctx: ApplyPolicyContext): PolicyResult {
  try {
    if (typeof signed !== 'object' || signed === null || typeof signed.signature !== 'string') {
      throw new Error('policy: missing signature');
    }
    assertPolicyBody(signed.body);
    assertPolicyWindow(signed.body);
  } catch (e) {
    return { ok: false, reason: 'malformed', message: (e as Error).message };
  }
  const { body } = signed;
  const mode = ctx.mode ?? 'admin';
  const signerKey = mode === 'local' ? ctx.localPublicKey : ctx.adminPublicKey;
  const pinned = signerKey === undefined ? undefined : tryKeyId(signerKey);
  if (signerKey === undefined || pinned === undefined) {
    return {
      ok: false,
      reason: 'invalid-admin-key',
      message: mode === 'local' ? 'the local policy key of this machine is missing or invalid (policy-mode.json): restore it, or run `machine policy delegate` to give the allow list back to the admin' : INVALID_ADMIN_KEY_MESSAGE,
    };
  }
  if (body.adminKeyId !== pinned) {
    if (mode === 'local') {
      return { ok: false, reason: 'wrong-mode', message: MANAGED_LOCALLY_MESSAGE };
    }
    return {
      ok: false,
      reason: 'wrong-admin-key',
      message: `policy is certified by key ${body.adminKeyId}, but this machine pins admin key ${pinned}; if it was signed by the local policy key of a machine, this machine is in admin mode (\`machine policy local enable\` makes it manage its own list)`,
    };
  }
  if (!verifyDocument(domainOf(mode), body as unknown as Json, signerKey, signed.signature)) {
    return { ok: false, reason: 'bad-signature', message: `policy has an invalid signature; it was altered or not signed by the ${mode === 'local' ? 'local policy key of this machine' : 'admin key'}` };
  }
  if (body.target !== ctx.targetUuid) {
    return { ok: false, reason: 'wrong-target', message: `policy is written for machine ${body.target}, not for this machine (${ctx.targetUuid})` };
  }
  // Not-yet-valid side only: a clock a little behind the signing clock must not refuse a policy the admin just signed (decision 88).
  if (ctx.now + NOT_YET_VALID_LEEWAY_SECONDS < body.notBefore) {
    return {
      ok: false,
      reason: 'not-yet-valid',
      message: `policy can be applied from ${new Date(body.notBefore * 1000).toISOString()}, but this machine's clock reads ${new Date(ctx.now * 1000).toISOString()}, ${formatDuration(body.notBefore - ctx.now)} earlier (up to ${NOT_YET_VALID_LEEWAY_SECONDS} s is tolerated): fix the time sync of this machine or of the admin machine (${TIME_SYNC_FIX})`,
    };
  }
  if (ctx.now > body.notAfter) {
    return { ok: false, reason: 'expired', message: `policy could be applied until ${new Date(body.notAfter * 1000).toISOString()}; sign it again` };
  }
  if (body.baseVersion !== state.version) {
    return {
      ok: false,
      reason: 'stale-base',
      message: `policy changed, reload: this machine is at version ${state.version}, the document was edited from version ${body.baseVersion}`,
    };
  }
  if (body.version <= state.highestSeen) {
    return { ok: false, reason: 'rollback', message: `policy version ${body.version} is not newer than version ${state.highestSeen}, already applied once on this machine; a restored or replayed document is refused` };
  }
  return { ok: true, body };
}

export interface CommandRequest {
  shell: Shell;
  command: string;
  /** Set for a message to an actor: only the entries of that actor allow it (without it, only the entries without actor). */
  actor?: string;
}

/**
 * Key of the call counter: scope is "default" or the peer UUID whose own list holds the entry.
 * The limits are part of the key: when the admin changes them (a renewal) the counter starts again, and
 * while they stay the same the counter survives new policy versions.
 */
export function entryKey(scope: string, entry: { shell: Shell; command?: string; template?: string; limits?: Limits }): string {
  // The generation of a renewal joins the key only when there is one: the key of an entry that was never renewed is what it always was.
  const limits = `${entry.limits?.maxCalls ?? ''}\u0000${entry.limits?.expiresAt ?? ''}${entry.limits?.renewals === undefined ? '' : `\u0000${entry.limits.renewals}`}`;
  // An exact entry hashes as it always did (its counter survives the upgrade); a typed one hashes its template as signed.
  const text = entry.template !== undefined ? entry.template : entry.command;
  return `${scope}:${createHash('sha256').update(`${entry.shell}\u0000${text}\u0000${limits}`).digest('hex').slice(0, 32)}`;
}

/**
 * The entry an exhausted or expired refusal is about (hold-for-approval.md, "Renewal"): what the owner renews. LOCAL ONLY: it is written in the audit log and
 * shown to the owner, never sent to the caller (the caller learns nothing it did not already write, T-03).
 */
export interface Renewal {
  reason: 'expired' | 'exhausted';
  /** The text of the entry as signed: the command, or the template of a typed entry. The shell is the one of the request. */
  entry: string;
  typed: boolean;
  /** The entry is in the own list of the peer (the renewal edits that list), else in the default list. */
  own: boolean;
  maxCalls?: number;
  expiresAt?: number;
  /** Exhausted: the calls counted for the entry. */
  used?: number;
}

/** `entry used 1 of 1 call(s)` or `expired at 2026-11-22T10:00:00.000Z`: the words after `renew:` on every surface. */
export function renewalNote(renewal: Renewal): string {
  return renewal.reason === 'exhausted' ? `entry used ${renewal.used ?? renewal.maxCalls ?? 0} of ${renewal.maxCalls ?? 0} call(s)` : `expired at ${new Date((renewal.expiresAt ?? 0) * 1000).toISOString()}`;
}

export type Decision =
  | {
      allowed: true;
      entryKey: string;
      entry: PolicyEntry;
      /** The template of the typed entry that matched, as signed (absent for an exact entry): written in the audit log. */
      template?: string;
      /**
       * The line to RUN: the request after expansion of its command aliases (equal to the request when it holds none). The ONLY text a launcher may receive
       * (command-aliases.md section 4): the request as sent is never run.
       */
      command: string;
      /** The names of the command aliases the request used, once each, in order (absent when none). */
      aliases?: string[];
    }
  | {
      allowed: false;
      /**
       * The request matches an entry of the deny list (deny-list.md): refused at once, never held, no call counted. NOT a holdable reason: allowing it would not
       * run it, the block must be removed first (a signed change).
       */
      reason: 'deny-listed';
      message: string;
      /** The entry that blocked it: 1-based place in the deny list, its text as signed, whether it is typed, and the reason of the admin when there is one. */
      deny: DenyHit;
      // Fields of the other refusals, absent here: a reader that looks at them on any refusal keeps compiling (and sees undefined).
      allowedShells?: undefined;
      detail?: undefined;
      renewal?: undefined;
    }
  | {
      allowed: false;
      reason: 'invalid-request' | 'not-listed' | 'expired' | 'exhausted' | 'unknown-alias' | 'invalid-alias';
      message: string;
      /** `not-listed` only: the other shells under which the SAME command string is listed for this peer (the message says so). */
      allowedShells?: Shell[];
      /**
       * `not-listed`, `unknown-alias` and `invalid-alias`, LOCAL ONLY (audit log and `machine requests`, never sent to the caller): the closest typed entry, the token
       * and the rule that failed. It never holds the value.
       */
      detail?: string;
      /** `expired` and `exhausted` only, LOCAL ONLY: the entry whose renewal would allow the request. */
      renewal?: Renewal;
    };

/** The deny entry that matched a request. */
export interface DenyHit {
  /** 1-based place in `body.deny`, as the list is shown. */
  index: number;
  /** The text of the entry as signed: the command, or the template of a typed entry. */
  entry: string;
  typed: boolean;
  reason?: string;
}

/** The deny entry that matched, with its 1-based place in `body.deny`. */
export interface DenyMatch {
  index: number;
  entry: DenyEntry;
}

/** A command as written in a command line the user can paste: quoted when it holds spaces or quotes (the same rule as `machine run`). */
export const commandForHint = (command: string): string => (/[\s"'`]/.test(command) ? `"${command}"` : command);

/** The list that applies to `peerUuid`: its own list when it has one (it replaces the default), else the default list. */
export function effectiveList(body: PolicyBody, peerUuid: string): { entries: PolicyEntry[]; own: boolean } {
  const own = Object.hasOwn(body.peers, peerUuid);
  return { entries: own ? (body.peers[peerUuid] as PolicyEntry[]) : body.defaults, own };
}

const templateCache = new Map<string, Template>();
const TEMPLATE_CACHE_MAX = 2000;
const NO_ALIASES: readonly CommandAlias[] = [];
/** The end of the refusal of a request that names an alias this machine does not define, when nothing was held (a fresh request). A request that WAS held ends with another sentence (peerService). */
export const NOTHING_WAS_HELD = '. Nothing was held';
/** The fix of a refused message to an actor on `machine`: the whole set of the tool, signed from its manifest. */
export const batchAllowFix = (machine: string): string => `machine batch-allow ${machine} --manifest <the tool's manifest>`;

/**
 * The line an entry (allow or deny) stands for: its text with the command aliases expanded (the text itself when it holds none), or undefined when it cannot be
 * expanded (an alias that is not defined: a loaded policy was asserted, so this is a body built by hand; such an entry never matches, fail closed).
 */
export function entryExpansion(entry: { template?: string; command?: string }, aliases: readonly CommandAlias[] = NO_ALIASES): { text: string; uses: string[] } | undefined {
  const text = entry.template !== undefined ? entry.template : (entry.command as string);
  const r = expandAliases(text, aliases);
  return r.ok ? { text: r.text, uses: r.uses } : undefined;
}

/**
 * A typed entry IS the asked typed text (`line`, aliases expanded): the same template whatever its labels (`canonicalEntry`, by which an Allow skips a duplicate).
 * The one rule of every reader of an allow set: one that compared the texts would ask for a signature that changes nothing, for ever.
 */
export function isSameTyped(entry: PolicyEntry, shell: Shell, line: string, aliases: readonly CommandAlias[] = NO_ALIASES): boolean {
  if (entry.shell !== shell || !isTyped(entry) || entryExpansion(entry, aliases) === undefined) {
    return false;
  }
  let asked: Template;
  try {
    asked = parseTemplate(line, shell);
  } catch (e) {
    // A line that is no valid template (an alias of the manifest can expand to one) is the same as no entry: it keeps waiting.
    if (e instanceof TemplateError) {
      return false;
    }
    throw e;
  }
  return canonicalEntry(shell, { kind: 'typed', template: templateOf(entry, aliases) }) === canonicalEntry(shell, { kind: 'typed', template: asked });
}

/** The parsed template of a typed entry, parsed on its EXPANDED text (cached: a policy is asserted when it is loaded, so this does not fail on a loaded policy). */
function templateOf(entry: TypedEntry, aliases: readonly CommandAlias[] = NO_ALIASES): Template {
  const text = entryExpansion(entry, aliases)?.text ?? entry.template;
  const key = `${entry.shell}\u0000${text}`;
  let parsed = templateCache.get(key);
  if (parsed === undefined) {
    parsed = parseTemplate(text, entry.shell);
    if (templateCache.size >= TEMPLATE_CACHE_MAX) {
      templateCache.clear();
    }
    templateCache.set(key, parsed);
  }
  return parsed;
}

/** The matcher on a request line that is ALREADY expanded: the entry is expanded here, the two sides are compared as the executed string. */
function matchesLine(entry: PolicyEntry | DenyEntry, shell: Shell, line: string, platform: Platform, aliases: readonly CommandAlias[]): boolean {
  if (entry.shell !== shell) {
    return false;
  }
  const expansion = entryExpansion(entry, aliases);
  if (expansion === undefined) {
    return false;
  }
  return entry.template !== undefined ? matchTemplate(templateOf(entry as TypedEntry, aliases), line, platform).ok : expansion.text === line;
}

/**
 * True when the entry allows exactly this shell and command line (an exact entry: same bytes; a typed one: every token valid). Limits are not looked at.
 * `aliases` (the table of the body): the request AND the entry are expanded first, so both are judged as the string that would run; a request that cannot be
 * expanded matches nothing.
 */
export function entryMatches(entry: PolicyEntry | DenyEntry, request: CommandRequest, platform: Platform, aliases: readonly CommandAlias[] = NO_ALIASES): boolean {
  const line = expandAliases(request.command, aliases);
  return line.ok && matchesLine(entry, request.shell, line.text, platform, aliases);
}

/**
 * The FIRST deny entry that matches the request (same matcher as an allow entry: `entryMatches`), with its 1-based place, or undefined. The deny list is
 * machine-wide: it applies to every peer, whatever list the peer uses. A deny always beats an allow (deny-list.md, DL-6).
 */
export function matchDeny(body: Pick<PolicyBody, 'deny' | 'aliases'>, request: CommandRequest, platform: Platform): DenyMatch | undefined {
  const line = expandAliases(request.command, body.aliases ?? NO_ALIASES);
  return line.ok ? matchDenyLine(body, request.shell, line.text, platform) : undefined;
}

function matchDenyLine(body: Pick<PolicyBody, 'deny' | 'aliases'>, shell: Shell, line: string, platform: Platform): DenyMatch | undefined {
  const list = body.deny ?? [];
  for (let i = 0; i < list.length; i++) {
    const entry = list[i] as DenyEntry;
    if (matchesLine(entry, shell, line, platform, body.aliases ?? NO_ALIASES)) {
      return { index: i + 1, entry };
    }
  }
  return undefined;
}

/** The text of a deny entry as written and signed: the command of an exact entry, the template of a typed one. */
export const denyText = (entry: DenyEntry): string => (entry.template !== undefined ? entry.template : (entry.command as string));
export const isTypedDeny = (entry: DenyEntry): entry is DenyTyped => entry.template !== undefined;

/** The typed entry that shares the most leading words with the request (same shell), and why it fails: for the LOCAL log only. */
function closestDetail(list: PolicyEntry[], request: CommandRequest, platform: Platform, aliases: readonly CommandAlias[]): string | undefined {
  const words = request.command.split(' ');
  let best: { entry: TypedEntry; shared: number } | undefined;
  for (const entry of list) {
    if (!isTyped(entry) || entry.shell !== request.shell) {
      continue;
    }
    const template = templateOf(entry, aliases);
    if (template.tokens[0]?.kind === 'word' && template.tokens[0].text !== words[0]) {
      continue;
    }
    let shared = 0;
    while (shared < template.tokens.length && shared < words.length && template.tokens[shared]?.kind === 'word' && (template.tokens[shared] as { text: string }).text === words[shared]) shared += 1;
    if (best === undefined || shared > best.shared) {
      best = { entry, shared };
    }
  }
  if (best === undefined) {
    return undefined;
  }
  const result = matchTemplate(templateOf(best.entry, aliases), request.command, platform);
  if (result.ok) {
    return undefined;
  }
  return `closest typed entry "${best.entry.template}": ${result.tokenIndex === undefined ? '' : `token ${result.tokenIndex}: `}${result.rule}`;
}

/**
 * Matches the request against EVERY entry of the list that applies to the peer and takes the first that allows it: an exhausted or expired
 * entry never shadows a later one. An exact entry compares byte for byte; a typed one checks each value against its type (whitelists).
 * `usage` returns how many calls were already accepted for an entry key; the caller records a use after accepting.
 * `selfName`: the name of this machine, written in the hint of a `not-listed` refusal (absent: `<machine>`).
 * `platform`: the platform of THIS machine (reserved device names); absent means the strict answer, `windows`.
 */
export function authorize(
  body: PolicyBody,
  peerUuid: string,
  request: CommandRequest,
  now: number,
  usage: (key: string) => number,
  mode: PolicyMode = 'admin',
  selfName?: string,
  platform: Platform = 'windows',
): Decision {
  const who = mode === 'local' ? 'the owner of this machine (`machine policy allow` here)' : 'the admin';
  if (!SHELLS.includes(request.shell) || typeof request.command !== 'string' || request.command.length === 0 || request.command.length > MAX_COMMAND || !PRINTABLE_ASCII.test(request.command)) {
    return { allowed: false, reason: 'invalid-request', message: 'request refused: the shell must be known and the command must be 1 to 2048 printable ASCII characters' };
  }
  // The ONE expansion point (command-aliases.md section 4): the request is expanded once, here, from the signed table of the body (an empty table when the
  // body has none, so a text with <@x> never runs literally). Everything below judges the expanded line; the decision carries it to the launcher.
  const aliasTable = body.aliases ?? NO_ALIASES;
  const expansion = expandAliases(request.command, aliasTable);
  if (!expansion.ok) {
    const name = selfName ?? '<machine>';
    if (expansion.kind === 'unknown') {
      const alias = expansion.alias as string;
      const fix = mode === 'local' ? `the owner of this machine defines it with machine policy cmd-alias set ${alias} "<text>"` : `the admin defines it with machine admin cmd-alias set ${name} ${alias} "<text>"`;
      return { allowed: false, reason: 'unknown-alias', message: `unknown command alias <@${alias}> on ${name}: ${fix}${NOTHING_WAS_HELD}`, detail: `alias <@${alias}> is not in the signed alias table of ${name}` };
    }
    return { allowed: false, reason: 'invalid-alias', message: `request refused: ${expansion.rule}`, detail: expansion.rule };
  }
  const line = expansion.text;
  const aliasNames = [...new Set(expansion.uses)];
  // Step 2 (deny-list.md): a block is judged before any allow entry, for every peer, and wins over all of them.
  const blocked = matchDenyLine(body, request.shell, line, platform);
  if (blocked !== undefined) {
    const name = selfName ?? '<machine>';
    const text = denyText(blocked.entry);
    const typed = isTypedDeny(blocked.entry);
    const fix =
      mode === 'local'
        ? `the owner of this machine: machine policy block --remove --index ${blocked.index}`
        : `the admin: machine admin block ${name} --remove --index ${blocked.index}`;
    return {
      allowed: false,
      reason: 'deny-listed',
      message: `${request.shell} "${request.command}" is blocked on ${name} by its deny list (entry: ${text}${typed ? ' [typed]' : ''}${blocked.entry.reason === undefined ? '' : `; reason: ${blocked.entry.reason}`}). Allowing it is not enough: remove the block first (${fix})`,
      deny: { index: blocked.index, entry: text, typed, ...(blocked.entry.reason === undefined ? {} : { reason: blocked.entry.reason }) },
    };
  }
  const { entries: list, own } = effectiveList(body, peerUuid);
  const scope = own ? peerUuid : 'default';
  const sameText = list.filter((e) => matchesLine(e, request.shell, line, platform, aliasTable));
  const matching = sameText.filter((e) => e.actor === request.actor);
  // A message to an actor is part of a tool: its entries are signed together from the manifest, never added one string at a time.
  const actorFix = request.actor === undefined ? undefined : `. Fix: ${batchAllowFix(selfName ?? '<machine>')}`;
  if (matching.length === 0 && sameText.length > 0) {
    const allowedAs = sameText.map((e) => (e.actor === undefined ? 'a command (no actor)' : `a message to actor "${e.actor}"`)).join(' or ');
    return { allowed: false, reason: 'not-listed', message: `"${request.command}" (shell ${request.shell}) is allowed as ${allowedAs}, not as ${request.actor === undefined ? 'a command' : `a message to actor "${request.actor}"`}; ${who} decides which${actorFix ?? ''}` };
  }
  if (matching.length === 0) {
    // What this refusal reveals (T-03): only exact entries whose command string equals the one the caller just sent, in the list that applies
    // to this very caller, and only their shell names. Never another command of the list, never a template, a bound or a label: the caller
    // learns nothing it did not already write. A typed entry that did not match says nothing here (the detail stays local).
    const otherShells = [...new Set(list.filter((e) => !isTyped(e) && e.actor === request.actor && e.shell !== request.shell && entryExpansion(e, aliasTable)?.text === line).map((e) => e.shell))];
    if (otherShells.length > 0) {
      const name = selfName ?? '<machine>';
      const first = otherShells[0] as Shell;
      return {
        allowed: false,
        reason: 'not-listed',
        allowedShells: otherShells,
        message: `"${request.command}" is allowed with shell ${otherShells.join(' or ')}, not with ${request.shell}: run machine run ${name} --shell ${first} -- ${commandForHint(request.command)} (or: machine peer connect ${name} --shell ${first} to make it the default)`,
      };
    }
    const detail = closestDetail(list, { shell: request.shell, command: line }, platform, aliasTable);
    return {
      allowed: false,
      reason: 'not-listed',
      message:
        actorFix === undefined
          ? `"${request.command}" (shell ${request.shell}) is not allowed for this peer; ${who} must add this exact string to the ${own ? 'peer list' : 'default list'}`
          : `"${request.command}" (shell ${request.shell}) is not allowed for this peer as a message to actor "${request.actor}"; ${who} signs it${actorFix}`,
      ...(detail === undefined ? {} : { detail }),
    };
  }
  let firstRefusal: Decision | undefined;
  for (const entry of matching) {
    const key = entryKey(scope, entry);
    if (entry.limits?.expiresAt !== undefined && now > entry.limits.expiresAt) {
      firstRefusal ??= {
        allowed: false,
        reason: 'expired',
        message: `"${request.command}" was allowed until ${new Date(entry.limits.expiresAt * 1000).toISOString()}; ask ${who} to renew it`,
        renewal: { reason: 'expired', entry: entryText(entry), typed: isTyped(entry), own, expiresAt: entry.limits.expiresAt, ...(entry.limits.maxCalls !== undefined ? { maxCalls: entry.limits.maxCalls } : {}) },
      };
      continue;
    }
    const used = entry.limits?.maxCalls === undefined ? 0 : usage(key);
    if (entry.limits?.maxCalls !== undefined && used >= entry.limits.maxCalls) {
      firstRefusal ??= {
        allowed: false,
        reason: 'exhausted',
        message: `"${request.command}" reached its limit of ${entry.limits.maxCalls} call(s); ask ${who} to renew it`,
        renewal: { reason: 'exhausted', entry: entryText(entry), typed: isTyped(entry), own, maxCalls: entry.limits.maxCalls, used, ...(entry.limits.expiresAt !== undefined ? { expiresAt: entry.limits.expiresAt } : {}) },
      };
      continue;
    }
    return { allowed: true, entryKey: key, entry, command: line, ...(aliasNames.length > 0 ? { aliases: aliasNames } : {}), ...(isTyped(entry) ? { template: entry.template } : {}) };
  }
  return firstRefusal as Decision;
}
