import { canonicalize, type Json } from './canonical.js';
import { parseCarryAck, verifyCarryAck, type CarryAck } from './carryAck.js';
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

/** Signed acks kept (until their document expires plus 2 skews) and evicted ids remembered (carriers.md 3.2). */
export const CARRY_MAX_ACKS = 256;
export const CARRY_MAX_EVICTED = 1024;
/** Ids a `carry-have` may list, and acks it may carry (decision 174 Q7). */
export const CARRY_HAVE_MAX_HELD = 128;
export const CARRY_HAVE_MAX_ACKS = 128;

export interface CarryPutFrame {
  type: 'carry-put';
  document: SignedDocument;
}

export const buildCarryPut = (document: SignedDocument): CarryPutFrame => ({ type: 'carry-put', document });

type Fail = { ok: false; message: string };

export function parseCarryPut(message: unknown): { ok: true; document: unknown } | Fail {
  const fail = (m: string): Fail => ({ ok: false, message: `carry-put: ${m}` });
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return fail('the frame must be an object');
  }
  const m: Record<string, unknown> = Object.fromEntries(Object.entries(message));
  for (const key of Object.keys(m)) {
    if (key !== 'type' && key !== 'document') {
      return fail(`unknown field "${key}"`);
    }
  }
  if (m['type'] !== 'carry-put') {
    return fail('type must be "carry-put"');
  }
  const document = m['document'];
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    return fail('document must be a signed document ({ body, signature })');
  }
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(message));
  } catch {
    return fail('the frame cannot be serialized');
  }
  if (size > CARRY_PUT_FRAME_BYTES) {
    return fail(`the frame is larger than ${CARRY_PUT_FRAME_BYTES} bytes (the document cap of the relay inbox is ${MAX_DOCUMENT_BYTES})`);
  }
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

/** What an envelope check gives the store (carriers.md D-C22): the document kind is any string, so a kind of another module (a task, a queue event) can be held. */
export type CarryEnvelopeCheck =
  | { ok: true; kind: string; to: string; id: string; issuedAt: number; expiresAt: number; size: number; origin?: string }
  | { ok: false; reason: string; message: string };

/** Which kinds the store keeps (carriers.md D-C8, D-C12). */
export interface CarryKindRules {
  /** Evicted last; a store full of them answers `quota` instead of dropping one (D-C12). Default: `revocation`, `policy-op`. */
  protected?: readonly string[];
  /** Refused with `not-carried` (D-C8). Default: `admin-key-copy`. */
  notCarried?: readonly string[];
  /**
   * Evicted before every other unprotected kind (a kind any machine may send, such as `app-message`): it never pushes out an admin document, and a new
   * one into a store full of other documents is refused `quota`. Default: none.
   */
  expendable?: readonly string[];
}

export const CARRY_PROTECTED_KINDS: readonly string[] = ['revocation', 'policy-op'];
export const CARRY_NOT_CARRIED_KINDS: readonly string[] = ['admin-key-copy'];

/** The bounds of the store. Defaults are the constants above; lower values are for tests and for a module that needs less. */
export interface CarryCaps {
  perAddressee?: number;
  documents?: number;
  bytes?: number;
  /** Documents kept per ORIGIN (the envelope check names it, kinds signed by a machine): over it the new one is refused `origin-quota`, nothing is evicted. Default: no limit. */
  perOrigin?: number;
}

/**
 * What a carrier can verify without opening the payload: the envelope checks of the addressee (shape, size, pinned key, signature, window, one sealed blob),
 * for the addressee the document NAMES. The payload stays the addressee's job.
 */
export function checkCarriedDocument(document: unknown, ctx: CarryContext): CarriedCheck {
  const named = (document as { body?: { to?: unknown } } | null)?.body?.to;
  const checked = verifyDocumentEnvelope(document, { adminPublicKey: ctx.adminPublicKey, selfUuid: typeof named === 'string' ? named : '', now: ctx.now });
  if (!checked.ok) {
    return { ok: false, reason: checked.reason, message: checked.message };
  }
  const { body } = checked;
  return { ok: true, kind: body.kind, to: body.to, id: body.id, issuedAt: body.issuedAt, expiresAt: body.expiresAt, size: Buffer.byteLength(JSON.stringify(document)) };
}

