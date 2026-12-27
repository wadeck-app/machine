import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalize, checkAdminKeyCopy, parseAdminKeyCopyText, SHARED_COPY_ITERATIONS, type AdminKeyEnvelope, type Json } from '@wadeck-app/machine-core';
import { adminKeyFile, adminPinFile, readAdminPin, type AdminPin } from './admin.js';
import { copyCode, readPendingStore } from './adminKeyPending.js';
import { readDaemonState } from './daemonPortFile.js';
import { withFileLock } from './fsutil.js';
import { SECRETS_DIRNAME } from './paths.js';
import { FileAuditLog } from './stores.js';

// WP2 of admin-key-distribution.md (decision 177): the encrypted admin key file travels INSIDE the approval of an enrollment and is stored by the new machine.
// It changes no right and widens no policy: the copy is not trusted before the passphrase opens it, and the pinned admin PUBLIC key stays what decides
// whether it is the right one. Nothing here reads a passphrase, and no message or audit line carries the ciphertext, salt, iv or hint (hard rule 8).

/** What happened to the copy on the receiving machine. */
export type CopyOutcome =
  | { kind: 'stored' }
  /** The same content was already here (or the approval carried none and a file exists): nothing changed. */
  | { kind: 'already-here' }
  /** A file for the same admin key but with other bytes exists: kept, the copy was not stored. */
  | { kind: 'kept-different' }
  /** A file exists that is not a valid file for the pinned admin key (another key, damaged): kept, the copy was not stored. */
  | { kind: 'refused-existing'; reason: string }
  /** The approval carried no copy and this machine has none. */
  | { kind: 'absent' }
  /** The file could not be written (disk, permissions). */
  | { kind: 'failed'; reason: string };

export type CopyState = CopyOutcome['kind'];

const GET_A_COPY = 'a machine that holds the file sends one with `machine admin share-key --to <this machine>`, then `machine admin key accept` here';

/**
 * Approver side: the envelope of the key file of THIS machine, as it is, for the approval. Undefined when this machine has no file (the approval is then
 * built as before, and the caller says the new machine will not hold a copy). Throws with the file name and the fix when the file is there but is not a
 * valid copy of the pinned key: it must not be sent, and nothing has been signed yet when this runs.
 */
export function adminKeyFileForApproval(configDir: string, pin: AdminPin): AdminKeyEnvelope | undefined {
  const file = adminKeyFile(configDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw new Error(`cannot read ${file}: ${(e as Error).message}. Nothing was signed or sent: fix the permissions of the file, then approve again`);
  }
  try {
    return parseAdminKeyCopyText(text, pin.adminPublicKey);
  } catch (e) {
    throw new Error(`the encrypted admin key ${file} cannot be sent to the new machine: ${(e as Error).message}. Nothing was signed or sent: restore the file from another machine that holds it, then approve again`);
  }
}

function writeNew(file: string, text: string, configDir: string): void {
  mkdirSync(join(configDir, SECRETS_DIRNAME), { recursive: true, mode: 0o700 });
  // A complete file under a temporary name, then a link: no half-written key file, and a file that appeared meanwhile is never overwritten.
  const temp = `${file}.${process.pid}.tmp`;
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(temp, file);
  } finally {
    unlinkSync(temp);
  }
}

/**
 * Receiver side, after the human confirmed the final code: store the copy of the approval, only when this machine has no file, never overwriting.
 * `envelope` was already checked by `checkApproval`; it is checked again here against the pin (the writer never trusts its caller). Throws only for a copy of
 * another key (a caller bug: `checkApproval` refuses it first); every other problem is an outcome, because the enrollment itself is done by then.
 */
export function storeAdminKeyCopy(configDir: string, envelope: AdminKeyEnvelope | undefined, pin: AdminPin): CopyOutcome {
  const file = adminKeyFile(configDir);
  if (envelope === undefined) {
    return existsSync(file) ? { kind: 'already-here' } : { kind: 'absent' };
  }
  checkAdminKeyCopy(envelope, pin.adminPublicKey);
  if (existsSync(file)) {
    let existing: unknown;
    try {
      existing = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      return { kind: 'refused-existing', reason: e instanceof SyntaxError ? 'it is not valid JSON' : (e as Error).message };
    }
    if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) {
      return { kind: 'refused-existing', reason: 'it is not an admin key file' };
    }
    if (canonicalize(existing as Json) === canonicalize(envelope as unknown as Json)) {
      return { kind: 'already-here' };
    }
    if ((existing as { publicKey?: unknown }).publicKey === envelope.publicKey) {
      return { kind: 'kept-different' };
    }
    return { kind: 'refused-existing', reason: 'it holds another admin key than the pinned one' };
  }
  try {
    writeNew(file, `${JSON.stringify(envelope, null, 2)}\n`, configDir);
  } catch (e) {
    return { kind: 'failed', reason: (e as Error).message };
  }
  return { kind: 'stored' };
}

