import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import type { AllowSetItem } from '../components/requestRows.js';
import type { AuditNote } from './adminFailure.js';
import type { AllowContext, AllowResult } from './allowFlow.js';
import type { MarkOutcome } from './allowSetFlow.js';
import type { BatchRow } from './batchAllow.js';
import type { CallerAsk } from './callerAsk.js';

/** One request to allow, with the machine it is signed for and how the progress hook names that machine. */
export interface BatchAllowItem {
  row: { id: string; shell: string; command: string; /** What the caller asked as a lifetime (a hint, untrusted). */ ask?: CallerAsk; /** How many times a refused request was refused ("105 times"). */ countText?: string; expanded?: string; peer?: string; renewal?: WaitingRenewal; inputDecl?: InputDeclaration };
  machine: { uuid: string; name: string };
  /** `self` for this machine, else the uuid: what the hold polling asks the daemon about. */
  machineRef: string;
}

/** What became of one set of the batch: its entries were signed in the policy of its machine (and the entries not ticked marked declined), or the machine refused. */
export type BatchSetOutcome = { item: AllowSetItem; status: 'posted'; picked: number; result: AllowResult; mark: MarkOutcome } | { item: AllowSetItem; status: 'failed'; message: string };

export type BatchPhase =
  | { kind: 'loading' }
  | { kind: 'info'; message: string }
  | { kind: 'failed'; message: string; auditNote?: AuditNote }
  | { kind: 'ready'; contexts: ReadonlyMap<string, AllowContext>; hint: string | undefined }
  | { kind: 'signing'; contexts: ReadonlyMap<string, AllowContext>; hint: string | undefined };

/** The rows of the single requests of a batch: the entry each is signed as (`entryOf`, else its command), its stdin declaration and its renewal. */
export function singleRowsOf(items: readonly BatchAllowItem[], entryOf: ((row: BatchAllowItem['row']) => string) | undefined): BatchRow[] {
  return items.map((i) => ({
    id: i.row.id,
    machine: i.machine,
    shell: i.row.shell,
    command: entryOf?.(i.row) ?? i.row.command,
    ...(entryOf !== undefined && entryOf(i.row) !== i.row.command ? { typed: true } : {}),
    ...(i.row.inputDecl !== undefined ? { input: i.row.inputDecl } : {}),
    ...(i.row.renewal !== undefined ? { renewal: { entry: i.row.renewal.entry, typed: i.row.renewal.typed, own: i.row.renewal.own, ...(i.row.renewal.own && i.row.peer !== undefined ? { peer: i.row.peer } : {}) } } : {}),
  }));
}