export type CarryPutResult =
  | { status: 'stored'; id: string; to: string; kind: string }
  | { status: 'duplicate'; id: string; to: string; kind: string }
  | { status: 'refused'; reason: DocumentFailure | 'id-conflict' | 'evicted' | 'quota' | 'acked' | 'not-carried' | (string & {}); message: string };

export type CarryAckResult =
  | { status: 'dropped'; id: string }
  | { status: 'tombstoned'; id: string }
  | { status: 'ignored'; reason: 'invalid' | 'unverifiable' | 'expired' | 'duplicate'; message: string };

/** What `serialize` gives and `restore` reads: JSON-safe, sealed documents and signed acks only (nothing secret). */
export interface CarrySnapshot {
  documents: SignedDocument[];
  acks: CarryAck[];
  /** `[id, expiresAt]` pairs. */
  evicted: Array<[string, number]>;
}

export interface CarryRestoreReport {
  documents: number;
  acks: number;
  dropped: number;
  /** One `cause (count)` entry per cause of a dropped entry. */
  causes: string[];
}

const ackKey = (to: string, id: string): string => `${to}:${id}`;

interface Held {
  document: SignedDocument;
  to: string;
  id: string;
  kind: string;
  origin?: string;
  issuedAt: number;
  expiresAt: number;
  size: number;
  fingerprint: string;
}

export interface CarryStoreOptions {
  /** True when this machine's directory knows the addressee: documents for unknown addressees are evicted first. */
  isKnownAddressee: (uuid: string) => boolean;
  /**
   * True when the addressee is revoked here: its documents stay held (a later re-registration needs them, F5) but are never offered, wanted or listed.
   * Omitted = no addressee is revoked.
   */
  isRevokedAddressee?: (uuid: string) => boolean;
  now: () => number;
  /** The envelope check, with the same contract as `checkCarriedDocument` (the default). Injected so a module with its own kinds reuses the store. */
  verifyEnvelope?: (document: unknown, ctx: CarryContext) => CarryEnvelopeCheck;
  kindRules?: CarryKindRules;
  caps?: CarryCaps;
}

/**
 * The documents a carrier holds for others. Bounds: 32 per addressee, 256 and 4 MiB in all, 64 KiB each. Order of eviction: protected kinds (revocation,
 * policy-op) are never evicted while an unprotected document can go (D-C12); among the others, the addressee over its own count loses its oldest
 * `issuedAt`; at the global quota, unknown addressees first, then the oldest `issuedAt`. When only protected documents could go, the new one is refused
 * `quota` (and not remembered as evicted: it is taken once room exists). No replace-newer by `issuedAt` and no
 * purge for a revoked addressee (replication-algorithm.md F2, F5). An evicted id is remembered until it expires, so it is not taken again and again (F6).
 */
export class CarryStore {
  private readonly held = new Map<string, Held>();
  private readonly evicted = new Map<string, number>();
  /** Tombstones: the verified acks, keyed by addressee and id (an ack of one machine never shadows another's). */
  private readonly acked = new Map<string, CarryAck>();
  private totalBytes = 0;

  private readonly protectedKinds: ReadonlySet<string>;
  private readonly notCarried: ReadonlySet<string>;
  private readonly expendable: ReadonlySet<string>;
  private readonly perOrigin: number | undefined;
  private readonly perAddressee: number;
  private readonly maxDocuments: number;
  private readonly maxBytes: number;

  constructor(private readonly options: CarryStoreOptions) {
    this.protectedKinds = new Set(options.kindRules?.protected ?? CARRY_PROTECTED_KINDS);
    this.notCarried = new Set(options.kindRules?.notCarried ?? CARRY_NOT_CARRIED_KINDS);
    this.expendable = new Set(options.kindRules?.expendable ?? []);
    this.perOrigin = options.caps?.perOrigin;
    this.perAddressee = options.caps?.perAddressee ?? CARRY_MAX_PER_ADDRESSEE;
    this.maxDocuments = options.caps?.documents ?? CARRY_MAX_DOCUMENTS;
    this.maxBytes = options.caps?.bytes ?? CARRY_MAX_BYTES;
  }

