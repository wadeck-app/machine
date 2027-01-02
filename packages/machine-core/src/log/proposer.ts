import { verifyAccepted, type SignedAccepted } from './accepted.js';
import { compareBallots, type Ballot } from './ballot.js';
import { buildCertificate, verifyCertificate, type DecisionCertificate } from './certificate.js';
import type { AcceptMsg, AcceptReply, PrepareMsg, PrepareReply, Refusal } from './messages.js';
import { checkVotingSet, hashSlotValue, majority, type SlotValue } from './slotValue.js';
import type { CounterStore } from './stores.js';
import { getErrorMessage } from '../errors.js';

// Proposer side (ordered-log.md section 5). The network is an injected Transport: `undefined` = unreachable (asleep, dropped). Replies are collected in the order of the voting set.
// The proposer's own voter is just one of the transport targets: its promise and accept are persisted by that voter before they exist (steps "own promise / own accept").
// DEFERRED: proposer hint (only randomized backoff, see ballot.ts), signed promises / justification.

export interface Transport {
  prepare(to: string, msg: PrepareMsg): Promise<PrepareReply | undefined>;
  accept(to: string, msg: AcceptMsg): Promise<AcceptReply | undefined>;
}

export interface ProposerDeps {
  self: string;
  counterStore: CounterStore;
  votingSetFor: (slot: number) => readonly string[];
  resolveKey: (id: string) => string | undefined;
}

export interface NoQuorum {
  kind: 'no-quorum';
  needed: number;
  reachable: number;
  /** Voters that did not answer usefully, in voting-set order. */
  missing: string[];
  refusals: Refusal[];
  cause: string;
  fix: string;
}
export interface Nacked {
  kind: 'nacked';
  ballot: Ballot;
  /** Highest ballot reported by the voters: retry with `seenCounter` = its counter, after a randomized backoff. */
  highest: Ballot;
}
export interface Decided {
  kind: 'decided';
  certificate: DecisionCertificate;
  value: SlotValue;
}

export type PrepareOutcome = { kind: 'ready'; ballot: Ballot; value: SlotValue; adopted: boolean } | Nacked | NoQuorum | Decided;
export type AcceptOutcome = Decided | Nacked | NoQuorum;

export class Proposer {
  constructor(private readonly deps: ProposerDeps) {}

  /** Increments and PERSISTS the counter before returning the ballot: a ballot is never reused, also across restarts. `atLeastCounter` = highest counter seen from nacks. */
  async beginBallot(atLeastCounter = 0): Promise<Ballot> {
    const next = Math.max(await this.deps.counterStore.load(), atLeastCounter) + 1;
    try {
      await this.deps.counterStore.save(next);
    } catch (e) {
      throw new Error(`proposer ${this.deps.self}: could not persist the ballot counter ${next} (${getErrorMessage(e)}); no ballot was used. Fix the disk or the store path, then retry`, { cause: e });
    }
    return { counter: next, proposer: this.deps.self };
  }

  /** Steps 1-3: prepare, then adopt rule. `own` is proposed only when no promise reports an accepted value; otherwise the value of the HIGHEST accepted ballot MUST be proposed. */
  async prepare(slot: number, transport: Transport, own: SlotValue, opts: { seenCounter?: number } = {}): Promise<PrepareOutcome> {
    const set = checkVotingSet(this.deps.votingSetFor(slot), slot);
    const ballot = await this.beginBallot(opts.seenCounter ?? 0);
    const msg: PrepareMsg = { slot, ballot };
    const replies = await Promise.all(set.map(async (to) => [to, await transport.prepare(to, msg)] as const));
    const promised = new Map<string, { accepted?: { ballot: Ballot; value: SlotValue } }>();
    const refusals = new Map<string, Refusal>();
    let highest: Ballot | undefined;
    for (const [to, r] of replies) {
      if (r === undefined) {
        continue;
      }
      if (r.kind === 'decided') {
        const learned = this.checkDecided(slot, r.certificate, r.value, set);
        if (learned !== undefined) {
          return learned;
        }
        continue;
      }
      if (r.kind === 'refuse') {
        refusals.set(to, r);
      } else if (r.kind === 'nack') {
        highest = highest === undefined || compareBallots(r.promised, highest) > 0 ? r.promised : highest;
      } else if (r.slot === slot && r.by === to && compareBallots(r.ballot, ballot) === 0 && (r.accepted === undefined || r.accepted.value.index === slot)) {
        promised.set(to, r.accepted === undefined ? {} : { accepted: r.accepted });
      }
    }
    const needed = majority(set.length);
    if (promised.size >= needed) {
      let best: { ballot: Ballot; value: SlotValue } | undefined;
      for (const p of promised.values()) if (p.accepted !== undefined && (best === undefined || compareBallots(p.accepted.ballot, best.ballot) > 0)) {
        best = p.accepted;
      }
      return { kind: 'ready', ballot, value: best === undefined ? own : best.value, adopted: best !== undefined };
    }
    if (highest !== undefined) {
      return { kind: 'nacked', ballot, highest };
    }
    return this.noQuorum(slot, 'prepare', needed, set, [...promised.keys()], refusals);
  }

