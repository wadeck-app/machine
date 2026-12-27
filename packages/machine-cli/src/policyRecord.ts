import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { assertPolicyBody, POLICY_DOMAIN, verifyDocument, type Json, type SignedPolicy } from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';
import { auditLinesNewestFirst } from './activityLogs.js';

// What this machine holds about the policy of ANOTHER machine (policy-read-from-target.md, section 3, work package 1). Three files per target in `<configDir>/policies/`:
//   <uuid>.json            the CACHE: the last policy this machine KNOWS the target installed (acknowledged by the target, or installed on this machine). The only base of an edit.
//   <uuid>.confirmed.json  { version, signature } of the cache: proof that the delivery was acknowledged (written together with the cache).
//   <uuid>.pending.json    the last policy SIGNED here and not acknowledged (queued, offline, refused, handed over): never a base, not in force. `machine admin resend --policy` sends it again.
// A signed policy is written to pending BEFORE its delivery; it becomes the cache only once the delivery is acknowledged (or it is installed here).

export const policiesDir = (configDir: string): string => join(configDir, 'policies');
/** The cache: the last policy known to be installed on that machine (a signed document, not a secret): the base of the next edit. */
export const policyRecordFile = (configDir: string, uuid: string): string => join(policiesDir(configDir), `${uuid}.json`);
export const policyPendingFile = (configDir: string, uuid: string): string => join(policiesDir(configDir), `${uuid}.pending.json`);
const confirmedFile = (configDir: string, uuid: string): string => join(policiesDir(configDir), `${uuid}.confirmed.json`);
const archivedFile = (configDir: string, uuid: string, version: number): string => join(policiesDir(configDir), `${uuid}.archived-v${version}.json`);

const write = (file: string, signed: SignedPolicy): void => writeFileAtomic(file, `${JSON.stringify(signed, null, 2)}\n`, 0o644);

/** A signed policy that is not acknowledged yet: pending, never the base. Written BEFORE the delivery. */
export function recordPending(configDir: string, signed: SignedPolicy): void {
  mkdirSync(policiesDir(configDir), { recursive: true });
  write(policyPendingFile(configDir, signed.body.target), signed);
}

/** The delivery was acknowledged (or the policy was installed on this machine): it is now the cache, the base of the next edit; a pending policy it covers is cleared. */
export function recordInstalled(configDir: string, signed: SignedPolicy): void {
  const uuid = signed.body.target;
  mkdirSync(policiesDir(configDir), { recursive: true });
  // A late acknowledgement of an older document (a retry) never replaces a newer cache.
  let known = -1;
  try {
    if (existsSync(policyRecordFile(configDir, uuid))) {
      known = (JSON.parse(readFileSync(policyRecordFile(configDir, uuid), 'utf8')) as SignedPolicy).body.version;
    }
  } catch {
    // An unreadable cache is replaced by a verified acknowledgement.
  }
  if (known <= signed.body.version) {
    write(policyRecordFile(configDir, uuid), signed);
    writeFileAtomic(confirmedFile(configDir, uuid), `${JSON.stringify({ version: signed.body.version, signature: signed.signature })}\n`, 0o644);
  }
  const pending = policyPendingFile(configDir, uuid);
  if (existsSync(pending)) {
    let version: number | undefined;
    try {
      version = (JSON.parse(readFileSync(pending, 'utf8')) as SignedPolicy).body.version;
    } catch {
      // A pending file nobody can read cannot be compared: it is left where it is, and the reader of it says so.
      return;
    }
    if (version <= signed.body.version) {
      unlinkSync(pending);
    }
  }
}

const COPY_ADVICE = 'this file is only a copy of what the target holds and is never needed to sign. Move it aside (do not delete the only copy of a signed policy): the next edit is then built on version 0, and the target refuses it with its real version if that is wrong. `machine admin policy refresh <machine>` reads the current policy from that machine and replaces this copy (the old file is kept aside, never deleted)';

