import {
  buildCarryAckFrame,
  buildCarryPut,
  buildCarryWant,
  carryHaveFor,
  classifyCarryRefusal,
  parseCarryDoc,
  parseCarryHave,
  parseCarryStored,
  parseDeliverAck,
  planCarryRound,
  printable,
  type CarryBackoff,
  type CarryAck,
  type CarryDialOutcome,
  type CarryStore,
  type Json,
  type SignedDocument,
} from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import type { CarryPutResult } from './carryOrigin.js';
import { recordOwnAck, withSelfKey } from './carryOwn.js';
import type { EffectiveCarrySettings } from './carrySettings.js';
import type { ApplyResult } from './documentApply.js';
import type { MachineIdentity } from './identity.js';
import type { PeerToReach } from './peerConnect.js';
import { catchUpRevocations, type RevocationSyncDeps } from './revocationSync.js';

// The round client of the carriers (carriers.md WP-9, 3.3): one authenticated session with ONE peer. The dialer drives, the peer (peerService.ts, WP-8)
// answers: hello and revocation catch-up, `carry-have` both ways, push (`deliver-document` for the peer's own documents, `carry-put` for the others, oldest
// first, sequential), pull (`carry-want` -> `carry-doc`), the signed ack of what this machine applied, then ONE more `carry-have` to collect the signed acks of
// what it handed over. A copy is dropped ONLY by a verified signed ack (CarryStore.applyAck): a refusal, a timeout or an unsigned `deliver-ack` never deletes
// anything. No wake path: this file knows nothing of Wake-on-LAN (D-C18). Never throws: every outcome is a result with its cause.

export interface CarrySyncDeps {
  self: MachineIdentity;
  store: CarryStore;
  backoff: CarryBackoff;
  adminPublicKey: () => string | undefined;
  /** The identity key of the registration held for a uuid (this machine itself is added here). */
  identityKeyOf: (uuid: string) => string | undefined;
  /** The trusted peer of that uuid right now; undefined when this machine does not trust it. */
  peerOf: (uuid: string) => PeerToReach | undefined;
  /** Opens the authenticated channel (the path of `machine run`, never a wake). Rejects with a message that names the cause. */
  connect: (peer: PeerToReach) => Promise<PeerSession>;
  revocation: RevocationSyncDeps;
  /** False once the merged revocations cover the peer. */
  peerTrusted: (uuid: string) => boolean;
  /** The local switches, read at every round. */
  settings: () => EffectiveCarrySettings;
  /** Applies a document addressed to this machine (the shared applier, handled ids, audit line); never throws. */
  applyOwn: (document: SignedDocument, source: string) => ApplyResult;
  /** Epoch seconds. */
  now: () => number;
  /** The store changed: the persistence layer writes it soon. */
  onChanged: () => void;
  /** One line of the audit log per round and peer; ids, counts and causes only, never a payload. */
  audit?: (entry: Record<string, Json>) => void;
  log: (line: string) => void;
  /** Longest wait for one answer (default 8 s: the target applies a document before it answers). */
  stepTimeoutMs?: number;
  /** Longest wait for the revocation hello (default 10 s, the catch-up default). */
  catchUpTimeoutMs?: number;
}

export type CarryRoundStatus = 'done' | 'unknown-peer' | 'unreachable' | 'revoked' | 'not-a-carrier' | 'failed';

export interface CarryRoundResult extends CarryDialOutcome {
  status: CarryRoundStatus;
  /** The cause and the fix, for everything but `done`. */
  message?: string;
  /** Documents this machine sent, and how they went. */
  pushed: number;
  /** Delivered to their addressee (answered `deliver-ack`). */
  delivered: number;
  /** Handed to a holder (answered `carry-stored`). */
  handedOver: number;
  /** Documents pulled with `carry-want`, applied here (addressed to this machine) and kept for others. */
  pulled: number;
  applied: number;
  kept: number;
  /** Documents a peer or this machine refused, with the reason (never silent). */
  refused: Array<{ id: string; reason: string; message: string }>;
  /** Documents not offered or not asked for because of a back-off, an exclusion or the switch. */
  skipped: number;
  /** Ids this machine copy was dropped for, by a verified ack (the retry timers of these are cancelled). */
  acked: string[];
  problems: string[];
}

