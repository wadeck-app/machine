import { canonicalize, type Json } from './canonical.js';
import { DOCUMENT_SKEW_SECONDS, MAX_DOCUMENT_BYTES, verifyDocumentEnvelope, type DocumentFailure, type DocumentKind, type SignedDocument } from './document.js';

// Peer carriers (peer-fallback.md Part 1, decision 174): a trusted peer keeps sealed, admin-signed documents addressed to OTHER machines and hands them
// on. A carrier cannot open the payload, so it checks only what the envelope shows (shape, pinned admin signature, addressee shape, id, time window).
// Everything here is untrusted input from a peer: strict fixed fields, bounded. No I/O, no timers (the clock is injected).

/** `carry-put` frames per peer and minute (same shape as `MAX_DELIVERS_PER_MINUTE`). */
export const MAX_CARRY_PUTS_PER_MINUTE = 30;
/** The document cap of the relay inbox plus the frame fields. */
export const CARRY_PUT_FRAME_BYTES = MAX_DOCUMENT_BYTES + 512;
/** Documents kept per addressee. */
export const CARRY_MAX_PER_ADDRESSEE = 32;
/** Documents kept in all, and their total size. */
export const CARRY_MAX_DOCUMENTS = 256;
export const CARRY_MAX_BYTES = 4 * 1024 * 1024;

export interface CarryPutFrame {
  type: 'carry-put';
  document: SignedDocument;
}

export const buildCarryPut = (document: SignedDocument): CarryPutFrame => ({ type: 'carry-put', document });

type Fail = { ok: false; message: string };

export function parseCarryPut(message: unknown): { ok: true; document: unknown } | Fail {
  const fail = (m: string): Fail => ({ ok: false, message: `carry-put: ${m}` });
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return fail('the frame must be an object');
  const m: Record<string, unknown> = Object.fromEntries(Object.entries(message));
  for (const key of Object.keys(m)) {
    if (key !== 'type' && key !== 'document') return fail(`unknown field "${key}"`);
  }
  if (m['type'] !== 'carry-put') return fail('type must be "carry-put"');
  const document = m['document'];
  if (typeof document !== 'object' || document === null || Array.isArray(document)) return fail('document must be a signed document ({ body, signature })');
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(message));
  } catch {
    return fail('the frame cannot be serialized');
  }
  if (size > CARRY_PUT_FRAME_BYTES) return fail(`the frame is larger than ${CARRY_PUT_FRAME_BYTES} bytes (the document cap of the relay inbox is ${MAX_DOCUMENT_BYTES})`);
  return { ok: true, document };
}

export interface CarryContext {
  /** The admin public key pinned on this machine. */
  adminPublicKey: string;
  /** Epoch seconds, from this machine's own clock. */
  now: number;
}

export type CarriedCheck =
  | { ok: true; kind: DocumentKind; to: string; id: string; issuedAt: number; expiresAt: number; size: number }
  | { ok: false; reason: DocumentFailure; message: string };

/**
 * What a carrier can verify without opening the payload: the envelope checks of the addressee (shape, size, pinned key, signature, window, one sealed blob),
 * for the addressee the document NAMES. The payload stays the addressee's job.
 */
export function checkCarriedDocument(document: unknown, ctx: CarryContext): CarriedCheck {
  const named = (document as { body?: { to?: unknown } } | null)?.body?.to;
  const checked = verifyDocumentEnvelope(document, { adminPublicKey: ctx.adminPublicKey, selfUuid: typeof named === 'string' ? named : '', now: ctx.now });
  if (!checked.ok) return { ok: false, reason: checked.reason, message: checked.message };
  const { body } = checked;
  return { ok: true, kind: body.kind, to: body.to, id: body.id, issuedAt: body.issuedAt, expiresAt: body.expiresAt, size: Buffer.byteLength(JSON.stringify(document)) };
}

export type CarryPutResult =
  | { status: 'stored'; id: string; to: string; kind: DocumentKind }
  | { status: 'duplicate'; id: string; to: string; kind: DocumentKind }
  | { status: 'refused'; reason: DocumentFailure | 'id-conflict' | 'evicted' | 'quota'; message: string };

interface Held {
  document: SignedDocument;
  to: string;
  id: string;
  kind: DocumentKind;
  issuedAt: number;
  expiresAt: number;
  size: number;
  fingerprint: string;
}

export interface CarryStoreOptions {
  /** True when this machine's directory knows the addressee: documents for unknown addressees are evicted first. */
  isKnownAddressee: (uuid: string) => boolean;
  now: () => number;
}