function parseRecord(file: string, uuid: string, adminPublicKey: string, what: string): SignedPolicy {
  let signed: SignedPolicy;
  try {
    signed = JSON.parse(readFileSync(file, 'utf8')) as SignedPolicy;
    assertPolicyBody(signed.body);
  } catch (e) {
    throw new Error(`${file} is not a valid ${what} (${(e as Error).message}): ${COPY_ADVICE}`);
  }
  if (!verifyDocument(POLICY_DOMAIN, signed.body as unknown as Json, adminPublicKey, signed.signature) || signed.body.target !== uuid) {
    throw new Error(`${file} does not match the admin key of this machine or its machine: ${COPY_ADVICE}`);
  }
  return signed;
}

/** Notices of the migration below (the first read of a legacy record), taken by the readers that can speak. Told once: the move itself is what happens once. */
const notices: string[] = [];
export const takeRecordNotices = (): string[] => notices.splice(0, notices.length);

/**
 * Was the delivery of this version acknowledged? Rule: the audit log holds an `admin-policy-signed` line for this target and version whose delivery is
 * `installed` (this machine) or `acknowledged` (the target answered "installed"). Every other word (`failed`, `inbox`, `offline`, `handed-over`), no line, or a log
 * that cannot be read is NOT a confirmation: when unsure, the record is not a base.
 */
export function deliveryConfirmed(configDir: string, uuid: string, version: number): { confirmed: boolean; why: string } {
  const file = join(configDir, 'audit.log');
  if (!existsSync(file)) {
    return { confirmed: false, why: 'this machine has no audit log, so no delivery of it is known' };
  }
  let words = '';
  try {
    for (const line of auditLinesNewestFirst(file, () => undefined)) {
      if (!line.includes('"admin-policy-signed"')) {
        continue;
      }
      let entry: Record<string, unknown>;
      try {
        entry = auditEntryOf(line);
      } catch {
        continue;
      }
      if (entry['event'] !== 'admin-policy-signed' || entry['target'] !== uuid || entry['version'] !== version) {
        continue;
      }
      const delivery = entry['delivery'];
      if (delivery === 'installed' || delivery === 'acknowledged') {
        return { confirmed: true, why: `the audit log says delivery ${delivery}` };
      }
      words = typeof delivery === 'string' ? delivery : 'unknown';
    }
  } catch (e) {
    return { confirmed: false, why: `the audit log could not be read (${(e as Error).message})` };
  }
  return { confirmed: false, why: words === '' ? 'the audit log has no line for this version' : `the audit log says delivery ${words}, never acknowledged` };
}

/** What the newest `admin-policy-signed` audit line of this target and version says of its delivery: the word (`installed`, `acknowledged`, `inbox`, `offline`, `failed`, `handed-over`) and its cause. Undefined: no such line. Throws when the log cannot be read. */
export function deliveryOf(configDir: string, uuid: string, version: number): { word: string; cause?: string } | undefined {
  const file = join(configDir, 'audit.log');
  if (!existsSync(file)) {
    return undefined;
  }
  for (const line of auditLinesNewestFirst(file, () => undefined)) {
    if (!line.includes('"admin-policy-signed"')) {
      continue;
    }
    let entry: Record<string, unknown>;
    try {
      entry = auditEntryOf(line);
    } catch {
      continue;
    }
    if (entry['event'] !== 'admin-policy-signed' || entry['target'] !== uuid || entry['version'] !== version) {
      continue;
    }
    const word = typeof entry['delivery'] === 'string' ? entry['delivery'] : 'unknown';
    return { word, ...(typeof entry['cause'] === 'string' ? { cause: entry['cause'] } : {}) };
  }
  return undefined;
}

/** The entry of one line of the audit log. A real line is `{ seq, prev, entry, hash }` (appendAudit): the event is inside `entry`. Throws on any other shape (a line without `entry` was not written by the audit log). */
function auditEntryOf(line: string): Record<string, unknown> {
  const inner = (JSON.parse(line) as { entry?: unknown }).entry;
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) {
    throw new Error('not a chained audit line');
  }
  return inner as Record<string, unknown>;
}

