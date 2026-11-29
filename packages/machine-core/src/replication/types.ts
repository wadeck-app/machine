import type { DocumentKind } from '../document.js';

// Types of the replication study (replication-algorithm.md). Pure: nothing here reads a clock, a socket or a disk.

/**
 * What an addressee finds once it opened the sealed payload. A carrier NEVER sees it (decision 78): only the addressee applier reads these fields,
 * the replication strategies must not.
 */
export interface Inner {
  /** policy: this version, edited from `baseVersion` (compare-and-set, decision 27). */
  version?: number;
  baseVersion?: number;
  /** aliases / notice-recipients / self-registration: replace-newer serial. peer: serial of the registration of `subject`. */
  serial?: number;
  /** revocation: the whole list of the signing admin machine at signing time. */
  entries?: { uuid: string; serial: number }[];
  /** peer: the machine the registration is about. */
  subject?: string;
  content?: string;
}

/**
 * A document as the simulator models it. The first block exists TODAY in `DocumentBody` (document.ts): v, kind, to, id, issuedAt, expiresAt, payload.sealed.
 * `size` stands for the sealed blob (cap MAX_DOCUMENT_BYTES). The second block does NOT exist: a strategy that needs it requires a signed-format change.
 */
export interface SimDoc {
  id: string;
  kind: DocumentKind;
  to: string;
  issuedAt: number;
  expiresAt: number;
  size: number;
  /** Stands for the sealed payload: readable by the addressee applier only. */
  inner: Inner;
  /** NOT in the format today. Strategy B: the signing machine and a counter per signing machine. */
  origin?: string;
  seq?: number;
  /** NOT in the format today. Strategy C: ids of the heads known to the signing machine when it signed. */
  parents?: string[];
}

export type Outcome = 'installed' | 'already-installed' | 'superseded' | 'rejected';
/** `pending` and `expired` are not final: nothing is remembered and nothing is acked. */
export type ApplyOutcome = Outcome | 'pending' | 'expired';

/** Addressee-signed acknowledgement (identity key of `to`). `sig` stands for the signature: only the addressee can compute it. */
export interface Ack {
  id: string;
  to: string;
  outcome: Outcome;
  /** Expiry of the acked document: how long a tombstone must live. */
  exp: number;
  /** NOT in the format today (the ack frame is not built yet, so free): strategy B needs `ref` and `iat`, strategy C needs `parents`. */
  iat?: number;
  ref?: [string, number];
  parents?: string[];
  sig: string;
}

export interface Summary {
  kind: string;
  /** Short fingerprint: when both sides equal, nothing else is exchanged (only strategies that implement `refine`). */
  digest?: string;
  payload?: unknown;
}

export interface Outgoing {
  docs: SimDoc[];
  acks: Ack[];
  /** The per-sync document cap cut the list: the pair must synchronise again. */
  truncated?: boolean;
}

export type AcceptStatus = 'stored' | 'dup' | 'known' | 'expired' | 'refused' | 'evicted-self' | 'delivered' | 'ack-applied' | 'ack-rejected' | 'ack-dup';
export interface AcceptResult {
  status: AcceptStatus;
  outcome?: ApplyOutcome;
}

export interface Quotas {
  perAddressee: number;
  total: number;
  bytes: number;
}

export interface Counters {
  evicted: number;
  rejectedAcks: number;
  /** A document removed from the store although it was neither acked nor expired (must stay 0 without a quota). */
  droppedUnacked: number;
  replacedNewer: number;
}

export interface StrategyDeps {
  self: string;
  /** The addressee applier of this machine. A strategy only calls it for documents addressed to `self`. */
  deliver: (doc: SimDoc) => ApplyOutcome;
  isKnown: (uuid: string) => boolean;
  now: () => number;
  skew: number;
  quotas: Quotas;
  /** peer-fallback.md proposal: keep one document per (addressee, kind), the highest issuedAt. Off by default: the study shows where it is unsafe. */
  replaceNewer: boolean;
  maxDocsPerSync: number;
}

export interface GcReport {
  droppedDocs: number;
  droppedKnowledge: number;
}

export interface ReplicaStrategy {
  readonly name: string;
  /** True when `diff` is only an approximation and the sender must offer ids first (the receiver wants only what it lacks). */
  readonly twoPhase: boolean;
  readonly counters: Counters;
  /** Issuer side: add what the strategy needs to the document (origin, seq, parents) and store it. Returns the document as signed. */
  stamp(doc: SimDoc): SimDoc;
  summary(): Summary;
  /** Second round, only when the first summaries differ and the strategy has a short first form. */
  refine?(mine: Summary, theirs: Summary): Summary;
  /** What this replica pushes to a peer that announced `theirs`. */
  diff(theirs: Summary): Outgoing;
  accept(item: SimDoc | Ack): AcceptResult;
  /** Addressee side: the document reached a final outcome, build, sign and store the acknowledgement. */
  ack(doc: SimDoc, outcome: Outcome): Ack;
  knows(id: string): boolean;
  /** An addressee-signed ack for this id was verified here. */
  acked(id: string): boolean;
  /** The acks this machine signed itself, in creation order: the session sends back the ones created during it. */
  ownAcks(): Ack[];
  /** Bumped on every change of what this replica holds or knows (the simulator re-synchronises a pair only when a revision moved). */
  version(): number;
  gc(now: number): GcReport;
  held(): SimDoc[];
  heldBytes(): number;
  knowledgeBytes(): number;
  /** Canonical text of what this replica knows (for the convergence check): equal on every replica once converged. */
  fingerprint(): string;
  /** Every document this replica ever stored, even after removal (what a hostile replica replays). */
  everSeen(): SimDoc[];
}

export type StrategyFactory = (deps: StrategyDeps) => ReplicaStrategy;
