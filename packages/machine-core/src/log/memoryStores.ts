import type { ApplyRecord, ApplyStore, CounterStore, DecidedEntry, DecidedStore, SlotVoterState, VoterStore } from './stores.js';

// In-memory stores (tests and simulations). They copy on save and load, like a disk would. Failure hooks simulate a refused write or a crash after the write.

const copy = <T>(x: T): T => structuredClone(x);

export class MemoryVoterStore implements VoterStore {
  readonly slots = new Map<number, SlotVoterState>();
  failSave = false;
  /** Called after the state is written, before `save` resolves: throw to simulate a crash between persist and reply. */
  afterSave: (() => void) | undefined;
  async load(slot: number): Promise<SlotVoterState | undefined> {
    const s = this.slots.get(slot);
    return s === undefined ? undefined : copy(s);
  }
  async save(slot: number, state: SlotVoterState): Promise<void> {
    if (this.failSave) {
      throw new Error('disk write refused (simulated)');
    }
    this.slots.set(slot, copy(state));
    this.afterSave?.();
  }
}

export class MemoryCounterStore implements CounterStore {
  value = 0;
  failSave = false;
  async load(): Promise<number> {
    return this.value;
  }
  async save(counter: number): Promise<void> {
    if (this.failSave) {
      throw new Error('disk write refused (simulated)');
    }
    this.value = counter;
  }
}

export class MemoryDecidedStore implements DecidedStore {
  readonly entries = new Map<number, DecidedEntry>();
  async get(index: number): Promise<DecidedEntry | undefined> {
    const e = this.entries.get(index);
    return e === undefined ? undefined : copy(e);
  }
  async put(index: number, entry: DecidedEntry): Promise<void> {
    this.entries.set(index, copy(entry));
  }
  async last(): Promise<number> {
    return this.entries.size === 0 ? 0 : Math.max(...this.entries.keys());
  }
  async findProposal(proposalId: string): Promise<number | undefined> {
    for (const [i, e] of this.entries) if (e.value.command.proposalId === proposalId) {
      return i;
    }
    return undefined;
  }
}

export class MemoryApplyStore implements ApplyStore {
  cursor = 0;
  readonly records = new Map<string, ApplyRecord>();
  readonly indexOutcomes = new Map<number, ApplyRecord>();
  /** Return an error to make `setRecord` throw AFTER nothing was written (simulated crash before that write). */
  crashOnSet: ((record: ApplyRecord) => Error | undefined) | undefined;
  async applied(): Promise<number> {
    return this.cursor;
  }
  async setApplied(index: number): Promise<void> {
    this.cursor = index;
  }
  async record(proposalId: string): Promise<ApplyRecord | undefined> {
    const r = this.records.get(proposalId);
    return r === undefined ? undefined : copy(r);
  }
  async setRecord(proposalId: string, record: ApplyRecord): Promise<void> {
    const crash = this.crashOnSet?.(record);
    if (crash !== undefined) {
      throw crash;
    }
    this.records.set(proposalId, copy(record));
  }
  async setIndexOutcome(index: number, record: ApplyRecord): Promise<void> {
    this.indexOutcomes.set(index, copy(record));
  }
}
