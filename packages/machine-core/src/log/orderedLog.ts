import { verifyCertificate, type DecisionCertificate } from './certificate.js';
import { checkVotingSet, hashSlotValue, type SlotValue } from './slotValue.js';
import type { DecidedEntry, DecidedStore } from './stores.js';

// The decided prefix of the log: `decided?(i)` and `decide(i, cert, v)`. The SAME two functions serve the orphan-slot case now and catch-up later (ordered-log.md sections 5 and 6).
// Entries are appended without a hole; `decidedCursor()` is the highest decided index. Deciding never waits for apply.

export interface OrderedLogDeps {
  store: DecidedStore;
  /** The genesis anchor: `prev` of slot 1 is its hash; its `at` is the floor of slot 1. Anchors beyond genesis are DEFERRED. */
  genesis: { hash: string; at: number };
  /** Voting set of a slot (input: markers of block 9 will define it). */
  votingSetFor: (slot: number) => readonly string[];
  resolveKey: (id: string) => string | undefined;
}

export class OrderedLog {
  constructor(private readonly deps: OrderedLogDeps) {}

  /** decided?(i): the decision of slot i, or undefined. */
  get(index: number): Promise<DecidedEntry | undefined> {
    return this.deps.store.get(index);
  }

  decidedCursor(): Promise<number> {
    return this.deps.store.last();
  }

  slotOfProposal(proposalId: string): Promise<number | undefined> {
    return this.deps.store.findProposal(proposalId);
  }

  /** The `prev` that slot `index` must carry; throws when slot index-1 is not decided here. */
  async hashBefore(index: number): Promise<string> {
    if (index === 1) {
      return this.deps.genesis.hash;
    }
    const before = await this.deps.store.get(index - 1);
    if (before === undefined) {
      throw new Error(`slot ${index - 1} is not decided on this machine: fetch it (decided?(${index - 1})) before working on slot ${index}`);
    }
    return hashSlotValue(before.value);
  }

  /** The `at` floor of slot `index`: the previous decided slot's `at`, or the genesis `at`. */
  async atFloor(index: number): Promise<number> {
    if (index === 1) {
      return this.deps.genesis.at;
    }
    const before = await this.deps.store.get(index - 1);
    if (before === undefined) {
      throw new Error(`slot ${index - 1} is not decided on this machine: fetch it (decided?(${index - 1})) before working on slot ${index}`);
    }
    return before.value.at;
  }

  /**
   * decide(i, cert, v): records slot i after verifying everything that does not need a clock: the certificate against the voting set, that it certifies v, index and prev chain.
   * Idempotent for the same value. A DIFFERENT value for a decided slot throws: it means safety was broken (a compromised or amnesiac voter), never retried silently.
   * `at` is NOT re-checked here: a majority accepted it; a machine replaying days later must take what was decided.
   */
  async decide(index: number, certificate: DecisionCertificate, value: SlotValue): Promise<void> {
    const existing = await this.deps.store.get(index);
    if (existing !== undefined) {
      if (hashSlotValue(existing.value) === hashSlotValue(value)) {
        return;
      }
      throw new Error(`SAFETY VIOLATION: slot ${index} is decided here with one value and a certificate presents another: two values for one slot. A voter lost or ignored its persisted state, or a key is compromised. Stop applying, keep both certificates, and revoke the signers found in both (machine admin revoke)`);
    }
    const cursor = await this.deps.store.last();
    if (index !== cursor + 1) {
      throw new Error(`cannot decide slot ${index}: slot ${cursor + 1} is not decided here yet. Fetch the slots in order from ${cursor + 1} (a hole would break the chain)`);
    }
    if (value.index !== index || certificate.slot !== index) {
      throw new Error(`cannot decide slot ${index}: the value or certificate is for another slot (value ${value.index}, certificate ${certificate.slot})`);
    }
    const checked = verifyCertificate(certificate, { votingSet: checkVotingSet(this.deps.votingSetFor(index), index), resolveKey: this.deps.resolveKey, value });
    if (!checked.ok) {
      throw new Error(`certificate of slot ${index} refused (${checked.reason}): ${checked.message}`);
    }
    const expectedPrev = await this.hashBefore(index);
    if (value.prev !== expectedPrev) {
      throw new Error(`cannot decide slot ${index}: its prev does not match the hash of slot ${index - 1} held here (the chain forks, or the value was altered)`);
    }
    await this.deps.store.put(index, { value, certificate });
  }
}