  put(document: unknown, ctx: CarryContext): CarryPutResult {
    const verify: (document: unknown, ctx: CarryContext) => CarryEnvelopeCheck = this.options.verifyEnvelope ?? checkCarriedDocument;
    const checked = verify(document, ctx);
    if (!checked.ok) {
      return { status: 'refused', reason: checked.reason, message: checked.message };
    }
    const { id, to, kind } = checked;
    if (this.notCarried.has(kind)) {
      return { status: 'refused', reason: 'not-carried', message: `documents of kind "${kind}" are never carried by a peer (carriers.md D-C8): they go from the admin machine to the addressee only` };
    }
    this.forgetExpiredEvictions();
    if (this.acked.has(ackKey(to, id))) {
      return { status: 'refused', reason: 'acked', message: `document ${id} was acknowledged by its addressee ${to} (installed there): it is not stored again, this is not an error` };
    }
    if (this.evicted.has(id)) {
      return { status: 'refused', reason: 'evicted', message: `document ${id} was dropped by this machine's quota earlier and is not taken again before it expires: the carrier is full, the document is still served by other carriers or the relay inbox` };
    }
    const signed = document as SignedDocument;
    const fingerprint = canonicalize(signed as unknown as Json);
    const existing = this.held.get(id);
    if (existing) {
      if (existing.fingerprint === fingerprint) {
        return { status: 'duplicate', id, to, kind };
      }
      return { status: 'refused', reason: 'id-conflict', message: `document id ${id} is already held with different bytes: one of the two is not what the admin signed, the first copy is kept` };
    }
    if (this.perOrigin !== undefined && checked.origin !== undefined && this.countOfOrigin(checked.origin) >= this.perOrigin) {
      return {
        status: 'refused',
        reason: 'origin-quota',
        message: `document ${id} was not kept: this carrier already holds ${this.perOrigin} documents from machine ${checked.origin} (the per-origin limit, so one machine cannot fill the carrier). They leave when their addressees acknowledge them or they expire: the sender keeps it in its outbox and retries, or another carrier takes it`,
      };
    }
    this.held.set(id, { document: signed, to, id, kind, ...(checked.origin === undefined ? {} : { origin: checked.origin }), issuedAt: checked.issuedAt, expiresAt: checked.expiresAt, size: checked.size, fingerprint });
    this.totalBytes += checked.size;
    while (this.countOf(to) > this.perAddressee) {
      const outcome = this.evictOne([...this.held.values()].filter((h) => h.to === to), id);
      if (outcome !== 'other') {
        return this.quota(id, outcome);
      }
    }
    while (this.held.size > this.maxDocuments || this.totalBytes > this.maxBytes) {
      const outcome = this.evictOne([...this.held.values()], id, true);
      if (outcome !== 'other') {
        return this.quota(id, outcome);
      }
    }
    return { status: 'stored', id, to, kind };
  }

  private quota(id: string, outcome: 'fresh' | 'protected'): CarryPutResult {
    const limits = `limits: ${this.perAddressee} per addressee, ${this.maxDocuments} documents, ${this.maxBytes} bytes`;
    if (outcome === 'protected') {
      return { status: 'refused', reason: 'quota', message: `document ${id} was not kept: this carrier is full of protected documents (${[...this.protectedKinds].join(', ')}), which are never dropped to make room (${limits}): another carrier or the relay inbox holds it, or the addressee must collect what is held here first` };
    }
    return { status: 'refused', reason: 'quota', message: `document ${id} was not kept: this carrier is full of documents that are all newer (${limits})` };
  }

