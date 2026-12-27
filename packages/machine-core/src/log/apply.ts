import type { OrderedLog } from './orderedLog.js';
import type { SlotValue } from './slotValue.js';
import type { ApplyRecord, ApplyStore } from './stores.js';
import { getErrorMessage } from '../errors.js';

// Apply side (ordered-log.md section 6): the `applied` cursor follows `decided` without ever blocking it. Commands are applied in log order, once per machine, deduped on proposalId.
// `machine` fires no effect itself: the registered handler does. Not built here: resume token / position(), acks, `machine log resolve` (human CLI), compaction.

export interface ApplyContext {
  index: number;
  proposalId: string;
  at: number;
  command: SlotValue['command'];
}
export type HandlerOutcome = { state: 'done' } | { state: 'failed'; cause: string; fix: string } | { state: 'skipped'; reason: string };
export type ApplyHandler = (ctx: ApplyContext) => Promise<HandlerOutcome>;

export interface ApplierDeps {
  log: OrderedLog;
  store: ApplyStore;
  handler: ApplyHandler;
  /** True when the tool dedupes on proposalId, so a `started` entry found after a crash may be handed to it again. False = that entry becomes in-doubt and this machine stops applying there. */
  canRerun: boolean;
}

export type ApplyStep = { kind: 'idle' } | { kind: 'applied'; index: number; record: ApplyRecord } | { kind: 'paused'; index: number; cause: string; fix: string };

export class Applier {
  constructor(private readonly deps: ApplierDeps) {}

  /** Applies the next decided entry, if any. One entry per call: the caller loops. */
  async applyNext(): Promise<ApplyStep> {
    const { log, store } = this.deps;
    const index = (await store.applied()) + 1;
    const entry = await log.get(index);
    if (entry === undefined) {
      return { kind: 'idle' };
    }
    const { proposalId, ...rest } = entry.value.command;
    void rest;
    const existing = await store.record(proposalId);
    if (existing !== undefined && existing.index !== index) {
      // the same command decided at another slot: recorded, never run again
      const record: ApplyRecord = { index, state: 'duplicate', cause: `proposalId ${proposalId} was already applied at slot ${existing.index}` };
      await store.setIndexOutcome(index, record);
      await store.setApplied(index);
      return { kind: 'applied', index, record };
    }
    if (existing !== undefined) {
      if (existing.state === 'in-doubt') {
        return this.paused(index, proposalId);
      }
      if (existing.state === 'started') {
        if (!this.deps.canRerun) {
          await store.setRecord(proposalId, { index, state: 'in-doubt', cause: 'the process stopped after `started` and the handler cannot be called again safely' });
          return this.paused(index, proposalId);
        }
      } else {
        // final record found, cursor not moved yet (crash between the two writes): just move it
        await store.setApplied(index);
        return { kind: 'applied', index, record: existing };
      }
    }
    // `started` is persisted BEFORE the tool runs the command
    await store.setRecord(proposalId, { index, state: 'started' });
    let outcome: HandlerOutcome;
    try {
      outcome = await this.deps.handler({ index, proposalId, at: entry.value.at, command: entry.value.command });
    } catch (e) {
      outcome = { state: 'failed', cause: `the handler threw: ${getErrorMessage(e)}`, fix: 'read the tool log on this machine; the entry stays recorded as failed, the log goes on' };
    }
    const record: ApplyRecord = { index, ...outcome };
    await store.setRecord(proposalId, record);
    await store.setApplied(index);
    return { kind: 'applied', index, record };
  }

  private paused(index: number, proposalId: string): ApplyStep {
    return {
      kind: 'paused',
      index,
      cause: `slot ${index} (${proposalId}) is in doubt: the process stopped while the handler ran and the handler cannot dedupe`,
      fix: `a human must resolve it (done, rerun or skip); every later command on this machine waits behind it and the local tool state is stale until then. The resolve command is not built yet`,
    };
  }
}
