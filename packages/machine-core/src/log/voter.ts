import { signAccepted } from './accepted.js';
import { compareBallots, type Ballot } from './ballot.js';
import type { OrderedLog } from './orderedLog.js';
import type { AcceptMsg, AcceptReply, DecidedReply, PrepareMsg, PrepareReply, Refusal, RefusalReason } from './messages.js';
import { checkVotingSet, hashSlotValue, type LogCommand, type SlotValue } from './slotValue.js';
import type { SlotVoterState, VoterStore } from './stores.js';
import { getErrorMessage } from '../errors.js';

// Voter side of single-decree Paxos per slot (ordered-log.md section 5), crash-fault model.
// - State {promised, accepted} is read from the store at each call (no cache: a restart is a new Voter on the same store) and WRITTEN BEFORE the reply is built.
//   If the write fails the error reaches the caller and NO reply exists.
// - Promises are plain, only `accepted` is signed. DEFERRED (user cut): signed promises and the justification at accept. Consequence: a compromised enrolled machine can lie in a promise
//   and break safety until it is revoked. Adopted values are therefore not exempt from validation here (see handleAccept): that can only cost liveness.
// - Voter amnesia (disk loss, backup restore) is NOT detected; only the durability of the injected store is relied on.

export type CommandCheck = (command: LogCommand) => { ok: true } | { ok: false; cause: string; fix: string };

export interface VoterDeps {
  /** This machine's id (uuid): the signer of `accepted`. */
  self: string;
  privateKeyPkcs8: Uint8Array;
  store: VoterStore;
  log: OrderedLog;
  genesis: { hash: string; at: number };
  /** Voting set of a slot (input parameter; block 9 markers will provide it). */
  votingSetFor: (slot: number) => readonly string[];
  /** Epoch seconds, injected. */
  clock: () => number;
  /** `log.skewBoundSeconds`, injected and read at each accept: not a constant. */
  skewSeconds: () => number;
  /** Command checks at first accept (schema, origin signature, enrolled and not revoked, right for the alias, size, notAfter): the caller's, from the voter's admin documents. */
  checkCommand: CommandCheck;
}

export class Voter {
  constructor(private readonly deps: VoterDeps) {}

  async handlePrepare(msg: PrepareMsg): Promise<PrepareReply> {
    const early = await this.precheck(msg.slot);
    if (early !== undefined) {
      return early;
    }
    const state = (await this.deps.store.load(msg.slot)) ?? {};
    if (state.promised !== undefined && compareBallots(msg.ballot, state.promised) < 0) {
      return { kind: 'nack', slot: msg.slot, promised: state.promised };
    }
    // an equal ballot is a retry of the same proposer: answered again, nothing to write
    if (state.promised === undefined || compareBallots(msg.ballot, state.promised) > 0) {
      await this.persist(msg.slot, { ...state, promised: msg.ballot });
    }
    return { kind: 'promise', slot: msg.slot, ballot: msg.ballot, by: this.deps.self, ...(state.accepted === undefined ? {} : { accepted: state.accepted }) };
  }

  async handleAccept(msg: AcceptMsg): Promise<AcceptReply> {
    const early = await this.precheck(msg.slot);
    if (early !== undefined) {
      return early;
    }
    const state = (await this.deps.store.load(msg.slot)) ?? {};
    if (state.promised !== undefined && compareBallots(msg.ballot, state.promised) < 0) {
      return { kind: 'nack', slot: msg.slot, promised: state.promised };
    }
    const hash = hashSlotValue(msg.value);
    // Validated at the FIRST accept of a value: a value this voter already accepted (higher ballot, same value) was validated then.
    // Without the justification (deferred) a voter that never saw an adopted value validates it in full, so an adopted value that expired meanwhile can stall (liveness), never fork (safety).
    if (state.accepted === undefined || hashSlotValue(state.accepted.value) !== hash) {
      const refusal = await this.validate(msg.slot, msg.value);
      if (refusal !== undefined) {
        return refusal;
      }
    }
    await this.persist(msg.slot, { promised: msg.ballot, accepted: { ballot: msg.ballot, value: msg.value } });
    return { kind: 'accepted', accepted: signAccepted({ slot: msg.slot, ballot: msg.ballot, valueHash: hash, by: this.deps.self }, this.deps.privateKeyPkcs8) };
  }

