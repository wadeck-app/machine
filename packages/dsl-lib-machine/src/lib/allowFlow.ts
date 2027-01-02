import {
  entryCapOf,
  listCapMessage,
  commandTextProblem,
  describeLimits,
  effectiveTable,
  entryFromText,
  nextNoticeRecipientsBody,
  nextPolicyBody,
  nextPolicyBodyMany,
  parseLifetime,
  sealedNoticeRecipientsDocument,
  sealedPolicyDocument,
  NOTICE_RECIPIENTS_DOMAIN,
  POLICY_DOMAIN,
  SHELLS,
  signNoticeRecipients,
  signPolicy,
  adminKeyHint,
  isBodySigner,
  unlockAdminKey,
  verifyBody,
  withAddedAliases,
  type LifetimeInput,
  type LifetimeLimits,
  type AdminSigner,
  type Json,
  type ManyItem,
  type PolicyEdit,
  type UnlockedAdminKey,
} from '@wadeck-app/machine-webcrypto';
import { adminKeyHolder } from './adminKeyHolder.js';
import { agoText } from './agoText.js';
import type { CommandAlias, InputDeclaration, PolicyBody, PolicyEntry, SignedNoticeRecipients, SignedPolicy } from '@wadeck-app/machine-core';
import { reportAdminFailure, stagedApi, withFailureReport, type AuditNote } from './adminFailure.js';
import { appFetcher, elevate } from './shellApi.js';
import { NOTHING_SIGNED, SignerError, UPDATE_FIX, createExtensionBodySigner } from './signer/bodySigner.js';
import { signerRoute } from './signer/signerRoute.js';
import { freshContext, freshContexts } from './policyReadFlow.js';

// The Allow button of the Requests page, without React (decision 76): what `machine admin allow <machine> --shell <s> -- <command>` does, with the admin
// passphrase and the unlocked key living ONLY in this page.
//
//   1. context  (sensitive GET, after the PIN): the target, the signed policy the next one is edited from, the pinned admin key, where it goes.
//   2. preview  (no secret): the next body, computed HERE from a base whose signature is verified against the pinned admin key. A backend that sends a
//      base with entries the admin never signed is refused: the page never signs a body a backend wrote.
//   3. sign     (passphrase): the encrypted key file is read (sensitive GET), unlocked as a NON-EXTRACTABLE key, used for the policy and its inbox
//      document, and locked again BEFORE the post. The passphrase is a parameter of `signAndSubmitAllow` only: it is never stored, logged or put in an
//      error, and nothing in what is posted can carry it (the post is `{ policy, document? }`, both signed documents).
//   4. post     (sensitive POST): only the signed documents; the daemon verifies them against the pinned key and the current version before it stores them.

const BASE = '/api/modules/machine';
/** Not authentication (any local process can send it): it only refuses a stray request that did not come from the module's page code. */
const MODULE_HEADER = { 'x-machine-module': '1' };

export interface AllowApi {
  /** The PIN dialog of app-core, when the session needs it. Rejects when it is cancelled. */
  elevate(): Promise<void>;
  /** A sensitive GET of the module backend; `path` is relative to `/api/modules/machine`. Returns the parsed answer, rejects with the server's message. */
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
}

/** The API of the real page: the shell's PIN-aware fetcher and the PIN dialog. */
export function shellAllowApi(): AllowApi {
  return {
    elevate,
    get: (path) => appFetcher(`GET ${BASE}${path}`, undefined, undefined, MODULE_HEADER),
    post: (path, body) => appFetcher(`POST ${BASE}${path}`, undefined, body, MODULE_HEADER),
  };
}

export interface AllowContext {
  ok: true;
  /** `identityPublicKey`: the key of the target from the registration the admin signed; the inbox document is sealed to it (decision 78). Needed for `delivery: 'inbox'`. */
  target: { uuid: string; name: string; identityPublicKey?: string };
  /** The target is this machine: the policy is installed here, no relay is involved. */
  toSelf: boolean;
  policyMode: 'admin' | 'local';
  /** The pinned admin key. The key unlocked in the page must be this one. */
  adminKeyId: string;
  adminPublicKey: string;
  /** The signed policy the next one is edited from; null: none on record (the next is version 1). */
  current: SignedPolicy | null;
  source: string;
  delivery: 'install' | 'inbox';
  /** MACH-382: the default entries a whole policy cannot remove (allowed by a signed write), each with the command that removes it. Absent: none known. */
  heldByWrites?: Array<{ shell: string; text: string; removeWith: string }>;
  /**
   * Another machine only (request-notices.md): the list of machines that receive request notices, as stored on the admin machine (null: none), and this machine's uuid.
   * Absent: an older module backend, the page then cannot send the list.
   */
  noticeRecipients?: { selfUuid: string; current: SignedNoticeRecipients | null };
}

/**
 * The Allow of a request that waits for the RENEWAL of an exhausted or expired entry (hold-for-approval.md, "Renewal"): the entry to replace is named by its
 * text (the template of a typed entry), not by the command of the request.
 */
export interface AllowRenewal {
  /** The text of the entry as signed: the command, or the template of a typed entry. */
  entry: string;
  typed: boolean;
  /** The entry is in the own list of the request's peer: that list is edited. */
  own: boolean;
  /** The peer (uuid) whose own list holds the entry; needed when `own`. */
  peer?: string;
}

/** The renewal of a row that waits for one (its `renewal` and its peer), as the Allow flow takes it. Undefined for a plain request. */
export function allowRenewalOf(row: { peer?: string; renewal?: { entry: string; typed: boolean; own: boolean } }): AllowRenewal | undefined {
  const { renewal } = row;
  if (renewal === undefined) {
    return undefined;
  }
  return { entry: renewal.entry, typed: renewal.typed, own: renewal.own, ...(renewal.own && row.peer !== undefined ? { peer: row.peer } : {}) };
}

export interface AllowChange {
  shell: string;
  command: string;
  /** The text is a generic typed entry (the template of a read-only request): signed as `template`, never as an exact command. */
  typed?: boolean;
  /** Present: the Allow renews the entry named here (same shell and text, new limits, the counter starts again); `command` is only the request it releases. */
  renewal?: AllowRenewal;
  /** The rule the CALLER declared for the stdin of the held request (`machine run --stdin-format ... --stdin-chars ...`): the entry declares it, otherwise the held run ends `input-not-allowed`. Never derived from a payload. */
  input?: InputDeclaration;
  /**
   * The lifetime as the CLI flags (`--times`, `--for`): parsed by the same pure code at the time of the signature (a duration counts from then). Absent or
   * empty: a permanent entry, no `limits` key. Invalid: the parser's sentence is thrown before anything is read or signed.
   */
  lifetime?: LifetimeInput;
}