/**
 * The documents a carrier holds for others. Bounds: 32 per addressee, 256 and 4 MiB in all, 64 KiB each. Order of eviction: the addressee over its own
 * count loses its oldest `issuedAt`; at the global quota, unknown addressees first, then the oldest `issuedAt`. No replace-newer by `issuedAt` and no
 * purge for a revoked addressee (replication-algorithm.md F2, F5). An evicted id is remembered until it expires, so it is not taken again and again (F6).
 */
export class CarryStore {
  private readonly held = new Map<string, Held>();
  private readonly evicted = new Map<string, number>();
  private totalBytes = 0;

  constructor(private readonly options: CarryStoreOptions) {}

  put(document: unknown, ctx: CarryContext): CarryPutResult {
    const checked = checkCarriedDocument(document, ctx);
    if (!checked.ok) return { status: 'refused', reason: checked.reason, message: checked.message };
    const { id, to, kind } = checked;
    this.forgetExpiredEvictions();
    if (this.evicted.has(id)) {
      return { status: 'refused', reason: 'evicted', message: `document ${id} was dropped by this machine's quota earlier and is not taken again before it expires: the carrier is full, the document is still served by other carriers or the relay inbox` };
    }
    const signed = document as SignedDocument;
    const fingerprint = canonicalize(signed as unknown as Json);
    const existing = this.held.get(id);
    if (existing) {
      if (existing.fingerprint === fingerprint) return { status: 'duplicate', id, to, kind };
      return { status: 'refused', reason: 'id-conflict', message: `document id ${id} is already held with different bytes: one of the two is not what the admin signed, the first copy is kept` };
    }
    this.held.set(id, { document: signed, to, id, kind, issuedAt: checked.issuedAt, expiresAt: checked.expiresAt, size: checked.size, fingerprint });
    this.totalBytes += checked.size;
    while (this.countOf(to) > CARRY_MAX_PER_ADDRESSEE) {
      if (this.evictOldest([...this.held.values()].filter((h) => h.to === to), id)) return this.quota(id);
    }
    while (this.held.size > CARRY_MAX_DOCUMENTS || this.totalBytes > CARRY_MAX_BYTES) {
      const unknown = [...this.held.values()].filter((h) => !this.options.isKnownAddressee(h.to));
      if (this.evictOldest(unknown.length > 0 ? unknown : [...this.held.values()], id)) return this.quota(id);
    }
    return { status: 'stored', id, to, kind };
  }

  private quota(id: string): CarryPutResult {
    return { status: 'refused', reason: 'quota', message: `document ${id} was not kept: this carrier is full of documents that are all newer (limits: ${CARRY_MAX_PER_ADDRESSEE} per addressee, ${CARRY_MAX_DOCUMENTS} documents, ${CARRY_MAX_BYTES} bytes)` };
  }

  /** Evicts the oldest `issuedAt` of the candidates (then the smallest id, so the choice is stable). True when it was the document just added. */
  private evictOldest(candidates: Held[], freshId: string): boolean {
    const victim = candidates.reduce((a, b) => (b.issuedAt < a.issuedAt || (b.issuedAt === a.issuedAt && b.id < a.id) ? b : a));
    this.remove(victim.id);
    this.evicted.set(victim.id, victim.expiresAt);
    return victim.id === freshId;
  }

  private remove(id: string): void {
    const h = this.held.get(id);
    if (!h) return;
    this.held.delete(id);
    this.totalBytes -= h.size;
  }

  private forgetExpiredEvictions(): void {
    const limit = this.options.now() - DOCUMENT_SKEW_SECONDS;
    for (const [id, expiresAt] of this.evicted) if (limit > expiresAt) this.evicted.delete(id);
  }

  /** Drops what expired (the same rule as the addressee: expiresAt plus the skew). Nothing else is ever dropped here. */
  sweep(): { expired: number } {
    const limit = this.options.now() - DOCUMENT_SKEW_SECONDS;
    let expired = 0;
    for (const h of [...this.held.values()]) {
      if (limit > h.expiresAt) {
        this.remove(h.id);
        expired += 1;
      }
    }
    this.forgetExpiredEvictions();
    return { expired };
  }

  private countOf(to: string): number {
    let n = 0;
    for (const h of this.held.values()) if (h.to === to) n += 1;
    return n;
  }

  count(to?: string): number {
    return to === undefined ? this.held.size : this.countOf(to);
  }

  bytes(): number {
    return this.totalBytes;
  }

  has(id: string): boolean {
    return this.held.has(id);
  }

  evictedIds(): string[] {
    return [...this.evicted.keys()];
  }

  /** The signed documents as received, untouched. */
  list(): SignedDocument[] {
    return [...this.held.values()].map((h) => h.document);
  }
}