  private refuse(slot: number, reason: RefusalReason, cause: string, fix: string): Refusal {
    return { kind: 'refuse', slot, reason, cause, fix };
  }

  /** Voting-set membership, already decided slot, and step 0 (a voter votes at i only if it holds the decision of i-1). */
  private async precheck(slot: number): Promise<Refusal | DecidedReply | undefined> {
    if (!Number.isSafeInteger(slot) || slot < 1) {
      throw new Error(`voter: slot must be a whole number >= 1, got ${slot}`);
    }
    const set = checkVotingSet(this.deps.votingSetFor(slot), slot);
    if (!set.includes(this.deps.self)) {
      return this.refuse(slot, 'not-a-voter', `machine ${this.deps.self} is not in the voting set of slot ${slot} [${set.join(', ')}]`, 'send the message to a machine of the voting set; a machine becomes a voter only through a decided marker (block 9)');
    }
    const decided = await this.deps.log.get(slot);
    if (decided !== undefined) {
      return { kind: 'decided', slot, certificate: decided.certificate, value: decided.value };
    }
    if (slot > 1 && (await this.deps.log.get(slot - 1)) === undefined) {
      return this.refuse(slot, 'previous-not-decided', `this machine does not hold the decision of slot ${slot - 1}, so it cannot vote at slot ${slot}`, `ask a peer decided?(${slot - 1}) and call decide(${slot - 1}, certificate, value); if nobody has it, run the protocol for slot ${slot - 1} first`);
    }
    return undefined;
  }

  private async validate(slot: number, value: SlotValue): Promise<Refusal | undefined> {
    if (value.index !== slot) {
      return this.refuse(slot, 'bad-index', `the value carries index ${value.index} but it was proposed for slot ${slot}`, 'the proposer must build the value for the slot it proposes');
    }
    const expectedPrev = await this.deps.log.hashBefore(slot);
    if (value.prev !== expectedPrev) {
      return this.refuse(slot, 'bad-prev', `prev of slot ${slot} does not match the hash of the decided slot ${slot - 1} held here`, `the proposer is behind or forked: it must fetch slot ${slot - 1} (decided?(${slot - 1})) and rebuild the value`);
    }
    if (typeof value.command?.proposalId !== 'string' || value.command.proposalId.length === 0) {
      return this.refuse(slot, 'invalid-command', 'the command has no proposalId', 'the command must be a signed command with a proposalId');
    }
    const where = await this.deps.log.slotOfProposal(value.command.proposalId);
    if (where !== undefined) {
      return this.refuse(slot, 'duplicate-proposal', `proposalId ${value.command.proposalId} is already decided at slot ${where}`, 'nothing to do: that command is already in the log; drop it from the pending list');
    }
    const check = this.deps.checkCommand(value.command);
    if (!check.ok) {
      return this.refuse(slot, 'invalid-command', check.cause, check.fix);
    }
    const skew = this.deps.skewSeconds();
    if (!Number.isFinite(skew) || skew < 0) {
      throw new Error(`voter: log.skewBoundSeconds must be a non-negative number, got ${skew}: fix the network settings`);
    }
    const now = this.deps.clock();
    if (!Number.isSafeInteger(value.at) || Math.abs(value.at - now) > skew) {
      return this.refuse(slot, 'at-skew', `at=${value.at} is ${Number.isSafeInteger(value.at) ? Math.abs(value.at - now) : 'not a whole number of'} s from this machine's clock (${now}); the bound is ${skew} s`, 'check the clock of the proposer and of this machine (time sync), or raise log.skewBoundSeconds on every voter');
    }
    const floor = await this.deps.log.atFloor(slot);
    if (value.at < floor) {
      return this.refuse(slot, 'at-not-monotone', `at=${value.at} is below the at of the previous slot (${floor}): time must not go back in the log`, 'the proposer must set at to at least the previous slot at: check its clock');
    }
    return undefined;
  }

  private async persist(slot: number, state: SlotVoterState): Promise<void> {
    try {
      await this.deps.store.save(slot, state);
    } catch (e) {
      throw new Error(`voter ${this.deps.self}: could not persist the state of slot ${slot} (${getErrorMessage(e)}); NO reply was sent. Fix the disk or the store path, then retry`, { cause: e });
    }
  }
}

export type { Ballot };