  /**
   * Makes room by one document. Never a protected kind while another can go: the oldest `issuedAt` of the unprotected candidates goes (then the smallest id,
   * so the choice is stable). `fresh`: it was the document just added. `protected`: every candidate is protected, so the document just added (itself
   * protected) is removed without being remembered. `other`: an older document went.
   */
  private evictOne(candidates: Held[], freshId: string, unknownFirst = false): 'fresh' | 'protected' | 'other' {
    const nonProtected = candidates.filter((h) => !this.protectedKinds.has(h.kind));
    if (nonProtected.length === 0) {
      this.remove(freshId);
      return 'protected';
    }
    // Expendable kinds go before the other unprotected ones.
    const expendable = nonProtected.filter((h) => this.expendable.has(h.kind));
    const unprotected = expendable.length > 0 ? expendable : nonProtected;
    const unknown = unknownFirst ? unprotected.filter((h) => !this.options.isKnownAddressee(h.to)) : [];
    const pool = unknown.length > 0 ? unknown : unprotected;
    const victim = pool.reduce((a, b) => (b.issuedAt < a.issuedAt || (b.issuedAt === a.issuedAt && b.id < a.id) ? b : a));
    this.remove(victim.id);
    this.rememberEviction(victim.id, victim.expiresAt);
    return victim.id === freshId ? 'fresh' : 'other';
  }

  private remove(id: string): void {
    const h = this.held.get(id);
    if (!h) {
      return;
    }
    this.held.delete(id);
    this.totalBytes -= h.size;
  }

  private rememberEviction(id: string, expiresAt: number): void {
    this.evicted.delete(id);
    this.evicted.set(id, expiresAt);
    while (this.evicted.size > CARRY_MAX_EVICTED) {
      const oldest = this.evicted.keys().next();
      if (oldest.done) {
        break;
      }
      this.evicted.delete(oldest.value);
    }
  }

  private forgetExpiredEvictions(): void {
    const limit = this.options.now() - DOCUMENT_SKEW_SECONDS;
    for (const [id, expiresAt] of this.evicted) if (limit > expiresAt) {
      this.evicted.delete(id);
    }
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
    for (const [key, ack] of this.acked) if (limit > ack.exp + DOCUMENT_SKEW_SECONDS) {
      this.acked.delete(key);
    }
    return { expired };
  }

  /**
   * Applies a signed ack (carriers.md 3.5). Verified against the registration this machine holds for the addressee (`identityKeyOf`): unknown addressee =
   * ignored, never accepted. A verified ack drops the copy held for THAT addressee and is kept as a tombstone until the document expires plus 2 skews, so the
   * document is not stored again. An ack never touches a document addressed to someone else.
   */
  applyAck(ack: unknown, identityKeyOf: (uuid: string) => string | undefined): CarryAckResult {
    const verdict = verifyCarryAck(ack, identityKeyOf);
    if (verdict.status !== 'verified') {
      return { status: 'ignored', reason: verdict.status, message: verdict.message };
    }
    const a = verdict.ack;
    const key = ackKey(a.to, a.id);
    if (this.options.now() - DOCUMENT_SKEW_SECONDS > a.exp + DOCUMENT_SKEW_SECONDS) {
      return { status: 'ignored', reason: 'expired', message: `carry-ack for document ${a.id}: the document expired at ${a.exp}, there is nothing left to drop or remember` };
    }
    if (this.acked.has(key)) {
      return { status: 'ignored', reason: 'duplicate', message: `carry-ack for document ${a.id} is already known` };
    }
    this.acked.set(key, a);
    while (this.acked.size > CARRY_MAX_ACKS) {
      const oldest = this.acked.keys().next();
      if (oldest.done) {
        break;
      }
      this.acked.delete(oldest.value);
    }
    const held = this.held.get(a.id);
    if (held && held.to === a.to) {
      this.remove(a.id);
      return { status: 'dropped', id: a.id };
    }
    return { status: 'tombstoned', id: a.id };
  }

  /** The signed acks kept, oldest first. */
  acks(): CarryAck[] {
    return [...this.acked.values()];
  }

  private isRevoked(uuid: string): boolean {
    return this.options.isRevokedAddressee?.(uuid) ?? false;
  }