export interface AllowPrepared {
  changed: true;
  fromVersion: number;
  toVersion: number;
  added: PolicyEntry[];
  /** The entries replaced (a renewal, or an allow with other limits). */
  renewed: Array<{ before: PolicyEntry; after: PolicyEntry }>;
  /** A renewal only: `renews "<entry>": <old limits> -> <new limits> (the counter starts again)`, what the confirmation shows. */
  summary?: string;
  /** How many commands every trusted peer may run after this change. */
  defaultCount: number;
  /** Peers with their own list: this change does not apply to them. */
  peersWithOwnList: string[];
  /** Expired entries dropped from the lists of this version before it is sealed (the size cap): the confirmation says it. */
  prunedExpired: number;
  /** Which ones (the confirmation and the result line name them). */
  prunedEntries: PrunedEntry[];
  body: PolicyBody;
}

// This flow only allows one EXACT entry: 'ambiguous' and 'bad-index' belong to `--remove` and cannot happen here (the type is the one of the shared edit).
export type AllowPreview = AllowPrepared | { changed: false; reason: 'already-allowed' | 'not-allowed' | 'ambiguous' | 'bad-index' };

/** An expired entry that an Allow dropped from the policy: what it was and when it expired (epoch seconds). */
export interface PrunedEntry {
  shell: string;
  /** The command, or the template of a typed entry. */
  text: string;
  expiresAt?: number;
}

export const prunedOf = (entries: readonly PolicyEntry[]): PrunedEntry[] =>
  entries.map((e) => ({ shell: e.shell, text: e.template !== undefined ? e.template : (e.command as string), ...(e.limits?.expiresAt !== undefined ? { expiresAt: e.limits.expiresAt } : {}) }));

export interface AllowResult {
  ok: true;
  target: { uuid: string; name: string };
  version: number;
  /** `installed`: the target is this machine. `direct`: the target took the policy over the peer channel and installed it (decision 86). `inbox`: stored in the relay inbox. `offline`: signed and recorded here, the target cannot be reached and no relay keeps the policy (it is not delivered yet). */
  delivery: 'installed' | 'direct' | 'inbox' | 'offline';
  /** The sentence of the CLI for this delivery (the same words), with the colour it deserves: shown as it is. Absent: an older daemon. */
  deliveryText?: { tone: 'success' | 'warning'; text: string };
  /** Why the target was not reached directly (delivery `inbox` after a direct attempt). */
  fallback?: { code: string; cause: string };
  direct?: { outcome: 'installed' | 'already-installed'; ms: number };
  alreadyThere?: true;
  /** Expired entries the page dropped from the policy it signed (set by the page, not by the daemon): absent or 0 when none. */
  prunedExpired?: number;
  /** Which ones (set with `prunedExpired`): absent from an older page. */
  prunedEntries?: PrunedEntry[];
  /** The list of notice recipients sent with the policy to another machine: `sent`, `already-there`, `failed` (the daemon, with its message) or `skipped` (the backend is older: nothing was sent). */
  noticeRecipients?: 'sent' | 'already-there' | 'failed' | 'skipped';
  noticeRecipientsMessage?: string;
  /** The audit line of this signed policy could not be written on the admin machine: the policy IS signed and delivered, its version is missing from the history (MACH-143). */
  auditWarning?: string;
  /** What the person must know about the base this policy was built on (read from the target, no policy yet, or NOT read: the copy held here was used by choice). Set by the page. */
  readNotes?: string[];
}

const SKIPPED_MESSAGE = 'the list of machines that receive request notices was NOT sent with this policy: the module backend is older than this page. Update the machine module (`app-core-cli update`), or run `machine admin notify-to <machines>` on the admin machine';

/** The most removed entries the collapsed list shows; the others are counted. */
const PRUNED_SHOWN = 10;

/** The line for the expired entries an Allow dropped from the policy: ONE short line, information only (the entries are in `prunedMore`). Empty when none was. */
export function prunedText(result: AllowResult): string {
  const n = result.prunedExpired ?? 0;
  return n > 0 ? `Also removed ${n} expired ${n === 1 ? 'entry' : 'entries'} from the policy.` : '';
}

/** What a closed disclosure under that line shows: its title and the entries (command and how long ago they expired). Undefined without the list. `nowSeconds` is the clock of the reader. */
export function prunedMore(result: AllowResult, nowSeconds: number = Math.floor(Date.now() / 1000)): { title: string; lines: string[] } | undefined {
  const n = result.prunedExpired ?? 0;
  const entries = result.prunedEntries ?? [];
  if (n <= 0 || entries.length === 0) {
    return undefined;
  }
  const lines = entries.slice(0, PRUNED_SHOWN).map((e) => `${JSON.stringify(e.text)}${e.expiresAt === undefined ? '' : ` (expired ${agoText(nowSeconds - e.expiresAt)})`}`);
  if (entries.length > PRUNED_SHOWN) {
    lines.push(`and ${entries.length - PRUNED_SHOWN} more`);
  }
  return { title: n === 1 ? 'Show the removed entry' : `Show the ${n} removed entries`, lines };
}

/**
 * The warnings after a signed policy, for the confirmation line of the page: the list of notice recipients that did not ride along, and the audit line of the policy
 * that could not be written (MACH-149: the policy IS signed and delivered, its version is missing from the history). Empty when there is nothing to tell.
 */
export function noticeRecipientsText(result: AllowResult): string {
  const audit = `${result.readNotes === undefined ? '' : result.readNotes.map((n) => ` [warn] ${n}`).join('')}${result.auditWarning === undefined ? '' : ` [warn] ${result.auditWarning}`}`;
  if (result.noticeRecipients === 'failed' || result.noticeRecipients === 'skipped') {
    return ` [warn] ${result.noticeRecipientsMessage ?? SKIPPED_MESSAGE}${audit}`;
  }
  return `${result.noticeRecipientsMessage === undefined ? '' : ` [warn] ${result.noticeRecipientsMessage}`}${audit}`;
}

const unexpected = (what: string): Error =>
  new Error(`the module backend sent an unexpected answer for ${what}: the page and the module are not the same version: update the machine module (\`app-core-cli update\`) and reload the page`);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function asContext(raw: unknown): AllowContext {
  if (!isObject(raw) || raw['ok'] !== true || !isObject(raw['target']) || typeof raw['target']['uuid'] !== 'string' || typeof raw['target']['name'] !== 'string') {
    throw unexpected('the policy context');
  }
  const current = raw['current'];
  const signed = isObject(current) && isObject(current['body']) && typeof current['signature'] === 'string';
  if (typeof raw['adminKeyId'] !== 'string' || typeof raw['adminPublicKey'] !== 'string' || typeof raw['toSelf'] !== 'boolean' || (raw['delivery'] !== 'install' && raw['delivery'] !== 'inbox') || (current !== null && !signed)) {
    throw unexpected('the policy context');
  }
  return raw as unknown as AllowContext;
}

