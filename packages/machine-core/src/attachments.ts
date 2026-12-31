import { isRecord } from './isRecord.js';

// The rules of file attachments on distributed messages (MACH-347, spec attachments.md). Pure: no I/O, no clock. Every time is in unix seconds, as the `at` of a log command.

/** Protocol constants (spec section 2): every machine must agree on them, so they are not settings. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_NAME_BYTES = 255;
/** Sent as `attachments` on `log-fetch` and `log-entries`: this build delivers the files of a message (spec section 12). */
export const ATTACHMENT_SUPPORT_LEVEL = 1;
/** What a peer sent in that field. Positive knowledge only: absent is "not supported". */
export const saysAttachmentSupport = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= ATTACHMENT_SUPPORT_LEVEL;

/** The refusal of a submit with files when `unproven` (names of target machines) is not empty. `settingsFile`: the log-settings.json of the sender. */
export function attachmentSupportRefusal(unproven: readonly string[], settingsFile: string): { message: string; fix: string } | undefined {
  if (unproven.length === 0) {
    return undefined;
  }
  const names = unproven.join(', ');
  return {
    message: `not known to support attachments: ${names}. A machine on a release without them records the message as failed and stays divergent. Nothing was submitted.`,
    fix: `run \`machine cli update\` on ${names}; wake a sleeping one (\`machine wake <machine>\`), then send again. A machine that can never be updated: \`machine admin revoke <machine>\` on the admin machine, or add its name to "leftAside" in ${settingsFile} (it leaves the log of this machine, and fails on this message if it ever fetches it)`,
  };
}
/** A file that no message references and nothing pins is what a failed submit left (spec section 6). */
const ORPHAN_SECONDS = 3600;
const DAY_SECONDS = 86_400;

export interface Attachment {
  name: string;
  size: number;
  /** 64 lowercase hex. The only part of a descriptor that ever becomes a path. */
  sha256: string;
}

export const isSha256 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function attachmentNameProblem(name: unknown): string | undefined {
  const ok = typeof name === 'string' && name !== '.' && name !== '..' && !/[/\\\p{Cc}]/u.test(name) && name.length > 0 && new TextEncoder().encode(name).length <= MAX_NAME_BYTES;
  return ok ? undefined : `invalid attachment name ${JSON.stringify(name)}: use one file name of 1 to ${MAX_NAME_BYTES} UTF-8 bytes, without "/", "\\" or control character, other than "." and ".."`;
}

export type ParsedAttachments = { ok: true; attachments: Attachment[] } | { ok: false; reason: string };

/** The `attachments` of a message body, strict: nothing is kept of a list with one bad descriptor. */
export function parseAttachments(value: unknown): ParsedAttachments {
  const refuse = (reason: string): ParsedAttachments => ({ ok: false, reason });
  if (!Array.isArray(value)) {
    return refuse('"attachments" must be a list of { name, size, sha256 }');
  }
  if (value.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return refuse(`${value.length} attachments: a message carries at most ${MAX_ATTACHMENTS_PER_MESSAGE}`);
  }
  const attachments: Attachment[] = [];
  const seen = new Set<string>();
  for (const item of value as unknown[]) {
    if (!isRecord(item)) {
      return refuse('an attachment must be an object { name, size, sha256 }');
    }
    const extra = Object.keys(item).find((k) => k !== 'name' && k !== 'size' && k !== 'sha256');
    if (extra !== undefined) {
      return refuse(`an attachment has an unknown field "${extra}"`);
    }
    const { name, size, sha256 } = item;
    const badName = attachmentNameProblem(name);
    if (badName !== undefined) {
      return refuse(badName);
    }
    const key = (name as string).toLowerCase();
    if (seen.has(key)) {
      return refuse(`the attachment name ${JSON.stringify(name)} is used more than once (case is ignored): rename one of the files`);
    }
    seen.add(key);
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0 || size > MAX_ATTACHMENT_BYTES) {
      return refuse(`attachment ${JSON.stringify(name)}: size must be a whole number from 0 to ${MAX_ATTACHMENT_BYTES} bytes, not ${JSON.stringify(size)}`);
    }
    if (!isSha256(sha256)) {
      return refuse(`attachment ${JSON.stringify(name)}: sha256 must be 64 lowercase hex characters`);
    }
    attachments.push({ name: name as string, size, sha256 });
  }
  return { ok: true, attachments };
}

/**
 * The `done` this machine reports (spec section 6): every attachment message up to it has ended here. `queued` is what all the local actor queues still hold, blocked
 * messages included.
 */