export const DEFAULT_STEP_TIMEOUT_MS = 8000;

const typeOf = (m: unknown): unknown => (typeof m === 'object' && m !== null ? (m as { type?: unknown }).type : undefined);
const field = (m: unknown, name: string): unknown => (typeof m === 'object' && m !== null ? (m as Record<string, unknown>)[name] : undefined);

async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no ${what} within ${ms} ms: the peer may be busy or run an incompatible version`)), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const empty = (status: CarryRoundStatus, reached: boolean, message?: string): CarryRoundResult => ({ status, reached, ...(message !== undefined ? { message } : {}), pushed: 0, delivered: 0, handedOver: 0, pulled: 0, applied: 0, kept: 0, refused: [], skipped: 0, acked: [], problems: [] });

/** One round with one peer. */
export async function runCarryRound(deps: CarrySyncDeps, uuid: string): Promise<CarryRoundResult> {
  const peer = deps.peerOf(uuid);
  if (peer === undefined) {
    return empty('unknown-peer', false, `this machine does not trust ${uuid} as a peer, so no document is exchanged with it`);
  }
  let session: PeerSession;
  try {
    session = await deps.connect(peer);
  } catch (e) {
    return empty('unreachable', false, printable((e as Error).message, 300));
  }
  const result = empty('done', false);
  try {
    await exchange(deps, peer, session, result);
  } catch (e) {
    const message = printable((e as Error).message, 400);
    if (!deps.peerTrusted(uuid)) {
      result.status = 'revoked';
      result.reached = true;
      result.message = `${peer.name} is revoked: nothing was sent to it nor asked from it`;
    } else {
      result.status = 'failed';
      result.message = message;
    }
  } finally {
    session.close();
  }
  summarize(deps, peer, result);
  return result;
}

function summarize(deps: CarrySyncDeps, peer: PeerToReach, r: CarryRoundResult): void {
  for (const p of r.problems) deps.log(`[warn] carry: ${peer.name}: ${p}`);
  if (r.status === 'failed' || r.status === 'not-a-carrier') {
    deps.log(`[warn] carry: ${peer.name}: ${r.message ?? r.status}`);
  }
  const moved = r.pushed + r.pulled + r.refused.length;
  if (r.status === 'done' && moved === 0 && r.acked.length === 0) {
    return;
  }
  deps.audit?.({ event: 'carry-round', peer: peer.peerId, outcome: r.status, pushed: r.pushed, delivered: r.delivered, handedOver: r.handedOver, pulled: r.pulled, applied: r.applied, kept: r.kept, refused: r.refused.length, dropped: r.acked.length, ...(r.message !== undefined ? { cause: printable(r.message, 200) } : {}) });
}

async function exchange(deps: CarrySyncDeps, peer: PeerToReach, session: PeerSession, r: CarryRoundResult): Promise<void> {
  const step = deps.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const ask = (frame: unknown, what: string): Promise<unknown> => {
    session.send(frame);
    return within(session.next(), step, what);
  };
  const identityKeyOf = withSelfKey(deps.self, deps.identityKeyOf);
  const settings = deps.settings();
  if (settings.problem !== undefined) {
    r.problems.push(`${settings.problem}; nothing is handed to a third machine and none is kept until it is fixed`);
  }
  const toExcluded = settings.excludeAll || settings.exclude.includes(peer.peerId);

  // Hello and revocation catch-up: the same exchange as `machine run`. A peer that is revoked by it is never given a carry frame.
  const report = await catchUpRevocations(session, { ...deps.revocation, peerId: peer.peerId, peerLabel: peer.name, peerTrusted: () => deps.peerTrusted(peer.peerId) }, deps.catchUpTimeoutMs !== undefined ? { timeoutMs: deps.catchUpTimeoutMs } : {});
  r.reached = true;
  for (const w of report.warnings) r.problems.push(w);
  if (!report.peerSupportsCatchUp) {
    r.status = 'not-a-carrier';
    r.message = `${peer.name} runs a build without carriers (it does not know the hello): run \`machine cli update\` on ${peer.name}; the documents stay held here`;
    return;
  }

  const held = (): Set<string> => new Set(deps.store.list().map((d) => d.body.id));
  const before = held();

  const theirs = await ask(carryHaveFor(deps.store, peer.peerId), 'carry-have answer');
  if (typeOf(theirs) === 'refused') {
    const reason = field(theirs, 'reason');
    if (reason === 'unknown-message') {
      r.status = 'not-a-carrier';
      r.message = `${peer.name} runs a build without carriers: run \`machine cli update\` on ${peer.name}; the documents stay held here`;
      return;
    }
    throw new Error(`${peer.name} refused the carry-have (${printable(String(reason), 40)}): ${printable(String(field(theirs, 'message') ?? ''), 300)}`);
  }
  const have = parseCarryHave(theirs);
  if (!have.ok) {
    throw new Error(`${peer.name} answered the carry-have with something unusable (${have.message}): it runs an incompatible version, run \`machine cli update\` on both machines`);
  }

  const plan = planCarryRound({ store: deps.store, peer: peer.peerId, isRevokedPeer: false, theirHave: { held: have.held, acks: have.acks }, identityKeyOf });
  if (plan.status !== 'planned') {
    throw new Error(plan.message);
  }
  for (const i of plan.acks.ignored) r.problems.push(i.message);

  const recordRefusal = (id: string, reason: string, message: string): void => {
    const cls = classifyCarryRefusal(reason);
    const { delayMs } = deps.backoff.record(peer.peerId, id, cls);
    r.refused.push({ id, reason, message });
    if (cls === 'deferred' || cls === 'waiting') {
      (r.deferred ??= []).push({ id, retryAfterMs: delayMs });
    }
  };
  const delivered: string[] = [];

  // Push: oldest first, one frame at a time, the peer's own documents first (the planner orders them).
  for (const p of plan.push) {
    if (!deps.backoff.allowed(peer.peerId, p.id)) {
      r.skipped += 1;
      continue;
    }
    if (p.to !== peer.peerId && toExcluded) {
      r.skipped += 1;
      continue;
    }
    r.pushed += 1;
    const answer = await ask(p.frame, `answer to the ${p.frame.type} of document ${p.id}`);
    const kind = typeOf(answer);
    if (p.frame.type === 'deliver-document') {
      const ack = parseDeliverAck(answer);
      if (ack.ok && ack.id === p.id) {
        r.delivered += 1;
        delivered.push(p.id);
        deps.backoff.clear(peer.peerId, p.id);
        deps.backoff.releaseWaiting(peer.peerId);
        continue;
      }
    } else if (kind === 'carry-stored') {
      const stored = parseCarryStored(answer);
      if (stored.ok && stored.id === p.id) {
        if (stored.status === 'refused') {
          // `acked`: the peer already holds a signed ack of the addressee for it; ours is dropped by that ack when it reaches us (carry-have).
          if (stored.reason === 'acked') {
            deps.backoff.record(peer.peerId, p.id, 'content');
          } else {
            recordRefusal(p.id, stored.reason, stored.message);
          }
          if (stored.reason === 'rate-limited') {
            break;
          }
          continue;
        }
        r.handedOver += 1;
        deps.backoff.clear(peer.peerId, p.id);
        continue;
      }
    }
    if (kind === 'refused') {
      const reason = printable(String(field(answer, 'reason') ?? 'refused'), 40);
      const message = printable(String(field(answer, 'message') ?? 'no detail'), 300);
      if (reason === 'unknown-message') {
        recordRefusal(p.id, 'peer-too-old', `${peer.name} does not know ${p.frame.type}: run \`machine cli update\` on ${peer.name}`);
        break;
      }
      recordRefusal(p.id, reason, message);
      if (reason === 'rate-limited') {
        break;
      }
      continue;
    }
    r.problems.push(`${peer.name} answered the ${p.frame.type} of document ${p.id} with something unexpected (${printable(String(kind), 40)}): it runs an incompatible version`);
    break;
  }

  // Pull: what the peer holds that this machine lacks. The peer lists the documents addressed to this machine first, so with the switch off the first other one ends it.
  const signed: CarryAck[] = [];
  for (const id of plan.want) {
    if (!deps.backoff.allowed(peer.peerId, id)) {
      r.skipped += 1;
      continue;
    }
    const answer = await ask(buildCarryWant(id), `answer to the carry-want of document ${id}`);
    if (typeOf(answer) === 'refused') {
      const reason = field(answer, 'reason');
      if (reason === 'rate-limited') {
        recordRefusal(id, 'rate-limited', `${peer.name} limits the carry frames: asked again later`);
        break;
      }
      continue;
    }
    const parsed = parseCarryDoc(answer);
    if (!parsed.ok) {
      r.problems.push(`${peer.name} answered the carry-want of document ${id} with something unusable (${parsed.message})`);
      break;
    }
    const document = parsed.document as SignedDocument;
    if (document.body?.id !== id) {
      r.problems.push(`${peer.name} sent another document than document ${id}: it runs an incompatible version`);
      break;
    }
    r.pulled += 1;
    if (document.body.to === deps.self.uuid) {
      const applied = deps.applyOwn(document, peer.peerId);
      if (applied.status === 'installed' || applied.status === 'already-installed') {
        r.applied += 1;
        deps.backoff.clear(peer.peerId, id);
        deps.backoff.releaseWaiting(peer.peerId);
        const ack = recordOwnAck({ store: deps.store, self: deps.self, identityKeyOf: deps.identityKeyOf, document, status: applied.status });
        if (ack) {
          signed.push(ack);
          deps.onChanged();
        }
        continue;
      }
      const failure = applyFailure(applied);
      recordRefusal(id, failure.reason, failure.message);
      continue;
    }
    if (!settings.hold) {
      r.skipped += 1;
      break;
    }
    const adminPublicKey = deps.adminPublicKey();
    if (adminPublicKey === undefined) {
      r.problems.push('this machine has not pinned an admin key yet, so it keeps no document for other machines: finish `machine join`');
      break;
    }
    const kept = deps.store.put(document, { adminPublicKey, now: deps.now() });
    if (kept.status === 'stored') {
      r.kept += 1;
      deps.onChanged();
    } else if (kept.status === 'refused') {
      r.refused.push({ id, reason: kept.reason, message: kept.message });
    }
  }

  // Tell the peer what this machine installed (it drops its copy on that signed ack), then ONE carry-have: it proves the peer processed our ack and brings the
  // signed acks of what we delivered.
  for (let i = 0; i < signed.length; i += 128) session.send(buildCarryAckFrame(signed.slice(i, i + 128)));
  if (signed.length > 0 || delivered.length > 0) {
    session.send(carryHaveFor(deps.store, peer.peerId));
    for (let i = 0; i < 4; i += 1) {
      const answer = await within(session.next(), step, 'final carry-have answer');
      if (typeOf(answer) === 'refused') {
        r.problems.push(`${peer.name} refused a frame at the end of the exchange (${printable(String(field(answer, 'reason')), 40)}): ${printable(String(field(answer, 'message') ?? ''), 200)}`);
        continue;
      }
      const last = parseCarryHave(answer);
      if (!last.ok) {
        r.problems.push(`${peer.name} answered the final carry-have with something unusable (${last.message})`);
        break;
      }
      for (const ack of last.acks) deps.store.applyAck(ack, identityKeyOf);
      break;
    }
  }
  const after = held();
  r.acked = [...before].filter((id) => !after.has(id));
  if (r.acked.length > 0) {
    deps.onChanged();
  }
  for (const id of delivered) {
    if (after.has(id)) {
      r.problems.push(`${peer.name} installed document ${id} but sent no verifiable signed ack: this copy is kept until the ack arrives or the document expires`);
    }
  }
}