  /** What may be handed to a peer: every held document except those of a revoked addressee (held, never offered). */
  offer(): SignedDocument[] {
    return [...this.held.values()].filter((h) => !this.isRevoked(h.to)).map((h) => h.document);
  }

  /** One offerable document by id (`carry-want`), undefined when unknown or addressed to a revoked machine. */
  get(id: string): SignedDocument | undefined {
    const h = this.held.get(id);
    return h && !this.isRevoked(h.to) ? h.document : undefined;
  }

  /** The `carry-have` content: the ids of the 128 most recent offerable documents and the 128 most recent acks. */
  inventory(): { held: string[]; acks: CarryAck[] } {
    const held = [...this.held.values()]
      .filter((h) => !this.isRevoked(h.to))
      .sort((a, b) => b.issuedAt - a.issuedAt || (a.id < b.id ? -1 : 1))
      .slice(0, CARRY_HAVE_MAX_HELD)
      .map((h) => h.id);
    return { held, acks: this.acks().slice(-CARRY_HAVE_MAX_ACKS) };
  }

  /** JSON-safe state for the persistence file: sealed documents as received, signed acks, evicted ids. Nothing secret. */
  serialize(): CarrySnapshot {
    return { documents: this.list(), acks: this.acks(), evicted: [...this.evicted.entries()] };
  }

  /**
   * Loads a snapshot into this (empty) store, re-verifying EVERYTHING: acks against `identityKeyOf`, documents with `checkCarriedDocument` (a file edited by
   * a same-user process loses the edited entries). An invalid entry is dropped and counted with its cause, never silently. Throws, naming the field, when the
   * data is not a snapshot at all (the caller moves the file aside).
   */
  restore(data: unknown, ctx: CarryContext, identityKeyOf: (uuid: string) => string | undefined): CarryRestoreReport {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new Error('carry store: the saved state must be an object { documents, acks, evicted }');
    }
    const d = data as Record<string, unknown>;
    if (!Array.isArray(d['documents'])) {
      throw new Error('carry store: "documents" must be a list');
    }
    if (!Array.isArray(d['acks'])) {
      throw new Error('carry store: "acks" must be a list');
    }
    if (!Array.isArray(d['evicted'])) {
      throw new Error('carry store: "evicted" must be a list of [id, expiresAt] pairs');
    }
    for (const e of d['evicted']) {
      if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== 'string' || typeof e[1] !== 'number') {
        throw new Error('carry store: "evicted" must be a list of [id, expiresAt] pairs');
      }
    }
    const causes = new Map<string, number>();
    const drop = (cause: string): void => {
      causes.set(cause, (causes.get(cause) ?? 0) + 1);
    };
    // Acks first: a document acked in the same file is not restored.
    for (const raw of d['acks']) {
      if (!parseCarryAck(raw).ok) {
        drop('malformed ack');
        continue;
      }
      const r = this.applyAck(raw, identityKeyOf);
      if (r.status === 'ignored') {
        drop(`ack ${r.reason}`);
      }
    }
    for (const raw of d['documents']) {
      const r = this.put(raw, ctx);
      if (r.status === 'refused') {
        drop(r.reason);
      } else if (r.status === 'duplicate') {
        drop('duplicate');
      }
    }
    for (const [id, expiresAt] of d['evicted'] as Array<[string, number]>) {
      if (ctx.now - DOCUMENT_SKEW_SECONDS <= expiresAt && !this.evicted.has(id)) {
        this.rememberEviction(id, expiresAt);
      }
    }
    const dropped = [...causes.values()].reduce((a, b) => a + b, 0);
    return { documents: this.held.size, acks: this.acked.size, dropped, causes: [...causes].map(([cause, n]) => `${cause} (${n})`) };
  }

  private countOf(to: string): number {
    let n = 0;
    for (const h of this.held.values()) if (h.to === to) {
      n += 1;
    }
    return n;
  }

  private countOfOrigin(origin: string): number {
    let n = 0;
    for (const h of this.held.values()) if (h.origin === origin) {
      n += 1;
    }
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
