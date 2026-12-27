import type React from 'react';
import { auditNoteOf, type AuditNote } from '../lib/adminFailure.js';
import { signAndSubmitBatch, type AllowApi, type AllowResult } from '../lib/allowFlow.js';
import { markDeclined, type selectionOf } from '../lib/allowSetFlow.js';
import type { BatchAllowItem, BatchSetOutcome } from '../lib/batchAllowModel.js';
import type { AllowSetItem } from './requestRows.js';
import type { AllowDialogEvent } from './allowDialogEvent.js';

export interface SubmitBatchInput {
  api: AllowApi;
  /** One entry list per machine, with its context (the same value `signAndSubmitBatch` takes). */
  entries: Parameters<typeof signAndSubmitBatch>[1];
  flags: Parameters<typeof signAndSubmitBatch>[2];
  /** The typed passphrase, or null when the key held in the page or the extension signs. */
  passphrase: string | null;
  items: readonly BatchAllowItem[];
  sets: readonly AllowSetItem[];
  /** The ticks of the sets at this moment: the owner may have changed them since the dialog opened. */
  picks: Array<{ item: AllowSetItem } & ReturnType<typeof selectionOf>>;
  mounted: React.RefObject<boolean>;
  onEvent: (item: BatchAllowItem, event: AllowDialogEvent) => void;
  onDone: (item: BatchAllowItem, result: AllowResult) => void;
  onSetsDone: ((outcomes: BatchSetOutcome[]) => void) | undefined;
  /** Every policy is signed and the key locked: the sets wait for their machine. */
  onSetsSigned?: () => void;
  onClose: () => void;
  /** The machines the person chose to sign on the copy held here, without reading them (MACH-174); the others are read. Absent: every machine is read. */
  copyFor?: ReadonlySet<string>;
  /** The failure came before the signature was submitted: the dialog stays, with the message, the audit note and the error itself (a machine that could not be read carries its own choice). */
  onRefused: (message: string, note: AuditNote | null, error: unknown) => void;
}

/** Signs and posts the batch, then tells each request and each set what became of it (one failing machine never hides another's outcome). */
export function submitBatchAllow({ api, entries, flags, passphrase, items, sets, picks, mounted, onEvent, onDone, onSetsDone, onSetsSigned, onClose, copyFor, onRefused }: SubmitBatchInput): void {
  let signed = false;
  signAndSubmitBatch(api, entries, flags, passphrase, Math.floor(Date.now() / 1000), () => {
    signed = true;
    // Every policy is signed and the key locked: each request starts its own progress, and the dialog goes.
    for (const item of items) {
      onEvent(item, { type: 'start' });
      onEvent(item, { type: 'signed' });
    }
    onSetsSigned?.();
    onClose();
  }, { copyFor: copyFor ?? new Set() }).then(
    async (outcomes) => {
      passphrase = '';
      const setOutcomes: BatchSetOutcome[] = [];
      for (const outcome of outcomes) {
        for (const item of items.filter((i) => i.machine.uuid === outcome.machine.uuid)) {
          // The requests of a machine share its outcome (one policy, one delivery); one whose entry was already allowed was not signed: it says so.
          if (outcome.status === 'posted') {
            onEvent(item, { type: 'result', result: outcome.result });
            onDone(item, outcome.result);
          } else {
            onEvent(item, { type: 'failed', message: outcome.message, ...(outcome.status === 'failed' && outcome.auditNote !== undefined ? { auditNote: outcome.auditNote } : {}) });
          }
        }
        for (const pick of picks.filter((p) => p.item.set.machine.uuid === outcome.machine.uuid)) {
          if (outcome.status === 'posted') {
            // The policy IS delivered: the entries that were not ticked are marked declined, and a mark that fails is an outcome the owner reads, never silent.
            const mark = await markDeclined(api, { id: pick.item.set.id, machineRef: pick.item.machineRef, declined: pick.toDecline });
            setOutcomes.push({ item: pick.item, status: 'posted', picked: pick.picked.length, result: outcome.result, mark });
          } else {
            setOutcomes.push({ item: pick.item, status: 'failed', message: outcome.message });
          }
        }
      }
      if (setOutcomes.length > 0) {
        onSetsDone?.(setOutcomes);
      }
    },
    (e: unknown) => {
      passphrase = '';
      const message = (e as Error).message;
      if (signed) {
        // Cannot happen after the signature (every post is caught per machine); never silent if it does.
        const note = auditNoteOf(e);
        for (const item of items) {
          onEvent(item, { type: 'failed', message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
        onSetsDone?.(sets.map((item) => ({ item, status: 'failed' as const, message })));
        return;
      }
      if (mounted.current) {
        onRefused(message, auditNoteOf(e) ?? null, e);
      }
    },
  );
}
