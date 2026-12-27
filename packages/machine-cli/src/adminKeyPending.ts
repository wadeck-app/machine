import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminKeyCopyShortCode, canonicalize, checkAdminKeyCopy, type AdminKeyEnvelope, type Json } from '@wadeck-app/machine-core';
import { adminKeyFile } from './admin.js';
import { withFileLock, writeFileAtomic } from './fsutil.js';
import { SECRETS_DIRNAME } from './paths.js';

// WP4 of admin-key-distribution.md (decision 177): an `admin-key-copy` document that verified is kept PENDING here until a human accepts it. The store holds the
// ENCRYPTED file (the same protection as admin.key.json: `_secrets_/`, 0600), so it lives next to the key file; it holds no passphrase and no clear key.
// Never applied by itself: only `machine admin key accept` writes the key file.

/** More pending copies than this are refused: only the admin key signs one, so this is a mistake or a loop of a sender, never a crowd. */
export const MAX_PENDING_COPIES = 8;
export interface PendingCopy {
  /** The id of the document (22 characters of base64url, wire id). A person types its short code (`copyCode`) or this id: `machine admin key accept <code|id>`. */
  id: string;
  /** The uuid of the sending machine, as the document claims it (null: the sender has no identity). */
  from: string | null;
  adminKeyId: string;
  /** Epoch seconds. */
  receivedAt: number;
  file: AdminKeyEnvelope;
}

export interface PendingStore {
  pending: PendingCopy[];
}