/** The line the human reads (and the JSON `text`): `[ok]` or `[warn]`, with the fix. Never the content of the file. */
export function describeCopyOutcome(outcome: CopyOutcome, configDir: string): { state: CopyState; text: string } {
  const file = adminKeyFile(configDir);
  const text = ((): string => {
    switch (outcome.kind) {
      case 'stored':
        return `[ok] encrypted admin key stored: ${file} (the admin passphrase was not asked and never travelled; it opens this file)`;
      case 'already-here':
        // Nothing changed and nothing is missing: no line (the first machine of a network approves itself and holds the file already).
        return '';
      case 'kept-different':
        return `[warn] ${file} already holds an encrypted file of the same admin key with other bytes than the copy the approval carried: it was KEPT and the copy was not stored. If you do not know its passphrase, replace it by hand with the file of the machine that created the key`;
      case 'refused-existing':
        return `[warn] ${file} exists but ${outcome.reason}: it was KEPT and the copy of the approval was not stored. Move it away and copy the right file by hand from a machine that holds it, or ask for a new approval`;
      case 'absent':
        return `[warn] no encrypted admin key was received: this machine cannot sign or introduce (machine admin approve, allow, invite). The approving machine sent none (an older build, or it holds no file). Ask a machine that holds it to run machine admin share-key --to <this machine> (${GET_A_COPY}), or copy ${file} by hand`;
      case 'failed':
        return `[warn] the encrypted admin key could not be stored: ${outcome.reason}. The enrollment is complete without it: this machine cannot sign or introduce. Fix ${join(configDir, SECRETS_DIRNAME)}, or copy ${file} by hand from a machine that holds it`;
    }
  })();
  return { state: outcome.kind, text };
}

/**
 * The audit line of a copy that arrived with an approval: ids and the result only, never the file, the hint or the passphrase. The audit log of a RUNNING
 * daemon keeps its chain head in memory (a second writer would break it), so then no line is written and the answer says so: never silent. Returns that
 * sentence, or undefined when the line was written (or there is nothing to record).
 */
export function recordCopyAudit(configDir: string, outcome: CopyOutcome, adminKeyId: string, nowSeconds: number): string | undefined {
  if (outcome.kind === 'already-here') {
    return undefined;
  }
  const event = outcome.kind === 'stored' ? 'admin-key-copy-received' : outcome.kind === 'absent' ? 'admin-key-copy-absent' : 'admin-key-copy-refused';
  const entry = { ts: new Date(nowSeconds * 1000).toISOString(), event, via: 'enrollment', adminKeyId, result: outcome.kind } as Record<string, Json>;
  const daemon = readDaemonState(configDir);
  if (daemon.running) {
    return `the audit line "${event}" was not written: the daemon of this machine is running (pid ${daemon.pid}) and owns the audit log. Stop it (machine stop) and run machine audit verify if you need the trace`;
  }
  try {
    const log = join(configDir, 'audit.log');
    withFileLock(log, () => new FileAuditLog(log).write(entry));
  } catch (e) {
    return `the audit line "${event}" could not be written: ${(e as Error).message}. The enrollment itself is done`;
  }
  return undefined;
}

export interface CopyStatus {
  state: 'present' | 'absent' | 'mismatch' | 'unreadable' | 'unpinned';
  text: string;
}

/** `machine status`: whether THIS machine holds the encrypted admin key. Reads the header only (never the passphrase) and never shows the content. Undefined when there is nothing to say. */
export function adminKeyCopyStatus(configDir: string): CopyStatus | undefined {
  const file = adminKeyFile(configDir);
  const hasFile = existsSync(file);
  if (!existsSync(adminPinFile(configDir))) {
    if (!hasFile) {
      return undefined;
    }
    return { state: 'unpinned', text: `[warn] admin key copy: ${file} exists but no admin key is pinned on this machine, so it cannot be checked: pin the admin key (machine admin pin) or remove the file` };
  }
  let pin: AdminPin;
  try {
    pin = readAdminPin(configDir);
  } catch (e) {
    return { state: 'unreadable', text: `[warn] admin key copy: not checked because the pin cannot be read: ${(e as Error).message}` };
  }
  if (!hasFile) {
    return { state: 'absent', text: `admin key copy: absent (this machine cannot sign or introduce; a copy arrives with the approval when it is enrolled through a machine that holds the admin key, or ${GET_A_COPY})` };
  }
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    return { state: 'unreadable', text: `[warn] admin key copy: ${file} cannot be read: ${(e as Error).message}` };
  }
  try {
    const raw = JSON.parse(text) as { publicKey?: unknown } | null;
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw) && typeof raw.publicKey === 'string' && raw.publicKey !== pin.adminPublicKey) {
      return { state: 'mismatch', text: `[warn] admin key copy: ${file} holds another admin key than the pinned ${pin.adminKeyId}: it cannot sign for this network. Replace it with the file of the machine that created the key` };
    }
    parseAdminKeyCopyText(text, pin.adminPublicKey);
  } catch (e) {
    const detail = e instanceof SyntaxError ? 'it is not valid JSON' : (e as Error).message;
    return { state: 'unreadable', text: `[warn] admin key copy: ${file} is not usable (${detail}): copy it again from a machine that holds it` };
  }
  const iterations = parseAdminKeyCopyText(text, pin.adminPublicKey).kdf.iterations;
  const lowCost = iterations < SHARED_COPY_ITERATIONS ? `; ${iterations} KDF iterations, a copy sent to another machine needs ${SHARED_COPY_ITERATIONS}: run machine admin key reencrypt first` : `; ${iterations} KDF iterations`;
  return { state: 'present', text: `admin key copy: present (admin key ${pin.adminKeyId}${lowCost}; the passphrase is not checked here)` };
}

/** `machine status`: one [warn] per encrypted admin key copy that WAITS for a human (never applied by itself). A damaged store is a [warn] too, never an empty list. */
export function pendingCopyLines(configDir: string): string[] {
  try {
    return readPendingStore(configDir).pending.map(
      (p) => `[warn] an encrypted admin key copy is waiting on this machine (code ${copyCode(p)}, ${p.file.kdf.iterations} KDF iterations): machine admin key accept ${copyCode(p)} to store it, or machine admin key reject ${copyCode(p)}`,
    );
  } catch (e) {
    return [`[warn] pending admin key copies could not be read: ${(e as Error).message}`];
  }
}