function migrateLegacy(configDir: string, uuid: string, signed: SignedPolicy): boolean {
  const confirmed = confirmedFile(configDir, uuid);
  if (existsSync(confirmed)) {
    try {
      const mark = JSON.parse(readFileSync(confirmed, 'utf8')) as { version?: unknown; signature?: unknown };
      if (mark.version === signed.body.version && mark.signature === signed.signature) {
        return true;
      }
    } catch {
      // An unreadable mark proves nothing: the audit log decides below.
    }
  }
  const { confirmed: ok, why } = deliveryConfirmed(configDir, uuid, signed.body.version);
  if (ok) {
    writeFileAtomic(confirmed, `${JSON.stringify({ version: signed.body.version, signature: signed.signature })}\n`, 0o644);
    return true;
  }
  // Never deleted: pending when nothing newer waits there, else archived.
  const pending = policyPendingFile(configDir, uuid);
  const target = existsSync(pending) ? archivedFile(configDir, uuid, signed.body.version) : pending;
  renameSync(policyRecordFile(configDir, uuid), target);
  if (existsSync(confirmed)) {
    unlinkSync(confirmed);
  }
  notices.push(`[warn] the policy v${signed.body.version} that this machine recorded for ${uuid} was never confirmed installed there (${why}): it is no longer used as the base of an edit. It was moved, not deleted, to ${target}. This machine now builds on version 0 for that machine, and it tells its real version if it has another one`);
  return false;
}

/**
 * The CACHE of a machine: the last policy known to be installed there, verified against the pinned admin key. A file written by the old code (it was
 * recorded when SIGNED, whatever happened to the delivery) is checked once against the audit log (`deliveryConfirmed`): without a confirmation it is moved to
 * pending (or archived) and reads as no cache.
 */
export function readPolicyRecord(configDir: string, uuid: string, adminPublicKey: string): SignedPolicy | undefined {
  const file = policyRecordFile(configDir, uuid);
  if (!existsSync(file)) {
    return undefined;
  }
  const signed = parseRecord(file, uuid, adminPublicKey, 'policy record');
  return migrateLegacy(configDir, uuid, signed) ? signed : undefined;
}

/** The last policy signed here and not acknowledged (not in force, never a base), or undefined. */
export function readPendingPolicy(configDir: string, uuid: string, adminPublicKey: string): SignedPolicy | undefined {
  const file = policyPendingFile(configDir, uuid);
  return existsSync(file) ? parseRecord(file, uuid, adminPublicKey, 'pending policy') : undefined;
}

/**
 * One line when a signed policy waits for its delivery: the cause and what the next edit does. Undefined when none.
 * Open question 3 of the spec, INTERIM: warn. Switching to "block" is this function throwing instead of returning the line (its callers print it before the passphrase).
 */
export function pendingNotice(configDir: string, uuid: string, name: string, adminPublicKey: string, cache: SignedPolicy | undefined): string | undefined {
  let pending: SignedPolicy | undefined;
  try {
    pending = readPendingPolicy(configDir, uuid, adminPublicKey);
  } catch (e) {
    return `[warn] ${(e as Error).message}`;
  }
  if (pending === undefined) {
    return undefined;
  }
  const base = cache === undefined ? 'version 0 (nothing known)' : `version ${cache.body.version}`;
  return `[warn] a signed policy v${pending.body.version} for ${name} is pending delivery: it is NOT in force (the target never confirmed it). The next edit is built on ${base}, not on it: if the new one installs first, the pending one becomes obsolete. It is never resent by itself; \`machine admin resend --policy ${policyPendingFile(configDir, uuid)}\` sends it`;
}

/** The sentence before the passphrase when this machine holds no copy of the policy of a machine: the edit is built on version 0. */
export function noCopyNotice(name: string): string {
  return `This machine holds no copy of ${name}'s current policy: building on version 0 (empty). If ${name} already has a policy it will refuse this change and tell its version.`;
}

/**
 * The target refused the pending policy as stale-base (decision Q3 of allow-flow-ux.md): it can never install, so the "signed, waiting" record is dropped. Only the pending file of THIS
 * version goes; a pending file of another version (a newer signature) or one nobody can read stays where it is. Returns whether a file was removed. The cache is never touched.
 */
export function dropPendingVersion(configDir: string, uuid: string, version: number): boolean {
  const pending = policyPendingFile(configDir, uuid);
  if (!existsSync(pending)) {
    return false;
  }
  let found: number;
  try {
    found = (JSON.parse(readFileSync(pending, 'utf8')) as SignedPolicy).body.version;
  } catch {
    return false;
  }
  if (found !== version) {
    return false;
  }
  unlinkSync(pending);
  return true;
}