/**
 * The hint of the admin key, read from the encrypted key file BEFORE the passphrase is typed (it is stored in clear, decision 57). Undefined: no hint is stored.
 * Throws with the message of the key file reader when the stored hint is malformed. The route is sensitive: call it after the PIN.
 */
export async function readAdminKeyHint(api: AllowApi): Promise<string | undefined> {
  // The extension route never reads the key file: the passphrase is typed in the extension window, so no hint of it is shown here.
  if (signerRoute.enabled()) {
    return undefined;
  }
  const answer = await api.get('/admin-key');
  if (!isObject(answer) || typeof answer['file'] !== 'string') {
    throw unexpected('the admin key file');
  }
  return adminKeyHint(answer['file']);
}

/** The PIN first (so it is asked before the unlock form is shown), then the context of the machine. */
export async function loadContext(api: AllowApi, machineUuid: string): Promise<AllowContext> {
  await api.elevate();
  return asContext(await api.get(`/allow/${encodeURIComponent(machineUuid)}`));
}

/** What needs no key: the shell is one of the four, the text of the command is one the policy can hold. */
export function assertChange(shell: string, command: string): void {
  if (!(SHELLS as readonly string[]).includes(shell)) {
    throw new Error(`shell must be one of ${SHELLS.join(', ')} (got ${JSON.stringify(shell)})`);
  }
  const problem = commandTextProblem(command);
  if (problem !== undefined) {
    throw new Error(`command ${problem.replace(/^command /, '')}`);
  }
}

/** The signing summary of a renewal: what is replaced and with which limits. Never silent about a widening: old and new are both said. */
export function renewalSummary(entry: string, before: LifetimeLimits | undefined, after: LifetimeLimits | undefined, now: number): string {
  return `renews ${JSON.stringify(entry)}: ${describeLimits(before, now)} -> ${describeLimits(after, now)} (the counter starts again)`;
}

/** The entry an Allow writes: a renewal writes the entry that exists (its text), an allow writes the exact command. */
export function entryOf(shell: string, command: string, renewal: AllowRenewal | undefined, limits: LifetimeLimits | undefined, input?: InputDeclaration, typed?: boolean, aliases?: readonly CommandAlias[], actor?: string): PolicyEntry {
  // What the entry carries besides its text and limits: the stdin rule, and the actor whose messages it allows.
  const declared = { ...(input === undefined ? {} : { input }), ...(actor === undefined ? {} : { actor }) };
  // A generic entry (the template of a read-only request): written as typed, and only when the text IS a typed entry. Without `typed` a command is always exact:
  // a caller's text that looks like a placeholder is refused, never turned into a template.
  if (typed === true && renewal === undefined) {
    const entry = entryFromText(command, shell as PolicyEntry['shell'], limits, aliases);
    if (entry.template === undefined) {
      throw new Error(`${JSON.stringify(command)} is not a typed entry (<label:type> placeholders): nothing was signed`);
    }
    return { ...entry, ...declared };
  }
  if (renewal === undefined) {
    return { shell: shell as PolicyEntry['shell'], command, ...(limits === undefined ? {} : { limits }), ...declared };
  }
  return { ...entryFromText(renewal.entry, shell as PolicyEntry['shell'], limits, aliases), ...declared };
}

/** The signed policy the next one is edited from must be one the pinned admin key signed, for this machine: a base a backend wrote is never used. */
export async function assertBase(context: AllowContext): Promise<void> {
  const { current } = context;
  if (current === null) {
    return;
  }
  if (!(await verifyBody(POLICY_DOMAIN, current as never, context.adminPublicKey))) {
    throw new Error(`the policy sent as the current one of "${context.target.name}" is not signed by the admin key pinned on this machine, so it is not used as a base (a base the admin never signed could carry entries the admin never saw). Reload the page; if it persists, check the policy files of the machine and the module`);
  }
  if (current.body.target !== context.target.uuid) {
    throw new Error(`the policy sent as the current one is written for another machine (${current.body.target}), not for "${context.target.name}": it is not used as a base. Reload the page`);
  }
}

/**
 * The next policy, computed here, from a base this page verified. No secret involved: it is what the confirmation shows. Throws a sentence naming the
 * problem (a command the policy cannot hold, a base the pinned key did not sign).
 */
export async function prepareAllow(context: AllowContext, change: AllowChange, now: number): Promise<AllowPreview> {
  assertChange(change.shell, change.command);
  await assertBase(context);
  const { current } = context;
  const limits = change.lifetime === undefined ? undefined : parseLifetime(change.lifetime, now);
  const { renewal } = change;
  if (renewal?.own === true && renewal.peer === undefined) {
    throw new Error(`the renewal of "${renewal.entry}" is in the own list of a peer but the peer is not named: reload the page (the module and the page are not the same version)`);
  }
  const entry = entryOf(change.shell, change.command, renewal, limits, change.input, change.typed);
  const edit: PolicyEdit = nextPolicyBody(current?.body, { target: context.target.uuid, adminKeyId: context.adminKeyId, now }, {
    kind: 'allow',
    entry,
    ...(renewal !== undefined ? { renew: true } : {}),
    ...(renewal?.own === true ? { peer: renewal.peer as string } : {}),
  });
  if (!edit.changed) {
    return { changed: false, reason: edit.reason };
  }
  const replaced = edit.renewed[0];
  return {
    changed: true,
    fromVersion: edit.body.baseVersion,
    toVersion: edit.body.version,
    added: edit.added,
    renewed: edit.renewed,
    ...(renewal !== undefined ? { summary: renewalSummary(renewal.entry, replaced?.before.limits, replaced?.after.limits, now) } : {}),
    defaultCount: edit.body.defaults.length,
    peersWithOwnList: edit.peersWithOwnList,
    prunedExpired: edit.prunedExpired,
    prunedEntries: prunedOf(edit.prunedEntries),
    body: edit.body,
  };
}

export type DeliveryCheck = { targetKey: string | undefined; stored: SignedNoticeRecipients | null };

/** What must be true BEFORE any key is unlocked for a policy sent to `context`: the key the document is sealed to, and a stored notice list the pinned key signed. */
export async function checkDelivery(context: AllowContext): Promise<DeliveryCheck> {
  // Decision 78: the document is sealed to the target, so its key is needed BEFORE anything is unlocked. No key, no document (never a clear one).
  const targetKey = context.target.identityPublicKey;
  if (context.delivery === 'inbox' && (typeof targetKey !== 'string' || targetKey.length === 0)) {
    throw new Error(
      `the module backend did not send the identity key of "${context.target.name}", so the policy cannot be sealed to it (a policy is never sent to the relay in clear). Nothing was signed. Update the machine module (\`app-core-cli update\`) and reload the page`,
    );
  }
  // A stored list the pinned admin key did not sign is not sealed for anybody: the page never vouches for what a backend handed over.
  const stored = context.noticeRecipients?.current ?? null;
  if (stored !== null && !(await verifyBody(NOTICE_RECIPIENTS_DOMAIN, stored as never, context.adminPublicKey))) {
    throw new Error('the list of notice recipients sent by the module backend is not signed by the admin key pinned on this machine, so the page does not send it. Nothing was signed. Delete notice-recipients.json on the admin machine and run `machine admin notify-to <machines>` there');
  }
  return { targetKey, stored };
}