export function pendingStoreFile(configDir: string): string {
  return join(configDir, SECRETS_DIRNAME, 'admin-key-copy.pending.json');
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads the store. An absent file is an empty store; a damaged one is an error naming the file and the fix, never read as empty (a copy would vanish silently). */
export function readPendingStore(configDir: string): PendingStore {
  const file = pendingStoreFile(configDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { pending: [] };
    }
    throw new Error(`cannot read ${file}: ${(e as Error).message}. Fix its permissions; pending admin key copies are not shown until it can be read`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON: it is damaged. Delete it (the pending copies in it are lost: ask the sender to run \`machine admin share-key --to <this machine> --resend\` again)`);
  }
  if (!isObject(raw) || raw.v !== 1 || !Array.isArray(raw.pending)) {
    throw new Error(`${file} does not have the expected content: it is damaged or comes from a newer machine (update machine). Delete it if it is damaged (pending copies are lost: the sender can send them again)`);
  }
  const pending = raw.pending.map((entry): PendingCopy => {
    if (!isObject(entry) || typeof entry.id !== 'string' || typeof entry.adminKeyId !== 'string' || typeof entry.receivedAt !== 'number' || !isObject(entry.file) || (entry.from !== null && typeof entry.from !== 'string')) {
      throw new Error(`${file} holds an entry that is not a pending admin key copy: it is damaged. Delete the file (pending copies are lost: the sender can send them again)`);
    }
    return { id: entry.id, from: entry.from as string | null, adminKeyId: entry.adminKeyId, receivedAt: entry.receivedAt, file: entry.file as unknown as AdminKeyEnvelope };
  });
  return { pending };
}

function writeStore(configDir: string, store: PendingStore): void {
  mkdirSync(join(configDir, SECRETS_DIRNAME), { recursive: true, mode: 0o700 });
  writeFileAtomic(pendingStoreFile(configDir), `${JSON.stringify({ v: 1, pending: store.pending }, null, 2)}\n`, 0o600);
}

const locked = <T>(configDir: string, run: () => T): T => {
  mkdirSync(join(configDir, SECRETS_DIRNAME), { recursive: true, mode: 0o700 });
  return withFileLock(pendingStoreFile(configDir), run);
};

export type AddResult = 'added' | 'already-pending';

/** Keeps a copy pending. The same id twice is idempotent (a replay by the relay of a copy the human rejected is pending again: it needs a human, so it is a nuisance, not a right). Throws when the store is full. */
export function addPendingCopy(configDir: string, copy: PendingCopy, _now: number): AddResult {
  return locked(configDir, () => {
    const store = readPendingStore(configDir);
    if (store.pending.some((p) => p.id === copy.id)) {
      return 'already-pending';
    }
    if (store.pending.length >= MAX_PENDING_COPIES) {
      throw new Error(
        `admin key copy refused (pending-full): ${MAX_PENDING_COPIES} copies are already waiting on this machine. Run \`machine admin key\` to list them, then \`machine admin key accept <id>\` or \`machine admin key reject <id>\` for each; the sender can send this one again`,
      );
    }
    writeStore(configDir, { pending: [...store.pending, copy] });
    return 'added';
  });
}

/** A refusal of `machine admin key`: the cause and the command that fixes it (printed as `[fail] cause`, `Fix: fix`, `Details: log`). */
export class KeyCopyRefusal extends Error {
  constructor(
    message: string,
    readonly fix: string,
  ) {
    super(message);
    this.name = 'KeyCopyRefusal';
  }
}

/** What a person reads and types for a waiting copy: 10 letters and digits (no - or _), see `adminKeyCopyShortCode`. The 22-character id stays accepted. */
export const copyCode = (copy: Pick<PendingCopy, 'id'>): string => adminKeyCopyShortCode(copy.id);

/**
 * One pending copy by its full id, a unique prefix of it, or a unique prefix of its short code (4 characters or more, the code is case-insensitive). Throws a
 * `KeyCopyRefusal` naming the codes that wait when none or several match.
 */
export function findPendingCopy(configDir: string, reference: string, verb: 'accept' | 'reject' = 'accept'): PendingCopy {
  const { pending } = readPendingStore(configDir);
  if (pending.length === 0) {
    throw new KeyCopyRefusal('no admin key copy is waiting on this machine', 'ask the sender to run `machine admin share-key --to <this machine>`; `machine admin key` lists what waits');
  }
  const exact = pending.filter((p) => p.id === reference);
  if (exact.length === 1) {
    return exact[0] as PendingCopy;
  }
  const wanted = reference.toLowerCase();
  const matches = reference.length >= 4 ? pending.filter((p) => p.id.startsWith(reference) || copyCode(p).startsWith(wanted)) : [];
  if (matches.length === 1) {
    return matches[0] as PendingCopy;
  }
  const codes = pending.map(copyCode).join(', ');
  if (matches.length > 1) {
    throw new KeyCopyRefusal(`"${reference}" matches ${matches.length} waiting copies (codes: ${codes})`, `machine admin key ${verb} <code> with more characters, up to the whole code (${matches.map(copyCode).join(', ')})`);
  }
  throw new KeyCopyRefusal(`no waiting copy matches "${reference}" (waiting: ${codes})`, `give a code of at least 4 characters, or run \`machine admin key ${verb}\` with no code to pick from the list`);
}

/** Removes a copy from the pending list. Idempotent for a copy that is already gone. */
export function dropPendingCopy(configDir: string, id: string): void {
  locked(configDir, () => {
    writeStore(configDir, { pending: readPendingStore(configDir).pending.filter((p) => p.id !== id) });
  });
}

export type KeyFileState = 'absent' | 'same' | 'differs' | 'unreadable';

/** What this machine holds at `_secrets_/admin.key.json` compared with `envelope`: nothing, the same bytes (canonical JSON), or something else (including a damaged file). */
export function keyFileState(configDir: string, envelope: AdminKeyEnvelope): { state: KeyFileState; reason?: string } {
  const file = adminKeyFile(configDir);
  if (!existsSync(file)) {
    return { state: 'absent' };
  }
  let existing: unknown;
  try {
    existing = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return { state: 'unreadable', reason: e instanceof SyntaxError ? 'it is not valid JSON' : (e as Error).message };
  }
  if (!isObject(existing)) {
    return { state: 'unreadable', reason: 'it is not an admin key file' };
  }
  return canonicalize(existing as Json) === canonicalize(envelope as unknown as Json) ? { state: 'same' } : { state: 'differs' };
}

/** The checks a pending copy must still pass when it is accepted (the pin may have changed since it arrived). */
export function recheckPendingCopy(copy: PendingCopy, adminPublicKey: string): AdminKeyEnvelope {
  return checkAdminKeyCopy(copy.file, adminPublicKey);
}
