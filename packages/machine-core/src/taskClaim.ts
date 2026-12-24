// MACH-171 step 4 (distributed-mode.md 6.3). Pure quorum claim of a task: no I/O, no clock read (`now` is a parameter), no crypto
// (grant signatures are checked through an injected verifier), inputs never mutated.
//
// Differences from the spec text, found while building it (see the report of this step):
//  - a claim lives under `task/<tid>/claim/<epoch>/<worker>` (not one `claim` key): with one key, the generic "greatest (at, wid)" order
//    would let the LOSER's renewal (later `at`) overwrite the winner; the winner is derived as lowest (claimedAt, wid) of the highest epoch;
//  - a result lives under `task/<tid>/result/<epoch>/<worker>`: with `result/<epoch>` the same-epoch loser could overwrite the winner's result;
//  - a renewal carries a fresh voter ack: without it an isolated worker could extend its own lease and voters would regrant at the OLD lease.
import { SKEW_SECONDS } from './convergentFold.js';
import { parseTaskKey, type ReplicatedStore, type TaskWrite } from './replicatedStore.js';

export const LEASE_SECONDS = 600;
export const RENEW_EVERY_SECONDS = 180;
/** The worker treats its lease as lost this long BEFORE the lease end. */
export const WORKER_EARLY_SECONDS = 120;
/** Voters regrant this long AFTER the lease end. */
export const VOTER_LATE_SECONDS = 120;
export const EPOCH_START = 1;

export interface LeaseState {
  readonly leaseUntil: number;
  /** The worker may still act (now < leaseUntil - 120 s). */
  readonly workerValid: boolean;
  /** A voter may grant the next epoch (now >= leaseUntil + 120 s). */
  readonly voterMayRegrant: boolean;
  /** The worker should ask its voters again (every 180 s). */
  readonly renewDue: boolean;
}

/** `grantedAt` = time of the last voter answer that backs the lease. */
export function lease(now: number, grantedAt: number): LeaseState {
  const leaseUntil = grantedAt + LEASE_SECONDS;
  return {
    leaseUntil,
    workerValid: now < leaseUntil - WORKER_EARLY_SECONDS,
    voterMayRegrant: now >= leaseUntil + VOTER_LATE_SECONDS,
    renewDue: now >= grantedAt + RENEW_EVERY_SECONDS,
  };
}

/** Signed by the voter over exactly (voter, task, epoch, claimant, grantedAt). */
export interface Grant {
  readonly voter: string;
  readonly task: string;
  readonly epoch: number;
  readonly claimant: string;
  readonly grantedAt: number;
  readonly sig: string;
}
export type GrantBody = Omit<Grant, 'voter' | 'sig'>;

export interface NetworkMachine {
  readonly id: string;
  readonly revoked?: boolean;
}
export interface NetworkCtx {
  /** Quorum size, from the admin-signed settings. */
  readonly k: number;
  readonly machines: readonly NetworkMachine[];
  readonly verifyGrant: (g: Grant) => boolean;
  /** Does this machine hold the `task` right. */
  readonly hasTaskRight: (machine: string) => boolean;
}

// ---- voter side ---------------------------------------------------------------------------------------------------------------------

/** The persistent part of a voter: `<task>#<epoch>` -> to whom and when it granted. The caller persists the returned state BEFORE sending the grant. */
export interface VoterState {
  readonly granted: ReadonlyMap<string, { readonly claimant: string; readonly grantedAt: number }>;
}
export const emptyVoterState = (): VoterState => ({ granted: new Map() });

export interface GrantRequest {
  readonly task: string;
  readonly epoch: number;
  readonly claimant: string;
  readonly now: number;
}
export type GrantRefusalReason = 'not-allowed' | 'task-closed' | 'already-granted' | 'epoch-taken' | 'lease-running';
export interface GrantRefusal {
  readonly kind: 'refuse';
  readonly reason: GrantRefusalReason;
  readonly cause: string;
  readonly fix: string;
}
export type GrantDecision = { readonly kind: 'grant'; readonly grant: GrantBody } | GrantRefusal;