/** The encrypted key file, as the backend keeps it (sensitive GET: call it after the PIN). */
export async function readKeyFile(api: AllowApi): Promise<string> {
  const answer = await api.get('/admin-key');
  if (!isObject(answer) || typeof answer['file'] !== 'string') {
    throw unexpected('the admin key file');
  }
  return answer['file'];
}

// The signings that are running (unlock, signature, post). A page never needs this; a test does: a signing that outlives its test posts through the
// fetcher the shell has by then (the shell is read at call time), which is the one of the NEXT test.
let signingsInFlight = 0;
let settleWaiters: Array<() => void> = [];

/** Runs `work` and counts it as a signing in flight until it settles. */
export function trackSigning<T>(work: () => Promise<T>): Promise<T> {
  signingsInFlight++;
  return work().finally(() => {
    signingsInFlight--;
    if (signingsInFlight === 0) {
      const waiters = settleWaiters;
      settleWaiters = [];
      waiters.forEach((w) => w());
    }
  });
}

/** Resolves when no signing is in flight (at once when none is). */
export function signingsSettled(): Promise<void> {
  return signingsInFlight === 0 ? Promise.resolve() : new Promise<void>((resolve) => settleWaiters.push(resolve));
}

export const LOCKED_MESSAGE = 'The admin key is locked (it locked itself after its idle time, or Lock now was pressed): type the admin passphrase to unlock it again. Nothing was signed';

/**
 * Runs `use` with the admin key (decision 92). `passphrase` null: the key held in this page (adminKeyHolder), which is refused with the fix when locked; the idle
 * timeout restarts. A passphrase: the encrypted key file is read, unlocked as a NON-EXTRACTABLE key, and after a successful `use` KEPT by the holder for the
 * chosen duration ("ask every time": locked at once). A failed `use` always locks the key it unlocked. Either way the key is not locked by the caller: the
 * holder owns it, so nothing posted to the network ever depends on it. The passphrase is never stored: it is a parameter of this call only.
 */
export async function withAdminKey<T>(api: AllowApi, passphrase: string | null, use: (key: UnlockedAdminKey) => Promise<T>): Promise<T> {
  // Signing with the extension is ON and this action cannot use it yet: loud, never the page passphrase behind the user's back.
  if (signerRoute.enabled()) {
    throw new Error(EXTENSION_NOT_WIRED_MESSAGE);
  }
  if (passphrase === null) {
    const held = adminKeyHolder.current();
    if (held === null) {
      throw new Error(LOCKED_MESSAGE);
    }
    const out = await use(held);
    adminKeyHolder.touch();
    return out;
  }
  const file = await readKeyFile(api);
  // A Lock now (or a reset) while the key is being derived must win: the key is then used for this signature only and never kept.
  const since = adminKeyHolder.epoch();
  const key = await unlockAdminKey(file, passphrase, { extractable: false });
  let done = false;
  try {
    const out = await use(key);
    done = true;
    return out;
  } finally {
    // Kept for the idle time, or locked: before anything goes to the network, whatever happened.
    if (!done || !adminKeyHolder.hold(key, { since })) {
      key.lock();
    }
  }
}

export const EXTENSION_NOT_WIRED_MESSAGE =
  'Signing only with the extension is on, but this action cannot sign with the extension yet (not built). Nothing was signed. Use the CLI (machine admin ...), or turn off signing only with the extension to type the passphrase here';

/** The signing identity of a flow when the extension signs: no key, only the pinned admin key the signatures must verify with. */
export interface SignerKey {
  keyId: string;
  publicKey: string;
  privateKey: AdminSigner;
}

/**
 * The adapter of the flows that can sign with the extension (`withSigner`, spec browser-signer-extension.md 5). Setting OFF (the default): exactly `withAdminKey`. Setting
 * ON: `passphrase` must be null (the page never has one on this route), the extension must answer, and every signature of `use` is one `{ domain, body }` the extension shows
 * and a human clicks; the page checks each signature against the pinned admin key. An absent extension throws the blocking sentence with the fix: no fallback.
 */
export async function withSignerOrKey<T>(api: AllowApi, passphrase: string | null, context: Pick<AllowContext, 'adminKeyId' | 'adminPublicKey'>, use: (key: SignerKey | UnlockedAdminKey) => Promise<T>): Promise<T> {
  if (!signerRoute.enabled()) {
    return withAdminKey(api, passphrase, use);
  }
  return withExtensionSigner(passphrase, context, use);
}

/**
 * The extension route of every flow, when `signOnlyWithExtension` is ON: `passphrase` must be null (the page never has one), the extension must answer, and every signature
 * of `use` is one `{ domain, body }` the extension shows and a human clicks (N signatures = N popups, each from the canonical body: no batch message exists in protocol 1,
 * spec section 17 Q12). An absent extension throws the blocking sentence with the fix: no fallback.
 */
export async function withExtensionSigner<T>(passphrase: string | null, context: Pick<AllowContext, 'adminKeyId' | 'adminPublicKey'>, use: (key: SignerKey) => Promise<T>): Promise<T> {
  if (passphrase !== null) {
    throw new Error('internal error: a passphrase reached the extension route; the page never types one when the extension signs. Reload the page and report it');
  }
  const port = signerRoute.port();
  const seen = await port.detect();
  if (seen.state !== 'present') {
    throw seen.state === 'absent'
      ? new SignerError('absent', `Signing needs the Machine signer extension, which this browser does not report: ${seen.reason}. Install it and use Check again. ${NOTHING_SIGNED}`)
      : new SignerError('unreachable', `The Machine signer extension did not answer as expected: ${seen.reason}. Use Check again, or reload the page. ${NOTHING_SIGNED}`);
  }
  if (seen.status?.paired === false) {
    throw new SignerError('rejected', `The Machine signer extension is not paired with this page: press Pair (on the status line of the page) and confirm in the extension window. ${NOTHING_SIGNED}`);
  }
  // D-240-1, asked again at the moment of signing: the disabled buttons rest on an earlier status. Every flow here signs a dated body.
  if (seen.status !== undefined && seen.status.clockBound !== true) {
    throw new SignerError('rejected', `The Machine signer extension is older than this page: it cannot protect you from a wrong date, so this page will not sign with it (the machine command line still works). ${UPDATE_FIX} ${NOTHING_SIGNED}`);
  }
  const signer = createExtensionBodySigner(port, { adminKeyId: context.adminKeyId, adminPublicKey: context.adminPublicKey });
  return use({ keyId: context.adminKeyId, publicKey: context.adminPublicKey, privateKey: signer });
}