export function filesDone(applied: number, queued: readonly { index: number; attachments?: readonly unknown[] }[]): number {
  return queued.reduce((done, m) => ((m.attachments?.length ?? 0) > 0 ? Math.min(done, m.index - 1) : done), applied);
}

export interface FileRef {
  /** Log slot of the message that declares the file. */
  index: number;
  /** `at` of that command. */
  at: number;
}

export interface StoredFile {
  sha256: string;
  /** Declared size: what a part file will take once complete. */
  size: number;
  refs: readonly FileRef[];
  addedAt: number;
}

export type PurgeReason = 'done' | 'age' | 'orphan' | 'size';

export interface PurgeInput {
  files: readonly StoredFile[];
  /** sha256 of the files that stay whatever the limits: queued here, or of a submit not yet applied. */
  pinned: ReadonlySet<string>;
  /** Queued files that give way while the head of another queue needs room: kept against age and done, evicted for size only, and last. */
  soft?: ReadonlySet<string>;
  ownDone: number;
  /** One per registered, non-revoked machine; undefined = never heard from. */
  peerDone: readonly (number | undefined)[];
  keepDays: number;
  maxBytes: number;
  /** Size of the file about to be ingested or fetched, 0 for a plain sweep. */
  incomingBytes: number;
  now: number;
}

export interface PurgePlan {
  remove: { sha256: string; reason: PurgeReason }[];
  /** The incoming bytes (or the pinned files themselves) do not fit under the cap. */
  noRoom: boolean;
}

/** Age of a file for the limits: its newest reference, or its arrival while nothing references it. */
const newestAt = (f: StoredFile): number => (f.refs.length === 0 ? f.addedAt : Math.max(...f.refs.map((r) => r.at)));

function expired(f: StoredFile, input: PurgeInput): PurgeReason | undefined {
  if (f.refs.length === 0) {
    return input.now - f.addedAt > ORPHAN_SECONDS ? 'orphan' : undefined;
  }
  const last = Math.max(...f.refs.map((r) => r.index));
  if (input.ownDone >= last && input.peerDone.every((done) => (done ?? 0) >= last)) {
    return 'done';
  }
  return input.now - newestAt(f) > input.keepDays * DAY_SECONDS ? 'age' : undefined;
}

/** Which files to delete now (spec section 6). Never a pinned one. */
export function purgePlan(input: PurgeInput): PurgePlan {
  const remove: PurgePlan['remove'] = [];
  const evictable: StoredFile[] = [];
  const soft: StoredFile[] = [];
  let total = 0;
  let pinnedBytes = 0;
  for (const f of input.files) {
    if (input.pinned.has(f.sha256)) {
      total += f.size;
      pinnedBytes += f.size;
      continue;
    }
    if (input.soft?.has(f.sha256)) {
      total += f.size;
      soft.push(f);
      continue;
    }
    const reason = expired(f, input);
    if (reason !== undefined) {
      remove.push({ sha256: f.sha256, reason });
      continue;
    }
    total += f.size;
    evictable.push(f);
  }
  // when the incoming file cannot fit even with everything evicted, evicting would lose files for nothing
  const hopeless = input.incomingBytes > 0 && pinnedBytes + input.incomingBytes > input.maxBytes;
  const lastRef = (f: StoredFile): number => Math.max(0, ...f.refs.map((r) => r.index));
  const order = [...evictable.sort((a, b) => newestAt(a) - newestAt(b)), ...soft.sort((a, b) => lastRef(b) - lastRef(a))];
  for (const f of hopeless ? [] : order) {
    if (total + input.incomingBytes <= input.maxBytes) {
      break;
    }
    // a file that takes no room (nothing on disk) frees none
    if (f.size === 0) {
      continue;
    }
    total -= f.size;
    remove.push({ sha256: f.sha256, reason: 'size' });
  }
  return { remove, noRoom: total + input.incomingBytes > input.maxBytes };
}

/** What one registered machine said about a missing file in this round. `unknown-message`: an older build. */
export type BlobAnswer = 'held' | 'absent' | 'unreachable' | 'unknown-message';

/** Whether a missing file of the head message is lost (spec section 5). `answers` has one entry per registered machine, none when this machine has no peer. */
export function lostVerdict(input: { answers: readonly BlobAnswer[]; messageAt: number; keepDays: number; now: number }): boolean {
  const { answers } = input;
  if (answers.includes('held')) {
    return false;
  }
  if (answers.length > 0 && answers.every((a) => a === 'absent')) {
    return true;
  }
  const old = input.now - input.messageAt > input.keepDays * DAY_SECONDS;
  return old && (answers.length === 0 || answers.includes('absent'));
}