const refuse = (reason: GrantRefusalReason, cause: string, fix: string): GrantRefusal => ({ kind: 'refuse', reason, cause, fix });

export function decideGrant(voter: VoterState, req: GrantRequest, view: TaskView, hasTaskRight: (machine: string) => boolean): { voter: VoterState; decision: GrantDecision } {
  const no = (d: GrantRefusal) => ({ voter, decision: d as GrantDecision });
  if (!hasTaskRight(req.claimant)) {
    return no(refuse('not-allowed', `machine ${req.claimant} has no task right on this machine`, `allow the task right for ${req.claimant} on this machine (admin step), then claim again`));
  }
  if (view.status === 'cancelled' || view.status === 'done') {
    return no(refuse('task-closed', `task ${req.task} is ${view.status}`, 'nothing to claim; create a new task or remove the cancel write'));
  }
  const key = `${req.task}#${req.epoch}`;
  const mine = voter.granted.get(key);
  const winner = view.winner;
  const grantNow = (): { voter: VoterState; decision: GrantDecision } => ({
    voter: { granted: new Map(voter.granted).set(key, { claimant: req.claimant, grantedAt: req.now }) },
    decision: { kind: 'grant', grant: { task: req.task, epoch: req.epoch, claimant: req.claimant, grantedAt: req.now } },
  });
  // Answer again to the same claimant for the same epoch (retry, or renewal), unless a higher epoch is known meanwhile.
  if (mine !== undefined) {
    if (mine.claimant !== req.claimant) {
      return no(refuse('already-granted', `this machine already granted epoch ${req.epoch} of ${req.task} to ${mine.claimant}`, `claim epoch ${Math.max(req.epoch + 1, view.nextEpoch)} once the lease of ${mine.claimant} is over, or wait for its result`));
    }
    if (winner !== undefined && winner.epoch > req.epoch) {
      return no(refuse('epoch-taken', `epoch ${winner.epoch} of ${req.task} is already held by ${winner.worker}, epoch ${req.epoch} is over`, 'stop the work of the old epoch and read the task again'));
    }
    return grantNow();
  }
  if (winner !== undefined && winner.epoch >= req.epoch) {
    return no(refuse('epoch-taken', `epoch ${winner.epoch} of ${req.task} is already held by ${winner.worker}`, `claim epoch ${view.nextEpoch} after its lease`));
  }
  let ownHighest = 0;
  let ownGrantedAt = 0;
  for (const [k, g] of voter.granted) {
    const [t, e] = k.split('#');
    if (t === req.task && Number(e) > ownHighest) {
      ownHighest = Number(e);
      ownGrantedAt = g.grantedAt;
    }
  }
  if (ownHighest > req.epoch) {
    return no(refuse('epoch-taken', `this machine already granted epoch ${ownHighest} of ${req.task}`, `claim epoch ${ownHighest + 1} or higher`));
  }
  // The voter waits out the lease of the highest epoch it knows, whether it saw the claim or only its own grant.
  const until = Math.max(winner?.leaseUntil ?? 0, ownHighest > 0 ? ownGrantedAt + LEASE_SECONDS : 0);
  if (until > 0 && req.now < until + VOTER_LATE_SECONDS) {
    return no(refuse('lease-running', `the lease of epoch ${Math.max(ownHighest, winner?.epoch ?? 0)} of ${req.task} runs until ${until}, voters regrant ${VOTER_LATE_SECONDS} s later`, `claim again after ${until + VOTER_LATE_SECONDS - req.now} s`));
  }
  return grantNow();
}

// ---- claimant side ------------------------------------------------------------------------------------------------------------------

export type VoterReply = { readonly kind: 'grant'; readonly grant: Grant } | GrantRefusal;