  /** Steps 4-5: accept, then the certificate once a strict majority of signed `accepted` for the same (ballot, value) exists. */
  async accept(slot: number, ballot: Ballot, value: SlotValue, transport: Transport): Promise<AcceptOutcome> {
    const set = checkVotingSet(this.deps.votingSetFor(slot), slot);
    const hash = hashSlotValue(value);
    const msg: AcceptMsg = { slot, ballot, value };
    const replies = await Promise.all(set.map(async (to) => [to, await transport.accept(to, msg)] as const));
    const accepteds: SignedAccepted[] = [];
    const refusals = new Map<string, Refusal>();
    let highest: Ballot | undefined;
    for (const [to, r] of replies) {
      if (r === undefined) {
        continue;
      }
      if (r.kind === 'decided') {
        const learned = this.checkDecided(slot, r.certificate, r.value, set);
        if (learned !== undefined) {
          return learned;
        }
      } else if (r.kind === 'refuse') {
        refusals.set(to, r);
      } else if (r.kind === 'nack') {
        highest = highest === undefined || compareBallots(r.promised, highest) > 0 ? r.promised : highest;
      } else if (r.accepted.body.by === to && verifyAccepted(r.accepted, this.deps.resolveKey)) {
        accepteds.push(r.accepted);
      }
    }
    const built = buildCertificate({ slot, ballot, valueHash: hash, accepteds, votingSet: set, resolveKey: this.deps.resolveKey });
    if (built.ok) {
      return { kind: 'decided', certificate: built.certificate, value };
    }
    if (highest !== undefined) {
      return { kind: 'nacked', ballot, highest };
    }
    const good = accepteds.filter((a) => a.body.slot === slot && a.body.valueHash === hash && compareBallots(a.body.ballot, ballot) === 0).map((a) => a.body.by);
    return this.noQuorum(slot, 'accept', majority(set.length), set, good, refusals);
  }

  private checkDecided(slot: number, certificate: DecisionCertificate, value: SlotValue, set: readonly string[]): Decided | undefined {
    const ok = verifyCertificate(certificate, { votingSet: set, resolveKey: this.deps.resolveKey, value });
    return ok.ok && value.index === slot ? { kind: 'decided', certificate, value } : undefined;
  }

  private noQuorum(slot: number, phase: 'prepare' | 'accept', needed: number, set: readonly string[], good: readonly string[], refusals: ReadonlyMap<string, Refusal>): NoQuorum {
    const ok = new Set(good);
    const missing = set.filter((m) => !ok.has(m));
    const silent = missing.filter((m) => !refusals.has(m));
    const refused = [...refusals].map(([m, r]) => `; refused by: ${m}: ${r.reason} (${r.cause})`).join('');
    return {
      kind: 'no-quorum',
      needed,
      reachable: ok.size,
      missing,
      refusals: [...refusals.values()],
      // whether the command is tried again is the caller's business: not claimed here
      cause: `slot ${slot} ${phase}: ${ok.size} of ${needed} voters needed answered${refused}${silent.length > 0 ? `; no usable answer from: ${silent.join(', ')}` : ''}`,
      fix: refusals.size > 0 ? 'fix the refusals above (clock, missing admin document, missing previous slot)' : 'wake or start some of the missing machines (machine wake <name>)',
    };
  }
}