/**
 * The key of an action that never keeps it (revoke, rename, aliases): setting OFF, the passphrase unlocks the key from the key file for this one use and it is LOCKED again before
 * anything goes to the network (no holder: the passphrase is asked again next time); setting ON, the extension signs (`withExtensionSigner`), and `passphrase` must be null.
 */
export async function withKeyOnce<T>(api: AllowApi, passphrase: string | null, context: Pick<AllowContext, 'adminKeyId' | 'adminPublicKey'>, use: (key: SignerKey | UnlockedAdminKey) => Promise<T>): Promise<T> {
  if (signerRoute.enabled()) {
    return withExtensionSigner(passphrase, context, use);
  }
  if (passphrase === null) {
    throw new Error('internal error: this action needs the admin passphrase and none was given. Reload the page and report it');
  }
  const file = await readKeyFile(api);
  const key = await unlockAdminKey(file, passphrase, { extractable: false });
  try {
    return await use(key);
  } finally {
    // Locked before anything goes to the network, whatever happened.
    key.lock();
  }
}

/** The admin key this machine pinned (id and public key): what an action that has no context of its own proposes to the extension. Not the Allow context, which refuses a machine in policy mode local (MACH-242). */
export async function readAdminIdentity(api: AllowApi): Promise<Pick<AllowContext, 'adminKeyId' | 'adminPublicKey'>> {
  const answer = await api.get('/admin-identity');
  if (!isObject(answer) || typeof answer['adminKeyId'] !== 'string' || typeof answer['adminPublicKey'] !== 'string') {
    throw unexpected('the admin key of this machine (GET /admin-identity)');
  }
  return { adminKeyId: answer['adminKeyId'], adminPublicKey: answer['adminPublicKey'] };
}

export type AllowPost = { policy: SignedPolicy; document?: unknown; noticeRecipients?: { signed: SignedNoticeRecipients; document: unknown } };

/** With the key unlocked: signs the policy, its inbox document for another machine, and the list of notice recipients (the same unlock, like every distribution of the CLI). */
export async function signDocuments(key: { privateKey: AdminSigner }, context: AllowContext, policyBody: PolicyBody, now: number, check: DeliveryCheck, label?: string): Promise<AllowPost> {
  return (await signDocumentsMany(key, [{ context, policyBody, check }], now, label))[0] as AllowPost;
}

/** One machine of an action: the policy to sign, where it goes, and what `checkDelivery` proved about it. */
export interface DocumentPlan {
  context: AllowContext;
  policyBody: PolicyBody;
  check: DeliveryCheck;
}

/** The page label of a request to the extension: printable ASCII, at most 80 characters, shown apart as "from the page, untrusted" (never part of what the human signs). */
export function signLabel(names: readonly string[], action = 'Allow'): string {
  const text = `${action} on ${names.join(', ')}`.replace(/[^\x20-\x7e]/g, '?');
  return text.length <= 80 ? text : `${text.slice(0, 77)}...`;
}

/**
 * Every document of one user action. With the signer extension (protocol 2) ALL of them, for ALL the machines, go in ONE `sign-many` message: ONE confirmation in the extension
 * window. The sealed copies cannot be proposed by the page (their content depends on the signature they seal): the extension builds them after it signed, and the answer is checked
 * here. A signer that has no `signMany` (the page key, a custom signer) keeps the sequential path.
 */
export async function signDocumentsMany(key: { privateKey: AdminSigner }, plans: readonly DocumentPlan[], now: number, label?: string): Promise<AllowPost[]> {
  const signer = key.privateKey;
  if (isBodySigner(signer) && signer.signMany !== undefined) {
    const items: ManyItem[] = [];
    // Per plan: where its results are, to map them back.
    const at: Array<{ policy: number; document?: number; list?: number; listDocument?: number; stored?: SignedNoticeRecipients }> = [];
    for (const { context, policyBody, check } of plans) {
      const entry: (typeof at)[number] = { policy: items.length };
      // The list signed before goes with it: the extension verifies its admin signature itself and shows what changes (MACH-338).
      const previous = context.current === null ? {} : { previous: context.current as unknown as { body: Record<string, Json>; signature: string } };
      items.push({ kind: 'sign', domain: POLICY_DOMAIN, body: policyBody as unknown as Record<string, Json>, ...previous });
      if (context.delivery === 'inbox') {
        const targetKey = check.targetKey as string;
        entry.document = items.length;
        items.push({ kind: 'seal', docKind: 'policy', of: entry.policy, to: policyBody.target, recipientIdentityPublicKey: targetKey });
        if (context.noticeRecipients !== undefined) {
          if (check.stored !== null) {
            entry.stored = check.stored;
            entry.listDocument = items.length;
            items.push({ kind: 'seal', docKind: 'notice-recipients', signed: check.stored as unknown as { body: Record<string, Json>; signature: string }, to: context.target.uuid, recipientIdentityPublicKey: targetKey });
          } else {
            entry.list = items.length;
            items.push({ kind: 'sign', domain: NOTICE_RECIPIENTS_DOMAIN, body: nextNoticeRecipientsBody({ adminKeyId: context.adminKeyId, now, current: null, recipients: [context.noticeRecipients.selfUuid] }) as unknown as Record<string, Json> });
            entry.listDocument = items.length;
            items.push({ kind: 'seal', docKind: 'notice-recipients', of: entry.list, to: context.target.uuid, recipientIdentityPublicKey: targetKey });
          }
        }
      }
      at.push(entry);
    }
    // ONE document too: the extension window then shows the commands and the widening risk above Sign, one rendering for one and for many.
    if (items.length > 0) {
      const results = await signer.signMany(items, { label: label ?? signLabel(plans.map((p) => p.context.target.name)) });
      const signedOf = (i: number): { body: unknown; signature: string } => (results[i] as { signed: { body: unknown; signature: string } }).signed;
      const documentOf = (i: number): unknown => (results[i] as { document: unknown }).document;
      return at.map((entry): AllowPost => {
        const post: AllowPost = { policy: signedOf(entry.policy) as unknown as SignedPolicy };
        if (entry.document !== undefined) {
          post.document = documentOf(entry.document);
        }
        if (entry.listDocument !== undefined) {
          const signed = entry.stored ?? (signedOf(entry.list as number) as unknown as SignedNoticeRecipients);
          post.noticeRecipients = { signed, document: documentOf(entry.listDocument) };
        }
        return post;
      });
    }
  }
  const out: AllowPost[] = [];
  for (const { context, policyBody, check } of plans) out.push(await signDocumentsOne(key, context, policyBody, now, check));
  return out;
}