export interface QuorumInput {
  readonly k: number;
  readonly task: string;
  readonly epoch: number;
  readonly claimant: string;
  readonly machines: readonly NetworkMachine[];
  /** Replies of the machines that answered; an absent machine (asleep, offline) has no entry: it is neither a yes nor a no. */
  readonly replies: ReadonlyMap<string, VoterReply>;
  readonly verifyGrant: (g: Grant) => boolean;
}
export type QuorumResult =
  | { readonly kind: 'granted'; readonly grants: readonly Grant[] }
  | { readonly kind: 'no-quorum'; readonly reachable: number; readonly k: number; readonly asleep: readonly string[]; readonly cause: string; readonly fix: string }
  | { readonly kind: 'not-allowed'; readonly cause: string; readonly fix: string }
  | { readonly kind: 'refused'; readonly reason: GrantRefusalReason; readonly cause: string; readonly fix: string };

function grantMatches(g: Grant, task: string, epoch: number, claimant: string): boolean {
  return g.task === task && g.epoch === epoch && g.claimant === claimant;
}

export function collectQuorum(input: QuorumInput): QuorumResult {
  const live = input.machines.filter((m) => m.revoked !== true);
  const liveIds = new Set(live.map((m) => m.id));
  const grants: Grant[] = [];
  const refusals: GrantRefusal[] = [];
  let reachable = 0;
  for (const m of live) {
    const rep = input.replies.get(m.id);
    if (rep === undefined) continue;
    reachable++;
    if (rep.kind === 'refuse') refusals.push(rep);
    else if (rep.grant.voter === m.id && liveIds.has(rep.grant.voter) && grantMatches(rep.grant, input.task, input.epoch, input.claimant) && input.verifyGrant(rep.grant)) grants.push(rep.grant);
  }
  if (grants.length >= input.k) return { kind: 'granted', grants };
  const denied = refusals.find((r) => r.reason === 'not-allowed');
  if (denied !== undefined) return { kind: 'not-allowed', cause: denied.cause, fix: denied.fix };
  const other = refusals[0];
  if (other !== undefined && reachable >= input.k) return { kind: 'refused', reason: other.reason, cause: other.cause, fix: other.fix };
  const asleep = live.filter((m) => !input.replies.has(m.id)).map((m) => m.id);
  return {
    kind: 'no-quorum',
    reachable,
    k: input.k,
    asleep,
    cause: `${reachable} of ${input.k} machines needed answered for ${input.task} epoch ${input.epoch}; no answer from: ${asleep.length > 0 ? asleep.join(', ') : 'nobody (the answers were not valid grants)'}`,
    fix: asleep.length > 0 ? `wake or start one of them (machine wake <name>) and claim again` : 'check the signatures and the clocks of the answering machines',
  };
}

// ---- claim write and its admission --------------------------------------------------------------------------------------------------

export interface BuildClaimInput {
  readonly task: string;
  readonly epoch: number;
  readonly worker: string;
  /** Time of this write. */
  readonly at: number;
  /** Time of the FIRST write of this claim (unchanged by renewals): the tie-break uses it. */
  readonly claimedAt: number;
  /** Id of the FIRST write of this claim (unchanged by renewals). */
  readonly wid: string;
  /** The K grants of the initial quorum. */
  readonly grants: readonly Grant[];
  /** A renewal: one fresh grant of any voter for the same (task, epoch, worker). */
  readonly ack?: Grant;
}

export function buildClaimWrite(i: BuildClaimInput): TaskWrite {
  const newest = Math.max(...i.grants.map((g) => g.grantedAt), i.ack?.grantedAt ?? 0);
  return {
    key: `task/${i.task}/claim/${i.epoch}/${i.worker}`,
    kind: 'put',
    at: i.at,
    wid: i.wid,
    origin: i.worker,
    payload: { epoch: i.epoch, worker: i.worker, claimedAt: i.claimedAt, wid: i.wid, leaseUntil: newest + LEASE_SECONDS, grants: i.grants, ...(i.ack !== undefined ? { ack: i.ack } : {}) },
  };
}