export type PutToCarrierDeps = Pick<CarrySyncDeps, 'self' | 'peerOf' | 'connect' | 'revocation' | 'peerTrusted' | 'stepTimeoutMs' | 'catchUpTimeoutMs'>;

/**
 * The origin gives ONE document to ONE carrier (carriers.md WP-11): connection, the revocation hello (a carrier refuses a frame before it), `carry-put`, and the
 * `carry-stored` answer. Never throws; every outcome has its cause and fix. No wake path (D-C18). `stored` and `duplicate` mean the carrier SAID it holds the
 * document: a claim, not proof of delivery.
 */
export async function putToCarrier(deps: PutToCarrierDeps, uuid: string, document: SignedDocument): Promise<CarryPutResult> {
  const peer = deps.peerOf(uuid);
  if (peer === undefined) {
    return { status: 'failed', message: `this machine does not trust ${uuid} as a peer, so it cannot keep documents for it` };
  }
  let session: PeerSession;
  try {
    session = await deps.connect(peer);
  } catch (e) {
    return { status: 'failed', unreachable: true, message: printable((e as Error).message, 300) };
  }
  const step = deps.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const tooOld = `${peer.name} runs a build without carriers: run \`machine cli update\` on ${peer.name}`;
  try {
    const report = await catchUpRevocations(session, { ...deps.revocation, peerId: peer.peerId, peerLabel: peer.name, peerTrusted: () => deps.peerTrusted(peer.peerId) }, deps.catchUpTimeoutMs !== undefined ? { timeoutMs: deps.catchUpTimeoutMs } : {});
    if (!report.peerSupportsCatchUp) {
      return { status: 'failed', message: tooOld };
    }
    session.send(buildCarryPut(document));
    const answer = await within(session.next(), step, `carry-stored answer from ${peer.name}`);
    if (typeOf(answer) === 'refused') {
      const reason = printable(String(field(answer, 'reason') ?? 'refused'), 40);
      if (reason === 'unknown-message') {
        return { status: 'failed', message: tooOld };
      }
      return { status: 'refused', reason, message: printable(String(field(answer, 'message') ?? 'no detail'), 300) };
    }
    const stored = parseCarryStored(answer);
    if (!stored.ok || stored.id !== document.body.id) {
      return { status: 'failed', message: `${peer.name} answered the carry-put with something unusable: it runs an incompatible version, run \`machine cli update\` on both machines` };
    }
    if (stored.status === 'refused') {
      return { status: 'refused', reason: stored.reason, message: stored.message };
    }
    return { status: stored.status };
  } catch (e) {
    return { status: 'failed', message: printable((e as Error).message, 400) };
  } finally {
    session.close();
  }
}

/** The reason and message of an applier status that did not install a document addressed to this machine. */
function applyFailure(r: ApplyResult): { reason: string; message: string } {
  switch (r.status) {
    case 'deferred':
      return { reason: r.reason, message: r.message };
    case 'waiting':
      return { reason: 'waiting-predecessor', message: r.message };
    case 'refused':
      return { reason: r.reason, message: r.message };
    case 'unverified':
      return { reason: 'unverified', message: `not a valid document of this machine's admin (${r.reason})` };
    case 'unopenable':
      return { reason: 'cannot-open', message: r.message };
    case 'error':
      return { reason: 'cannot-apply', message: r.message };
    case 'blocked':
      return { reason: 'invalid-admin-key', message: r.message };
    case 'not-enrolled':
      return { reason: 'not-enrolled', message: 'this machine has not pinned an admin key yet: finish `machine join`' };
    default:
      return { reason: 'cannot-apply', message: `unexpected applier status ${(r as { status: string }).status}` };
  }
}