async function signDocumentsOne(key: { privateKey: AdminSigner }, context: AllowContext, policyBody: PolicyBody, now: number, check: DeliveryCheck): Promise<AllowPost> {
  const { targetKey, stored } = check;
  const policy = await signPolicy(policyBody, key.privateKey);
  const body: AllowPost = context.delivery === 'inbox' ? { policy, document: await sealedPolicyDocument(policy, now, key.privateKey, targetKey as string) } : { policy };
  // The list of notice recipients rides the same unlock: the stored list as it is, or a new one for this machine.
  if (context.delivery === 'inbox' && context.noticeRecipients !== undefined) {
    const signed = stored ?? ((await signNoticeRecipients(nextNoticeRecipientsBody({ adminKeyId: context.adminKeyId, now, current: null, recipients: [context.noticeRecipients.selfUuid] }), key.privateKey)) as unknown as SignedNoticeRecipients);
    body.noticeRecipients = { signed, document: await sealedNoticeRecipientsDocument(signed as never, context.target.uuid, now, key.privateKey, targetKey as string) };
  }
  return body;
}

/** The daemon's answer to the post of the signed documents. */
export async function postSigned(api: AllowApi, context: AllowContext, body: AllowPost): Promise<AllowResult> {
  const result = await api.post('/allow', body);
  if (!isObject(result) || result['ok'] === false) {
    throw unexpected('the signed policy');
  }
  const allowResult = result as unknown as AllowResult;
  if (context.delivery === 'inbox' && context.noticeRecipients === undefined) {
    return { ...allowResult, noticeRecipients: 'skipped', noticeRecipientsMessage: SKIPPED_MESSAGE };
  }
  return allowResult;
}

/** The key unlocked from the file must be the admin key this machine pinned. */
export function assertPinnedKey(key: { keyId: string; publicKey: string }, context: Pick<AllowContext, 'adminKeyId' | 'adminPublicKey'>): void {
  if (key.keyId !== context.adminKeyId || key.publicKey !== context.adminPublicKey) {
    throw new Error('the key unlocked from the key file is not the admin key pinned on this machine: nothing was signed. Copy the admin key file again from the admin machine');
  }
}

/**
 * Unlock the admin key with `passphrase`, sign the policy (and its inbox document for another machine), lock the key, and post the signed documents.
 * Throws with the actionable sentence of whoever refused: wrong passphrase, another key than the pinned one, the daemon (stale base, mode local ...).
 */
export function signAndSubmitAllow(api: AllowApi, context: AllowContext, change: AllowChange, passphrase: string | null, now: number, onSigned?: () => void, options: ReadOptions = { onCopy: false }): Promise<AllowResult> {
  // A refusal anywhere in the flow (the text, the base, the passphrase, the daemon) leaves ONE audit line (decision 125): the error is thrown again, with its note.
  return trackSigning(() => withFailureReport(api, failedAllow(context, change), (at) => signAndSubmitAllowNow(stagedApi(api, at), context, change, passphrase, now, onSigned, at, options)));
}

/** What an Allow asked, for the audit line of its failure: the machine, the shell and the command as typed. */
export function failedAllow(context: Pick<AllowContext, 'target'>, change: Pick<AllowChange, 'shell' | 'command'>): { action: 'allow'; target: { uuid: string; name: string }; shell: string; command: string } {
  return { action: 'allow', target: { uuid: context.target.uuid, name: context.target.name }, shell: change.shell, command: change.command };
}

/** `onCopy`: the person chose to sign on the copy held here without reading the target (offered only after a read that could not be done). */
export interface ReadOptions {
  onCopy: boolean;
}

async function signAndSubmitAllowNow(api: AllowApi, context: AllowContext, change: AllowChange, passphrase: string | null, now: number, onSigned?: () => void, at?: (stage: 'sign') => void, options: ReadOptions = { onCopy: false }): Promise<AllowResult> {
  // What needs no key and no network: the text of the command and the shell, refused before the passphrase is asked.
  assertChange(change.shell, change.command);
  if (change.lifetime !== undefined) {
    parseLifetime(change.lifetime, now);
  }
  // What only the context decides (the delivery path, the list of notice recipients): checked before the key too, it does not depend on the base.
  const check = await checkDelivery(context);
  // ONE unlock for the whole action (MACH-174): the key signs the policy-read, the page builds on the base read from the target, then the key signs the policy.
  const signed = await withSignerOrKey(api, passphrase, context, async (key) => {
    assertPinnedKey(key, context);
    const fresh = await freshContext(api, key, context, options);
    const prepared = await prepareAllow(fresh.context, change, now);
    if (!prepared.changed) {
      throw new Error(`${change.shell} ${JSON.stringify(change.command)} is ${prepared.reason === 'already-allowed' ? 'already allowed' : 'not allowed'} on "${context.target.name}": nothing to sign`);
    }
    // The key held in this page makes no call to the module: the signature starts here.
    at?.('sign');
    return { body: await signDocuments(key, fresh.context, prepared.body, now, check), prepared, notes: fresh.notes, context: fresh.context };
  });
  // The signature is made and the key is locked: the one event of the progress that happens before the network.
  onSigned?.();
  const posted = withPruned(await postSigned(api, signed.context, signed.body), signed.prepared.prunedExpired, signed.prepared.prunedEntries);
  return signed.notes.length === 0 ? posted : { ...posted, readNotes: signed.notes };
}

const withPruned = (result: AllowResult, prunedExpired: number | undefined, prunedEntries: PrunedEntry[] | undefined): AllowResult =>
  prunedExpired === undefined || prunedExpired === 0 ? result : { ...result, prunedExpired, ...(prunedEntries !== undefined ? { prunedEntries } : {}) };

/** The PIN once, then the context of every machine of a batch (one elevation for the whole selection). */
export async function loadContexts(api: AllowApi, machineUuids: string[]): Promise<AllowContext[]> {
  await api.elevate();
  const contexts: AllowContext[] = [];
  for (const uuid of machineUuids) {
    contexts.push(asContext(await api.get(`/allow/${encodeURIComponent(uuid)}`)));
  }
  return contexts;
}

export interface BatchGroupInput {
  context: AllowContext;
  /** What the policy of this machine gets: one entry per distinct shell and text (duplicates are skipped anyway). A renewal replaces the entry its `renewal` names. */
  entries: Array<{ shell: string; command: string; typed?: boolean; renewal?: AllowRenewal; input?: InputDeclaration; actor?: string }>;
  /** The command alias definitions that the entries of this machine use and that the policy lacks (proposed by sets, #388): signed in the SAME body. */
  addAliases?: readonly CommandAlias[];
}