export interface ParsedClaim {
  readonly task: string;
  readonly epoch: number;
  readonly worker: string;
  readonly claimedAt: number;
  readonly wid: string;
  readonly at: number;
  readonly leaseUntil: number;
  readonly grants: readonly Grant[];
}
export type ClaimRefusalReason = 'bad-claim' | 'not-allowed' | 'revoked' | 'too-few-grants' | 'lease-overreach';
export type ClaimAdmission =
  | { readonly ok: true; readonly claim: ParsedClaim }
  | { readonly ok: false; readonly reason: ClaimRefusalReason; readonly cause: string; readonly fix: string };

const bad = (reason: ClaimRefusalReason, cause: string, fix: string): ClaimAdmission => ({ ok: false, reason, cause, fix });

/**
 * Admissibility of a claim write, a function of the write, the network settings and `now` only (never of the local store).
 * `not-allowed` reads the injected right predicate: machines whose allow sets differ can disagree on it (distributed-mode.md 6.3, last paragraph).
 */
export function admitClaim(write: TaskWrite, net: NetworkCtx, now: number): ClaimAdmission {
  const key = parseTaskKey(write.key);
  const p = write.payload as { epoch?: unknown; worker?: unknown; claimedAt?: unknown; wid?: unknown; leaseUntil?: unknown; grants?: unknown; ack?: unknown } | undefined;
  if (key === undefined || key.part !== 'claim' || write.kind !== 'put' || p === undefined) return bad('bad-claim', `${write.key} is not a claim put`, 'write claims only with buildClaimWrite');
  if (write.origin !== key.worker || p.worker !== key.worker || p.epoch !== key.epoch) {
    return bad('bad-claim', `claim ${write.key} is signed by ${write.origin} but names worker ${String(p.worker)} epoch ${String(p.epoch)}`, 'a machine can claim only for itself');
  }
  if (typeof p.claimedAt !== 'number' || typeof p.wid !== 'string' || typeof p.leaseUntil !== 'number' || !Array.isArray(p.grants)) return bad('bad-claim', `claim ${write.key} has a malformed payload`, 'write claims only with buildClaimWrite');
  const origin = net.machines.find((m) => m.id === key.worker);
  if (origin === undefined || origin.revoked === true) return bad('revoked', `claimant ${key.worker} is not a registered machine of the network or is revoked`, 'register the machine again (admin step) or claim from another machine');
  if (!net.hasTaskRight(key.worker)) return bad('not-allowed', `machine ${key.worker} has no task right`, `allow the task right for ${key.worker} (admin step)`);
  const live = new Set(net.machines.filter((m) => m.revoked !== true).map((m) => m.id));
  const valid = (g: Grant): boolean => live.has(g.voter) && grantMatches(g, key.task, key.epoch, key.worker) && net.verifyGrant(g);
  const counted = new Map<string, Grant>();
  for (const g of p.grants as Grant[]) if (valid(g) && !counted.has(g.voter)) counted.set(g.voter, g);
  if (counted.size < net.k) return bad('too-few-grants', `claim of ${key.task} epoch ${key.epoch} by ${key.worker} carries ${counted.size} valid grants from distinct machines, ${net.k} are needed`, 'collect the grants again; a machine that is asleep never counts');
  const ack = p.ack as Grant | undefined;
  const newest = Math.max(...[...counted.values()].map((g) => g.grantedAt), ack !== undefined && valid(ack) ? ack.grantedAt : 0);
  if (p.leaseUntil > newest + LEASE_SECONDS || p.leaseUntil > now + LEASE_SECONDS + SKEW_SECONDS) {
    return bad('lease-overreach', `claim of ${key.task} epoch ${key.epoch} extends its lease to ${p.leaseUntil}, its newest valid grant allows ${newest + LEASE_SECONDS}`, 'renew the lease with a fresh grant of a reachable voter');
  }
  return { ok: true, claim: { task: key.task, epoch: key.epoch, worker: key.worker, claimedAt: p.claimedAt, wid: p.wid, at: write.at, leaseUntil: p.leaseUntil, grants: [...counted.values()] } };
}

// ---- derived view -------------------------------------------------------------------------------------------------------------------

export type TaskStatus = 'open' | 'claimed' | 'done' | 'cancelled';
export interface TaskView {
  readonly task: string;
  readonly status: TaskStatus;
  /** Highest admissible epoch; among its claims the lowest (claimedAt, wid). */
  readonly winner?: ParsedClaim;
  /** Epoch a new claimant should ask for: highest admissible epoch + 1. */
  readonly nextEpoch: number;
  /** The result of the winning worker for the winning epoch. */
  readonly result?: TaskWrite;
  /** Result keys that count for nothing (older epoch, or not the winning worker). */
  readonly orphanResults: readonly string[];
}

const byClaimOrder = (a: ParsedClaim, b: ParsedClaim): number =>
  a.claimedAt - b.claimedAt || (a.wid < b.wid ? -1 : a.wid > b.wid ? 1 : 0) || (a.worker < b.worker ? -1 : a.worker > b.worker ? 1 : 0);

/** Status is derived from the facts (claim, result, cancel), never stored. */
export function taskView(store: ReplicatedStore, task: string, net: NetworkCtx, now: number): TaskView {
  let cancelled = false;
  const claims: ParsedClaim[] = [];
  const results: TaskWrite[] = [];
  for (const w of store.writes.values()) {
    const k = parseTaskKey(w.key);
    if (k === undefined || k.task !== task || w.kind !== 'put') continue;
    if (k.part === 'cancel') cancelled = true;
    else if (k.part === 'result') results.push(w);
    else if (k.part === 'claim') {
      const a = admitClaim(w, net, now);
      if (a.ok) claims.push(a.claim);
    }
  }
  const top = claims.reduce((m, c) => Math.max(m, c.epoch), 0);
  const winner = claims.filter((c) => c.epoch === top).sort(byClaimOrder)[0];
  const result = winner === undefined ? undefined : results.find((w) => w.key === `task/${task}/result/${winner.epoch}/${winner.worker}` && w.origin === winner.worker);
  const orphanResults = results.filter((w) => w !== result).map((w) => w.key).sort();
  const status: TaskStatus = cancelled ? 'cancelled' : result !== undefined ? 'done' : winner !== undefined && now < winner.leaseUntil ? 'claimed' : 'open';
  return { task, status, ...(winner !== undefined ? { winner } : {}), nextEpoch: top + EPOCH_START, ...(result !== undefined ? { result } : {}), orphanResults };
}

export type ClaimVerdict =
  | { readonly kind: 'won' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'lost'; readonly winner: string; readonly cause: string; readonly fix: string }
  | { readonly kind: 'superseded'; readonly epoch: number; readonly winner: string; readonly cause: string; readonly fix: string };

/** What the claimant of (epoch) is told by its own derived view: it won, it is not known yet, or it lost (apply P-3: stop or keep as orphan). */
export function claimVerdict(view: TaskView, worker: string, epoch: number): ClaimVerdict {
  const w = view.winner;
  if (w === undefined || w.epoch < epoch) return { kind: 'pending' };
  if (w.epoch === epoch && w.worker === worker) return { kind: 'won' };
  if (w.epoch === epoch) return { kind: 'lost', winner: w.worker, cause: `${w.worker} holds epoch ${epoch} of ${view.task} with an earlier claim`, fix: 'stop the work of this epoch; its result is kept as an orphan, not applied' };
  return { kind: 'superseded', epoch: w.epoch, winner: w.worker, cause: `epoch ${w.epoch} of ${view.task} is held by ${w.worker}`, fix: 'stop the work: the lease of your epoch was lost' };
}