export type BatchOutcome =
  | { status: 'posted'; machine: { uuid: string; name: string }; result: AllowResult }
  /** Every entry of this machine was already allowed: nothing was signed for it. */
  | { status: 'unchanged'; machine: { uuid: string; name: string }; message: string }
  /** Signed, but the post failed (the daemon, the relay ...): the other machines are not affected. `auditNote`: whether that failure was recorded in the audit log (decision 125). */
  | { status: 'failed'; machine: { uuid: string; name: string }; message: string; auditNote?: AuditNote };

interface BatchPlan {
  context: AllowContext;
  /** What was asked for this machine (for the audit line of a failed post). */
  entries: BatchGroupInput['entries'];
  /** Absent: nothing to sign for this machine. */
  body?: PolicyBody;
  /** The command alias definitions this body adds to the table (#388). */
  addedAliases?: CommandAlias[];
  /** Expired entries dropped from that body. */
  prunedExpired?: number;
  prunedEntries?: PrunedEntry[];
}

/**
 * The batch when some entries are renewals: the same rule as `nextPolicyBodyMany` (ONE version, an entry already allowed is skipped, a duplicate counts once,
 * the list limit is checked), with `renew` for the entries that renew. A copy of that loop because the shared one adds, it does not renew.
 */
function nextBodyWithRenewals(current: PolicyBody | undefined, ctx: { target: string; adminKeyId: string; now: number; machineName?: string }, entries: BatchGroupInput['entries'], limits: LifetimeLimits | undefined, addAliases?: readonly CommandAlias[]): { changed: false } | { changed: true; body: PolicyBody; prunedExpired: number; prunedEntries: PolicyEntry[]; addedAliases: CommandAlias[] } {
  // The definitions the entries use travel in the same body: the edit starts from the policy WITH them.
  const { start, added: addedAliases } = withAddedAliases(current, ctx, addAliases);
  const table = effectiveTable(current?.aliases, addAliases);
  let working = start;
  let prunedExpired = 0;
  const prunedEntries: PolicyEntry[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    // Two requests answered by one entry renew it once (a second renewal would bump its generation again).
    const key = `${e.shell}\u0000${e.renewal?.entry ?? e.command}\u0000${e.renewal?.own === true ? e.renewal.peer : ''}\u0000${e.actor ?? ''}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (e.renewal?.own === true && e.renewal.peer === undefined) {
      throw new Error(`the renewal of "${e.renewal.entry}" is in the own list of a peer but the peer is not named: reload the page`);
    }
    const edit = nextPolicyBody(working, ctx, {
      kind: 'allow',
      entry: entryOf(e.shell, e.command, e.renewal, limits === undefined ? undefined : { ...limits }, e.input, e.typed, table, e.actor),
      ...(e.renewal !== undefined ? { renew: true } : {}),
      ...(e.renewal?.own === true ? { peer: e.renewal.peer as string } : {}),
    }, { skipCapCheck: true });
    if (edit.changed) {
      working = edit.body;
      prunedExpired += edit.prunedExpired;
      prunedEntries.push(...edit.prunedEntries);
    }
  }
  if (working === undefined || (working === start && addedAliases.length === 0)) {
    return { changed: false };
  }
  const longest = Math.max(working.defaults.length, ...Object.values(working.peers).map((l) => l.length));
  if (longest > entryCapOf(working)) {
    throw new Error(listCapMessage(longest, entryCapOf(working), ctx.machineName));
  }
  const base = current?.version ?? 0;
  return { changed: true, body: { ...working, version: base + 1, baseVersion: base }, prunedExpired, prunedEntries, addedAliases };
}

/** The definitions the batch signs for one machine, by name: two texts for one name (two sets propose the same alias differently) cannot be signed together, the owner decides one set at a time. */
function definitionsOf(defs: readonly CommandAlias[] | undefined): CommandAlias[] {
  const byName = new Map<string, CommandAlias>();
  for (const d of defs ?? []) {
    const known = byName.get(d.name);
    if (known !== undefined && known.text !== d.text) {
      throw new Error(`two of the selected sets propose <@${d.name}> with different texts (${JSON.stringify(known.text)} and ${JSON.stringify(d.text)}): an alias has one text, so they cannot be signed together. Allow one set at a time (the second then sees the alias as defined, or is refused with the fix)`);
    }
    byName.set(d.name, d);
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Everything that can be refused without a key, for EVERY machine of the batch: nothing is signed for any machine when one refuses (a command the
 * grammar refuses, a list over the limit, a base or a list the pinned key did not sign, a missing identity key). The sentences name the machine.
 */
async function planBatch(groups: BatchGroupInput[], lifetime: LifetimeInput, now: number): Promise<Array<BatchPlan & { check?: DeliveryCheck }>> {
  const limits = parseLifetime(lifetime, now);
  const plans: Array<BatchPlan & { check?: DeliveryCheck }> = [];
  for (const group of groups) {
    const { context } = group;
    try {
      for (const e of group.entries) assertChange(e.shell, e.command);
      await assertBase(context);
      const ctx = { target: context.target.uuid, adminKeyId: context.adminKeyId, now, machineName: context.target.name };
      const addAliases = definitionsOf(group.addAliases);
      // The entries are built with the table they are signed with: the one of the policy plus the definitions this body adds.
      const table = effectiveTable(context.current?.body.aliases, addAliases);
      const edit = group.entries.some((e) => e.renewal !== undefined)
        ? nextBodyWithRenewals(context.current?.body, ctx, group.entries, limits, addAliases)
        : nextPolicyBodyMany(context.current?.body, ctx, group.entries.map((e): PolicyEntry => entryOf(e.shell, e.command, undefined, limits === undefined ? undefined : { ...limits }, e.input, e.typed, table, e.actor)), addAliases);
      if (!edit.changed) {
        plans.push({ context, entries: group.entries });
        continue;
      }
      plans.push({ context, entries: group.entries, body: edit.body, addedAliases: edit.addedAliases, prunedExpired: edit.prunedExpired, prunedEntries: prunedOf(edit.prunedEntries), check: await checkDelivery(context) });
    } catch (e) {
      throw new Error(`on "${context.target.name}": ${(e as Error).message}`);
    }
  }
  return plans;
}

/** What the batch would sign, per machine, without any key: `changed` false means every entry is allowed already. Throws like `signAndSubmitBatch` when a machine refuses. */
export async function prepareBatch(groups: BatchGroupInput[], lifetime: LifetimeInput, now: number): Promise<Array<{ machine: { uuid: string; name: string }; changed: boolean; body?: PolicyBody; addedAliases: CommandAlias[] }>> {
  const plans = await planBatch(groups, lifetime, now);
  return plans.map((p) => ({ machine: { uuid: p.context.target.uuid, name: p.context.target.name }, changed: p.body !== undefined, ...(p.body === undefined ? {} : { body: p.body }), addedAliases: p.addedAliases ?? [] }));
}

/**
 * Several requests allowed at once: ONE policy per machine, signed in a SINGLE unlock of the admin key. Every machine is checked first (nothing is
 * signed if any refuses); then the key is unlocked once, every policy (and inbox document, notice list) is signed, the key is locked, `onSigned` is
 * told, and the policies are posted. A machine whose post fails is reported as `failed` and does not hide the others. A machine whose entries were
 * all allowed already is `unchanged` (nothing signed for it). Throws when nothing at all is to be signed, or on a wrong passphrase.
 */
export function signAndSubmitBatch(api: AllowApi, groups: BatchGroupInput[], lifetime: LifetimeInput, passphrase: string | null, now: number, onSigned?: () => void, options: BatchReadOptions = { copyFor: new Set() }): Promise<BatchOutcome[]> {
  // A refusal of the whole batch (a text, a base, the passphrase) leaves ONE audit line (decision 125); a machine whose post fails is reported below, per machine.
  return trackSigning(() => withFailureReport(api, failedBatch(groups), (at) => signAndSubmitBatchNow(stagedApi(api, at), groups, lifetime, passphrase, now, onSigned, at, options)));
}

/** What a batch asked: the machine when there is one, the command when there is exactly one (several commands are named in the message of the refusal, never merged into a fake command). */
export function failedBatch(groups: Array<Pick<BatchGroupInput, 'entries'> & { context: Pick<AllowContext, 'target'> }>): { action: 'allow'; target?: { uuid: string; name: string }; shell?: string; command?: string } {
  const only = groups.length === 1 ? groups[0] : undefined;
  const entries = groups.flatMap((g) => g.entries);
  const one = entries.length === 1 ? entries[0] : undefined;
  return { action: 'allow', ...(only !== undefined ? { target: { uuid: only.context.target.uuid, name: only.context.target.name } } : {}), ...(one !== undefined ? { shell: one.shell, command: one.command } : {}) };
}

/** `copyFor`: the machines (uuids) the person chose to sign on the copy held here, without reading them; every other machine is read. */
export interface BatchReadOptions {
  copyFor: ReadonlySet<string>;
}

async function signAndSubmitBatchNow(api: AllowApi, groups: BatchGroupInput[], lifetime: LifetimeInput, passphrase: string | null, now: number, onSigned?: () => void, at?: (stage: 'sign') => void, options: BatchReadOptions = { copyFor: new Set() }): Promise<BatchOutcome[]> {
  // Before any key: what the policies can refuse on the copy held here (a text, a list over the limit, a base the pinned key did not sign). What it says is "allowed already" is NOT trusted:
  // only this machine's own policy (installed here) can end the batch without a key; for the others the verified read decides.
  const early = await planBatch(groups, lifetime, now);
  if (groups.every((g) => g.context.toSelf) && early.every((p) => p.body === undefined)) {
    throw new Error(`the selected commands are already allowed on ${early.map((p) => `"${p.context.target.name}"`).join(', ')}: nothing to sign`);
  }
  const bodies = new Map<BatchPlan, AllowPost>();
  at?.('sign');
  // ONE unlock (MACH-174): the key signs the policy-read of every other machine (with the extension: ONE sign-many for all the reads), the batch is built on the bases read, then the
  // key signs every document (ONE sign-many with the extension). The signer is the one admin key of the first machine; a machine pinned to another admin key fails `assertPinnedKey`.
  const signed = await withSignerOrKey(api, passphrase, (groups[0] as BatchGroupInput).context, async (key) => {
    for (const group of groups) assertPinnedKey(key, group.context);
    const fresh = await freshContexts(api, key, groups.map((g) => g.context), options);
    const plans = await planBatch(groups.map((g, i) => ({ ...g, context: (fresh[i] as { context: AllowContext }).context })), lifetime, now);
    const changed = plans.filter((p) => p.body !== undefined);
    if (changed.length === 0) {
      throw new Error(`the selected commands are already allowed on ${plans.map((p) => `"${p.context.target.name}"`).join(', ')} (according to the policy just read): nothing to sign`);
    }
    const posts = await signDocumentsMany(
      key,
      changed.map((plan) => ({ context: plan.context, policyBody: plan.body as PolicyBody, check: (plan as { check: DeliveryCheck }).check })),
      now,
    );
    changed.forEach((plan, i) => bodies.set(plan, posts[i] as AllowPost));
    return { plans, notes: fresh.map((f) => f.notes) };
  });
  const { plans, notes } = signed;
  onSigned?.();
  return Promise.all(
    plans.map(async (plan, i): Promise<BatchOutcome> => {
      const machine = { uuid: plan.context.target.uuid, name: plan.context.target.name };
      const body = bodies.get(plan);
      if (body === undefined) {
        return { status: 'unchanged', machine, message: `the selected commands are already allowed on "${machine.name}": nothing to sign` };
      }
      try {
        const posted = withPruned(await postSigned(api, plan.context, body), plan.prunedExpired, plan.prunedEntries);
        const own = notes[i] ?? [];
        return { status: 'posted', machine, result: own.length === 0 ? posted : { ...posted, readNotes: own } };
      } catch (e) {
        // This machine post failed, the others are not affected: ONE audit line for it (decision 125), with what was allowed there when it is one command.
        const one = plan.entries.length === 1 ? plan.entries[0] : undefined;
        const note = await reportAdminFailure(api, { action: 'allow', target: machine, ...(one !== undefined ? { shell: one.shell, command: one.command } : {}) }, e, 'send');
        return { status: 'failed', machine, message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) };
      }
    }),
  );
}

/**
 * Which path the policy took, in the words of the CLI and with the colour it deserves: the success colour for an installation (directly or here), the warning
 * colour for the relay inbox. The daemon sends the sentence (`deliveryText`); an older daemon does not, and the page words the path itself.
 */
export function deliveryNotice(result: AllowResult): { tone: 'success' | 'warning'; text: string } {
  if (result.deliveryText !== undefined) {
    return result.deliveryText;
  }
  const name = result.target.name;
  if (result.delivery === 'offline') {
    return { tone: 'warning', text: `Signed and recorded here, not delivered yet: ${name} cannot be reached. It gets the policy when you press Retry delivery, or run \`machine admin resend --policy ...\` with the recorded policy file, while it is online` };
  }
  if (result.delivery === 'inbox') {
    return { tone: 'warning', text: `Stored in the relay inbox of ${name}: it installs it at its next poll (within 60 s, or 5 s while it holds a request)` };
  }
  return { tone: 'success', text: result.delivery === 'direct' ? `Delivered directly to ${name}` : `Installed on ${name}` };
}
