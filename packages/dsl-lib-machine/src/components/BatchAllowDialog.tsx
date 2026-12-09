import React, { useEffect, useRef, useState } from 'react';
import { Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { failedBatch, loadContexts, prepareBatch, readAdminKeyHint, signAndSubmitBatch, type AllowApi, type AllowContext, type AllowResult } from '../lib/allowFlow.js';
import { defaultTicks, entryAsBatchRow, markDeclined, selectionOf as setSelection, type MarkOutcome } from '../lib/allowSetFlow.js';
import { groupSelection, inputGroups, type BatchRow } from '../lib/batchAllow.js';
import { lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { readOnlyDefaultKind } from '../lib/quickAllow.js';
import { AllowSetEntries } from './AllowSetEntries.js';
import type { AllowSetItem } from './AllowSets.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { LifetimePicker } from './LifetimePicker.js';
import { StdinBadge } from './StdinBadge.js';
import { untilPhrase, type AllowDialogEvent } from './AllowDialog.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';

// The confirmation of the Allow of SEVERAL requests (the bulk action of the unified table of the Requests page, and the Review of a set): ONE lifetime, ONE passphrase (or the key held in
// the page), one policy per machine, every selected command of a machine in the same version. The sets of commands in the batch put their ticked entries in the same policy of their
// machine; the entries that were not ticked are marked declined once it is delivered (the same marking as the card of a set). Opening it reads the policy of each machine and refuses
// HERE what a policy cannot hold, before the passphrase is asked. After the signature the dialog goes away: each request shows its own progress, so one machine failing never hides another's.

/** One request to allow, with the machine it is signed for and how the progress hook names that machine. */
export interface BatchAllowItem {
  row: { id: string; shell: string; command: string; peer?: string; renewal?: WaitingRenewal; inputDecl?: InputDeclaration };
  machine: { uuid: string; name: string };
  /** `self` for this machine, else the uuid: what the hold polling asks the daemon about. */
  machineRef: string;
}

/** What became of one set of the batch: its entries were signed in the policy of its machine (and the entries not ticked marked declined), or the machine refused. */
export type BatchSetOutcome = { item: AllowSetItem; status: 'posted'; picked: number; result: AllowResult; mark: MarkOutcome } | { item: AllowSetItem; status: 'failed'; message: string };

export interface BatchAllowDialogProps {
  items: BatchAllowItem[];
  /** The sets of commands in the batch: their entries (ticked as the page proposes, changed here) are signed in the SAME policy per machine as the single requests. */
  sets?: readonly AllowSetItem[];
  /** Every set of the batch, once its machine answered (the dialog has closed by then). A failed mark is in `mark`: the owner shows it, never silent. */
  onSetsDone?: (outcomes: BatchSetOutcome[]) => void;
  /** The entry text each request is signed as (its generic template, or its command). Absent: the command of the request. */
  entryOf?: (row: BatchAllowItem['row']) => string;
  /** The lifetime the dialog opens with (the option picked in the batch bar). Absent: the default of the selection. The owner can change it here. */
  initialChoice?: LifetimeChoice;
  api: AllowApi;
  /** The progress of ONE request, as for a single Allow. */
  onEvent: (item: BatchAllowItem, event: AllowDialogEvent) => void;
  /** A request whose policy was delivered (its machine answered). */
  onDone: (item: BatchAllowItem, result: AllowResult) => void;
  /** The dialog is no longer needed: cancelled, or the signature was submitted (the progress lives on the rows). */
  onClose: () => void;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'info'; message: string }
  | { kind: 'failed'; message: string; auditNote?: AuditNote }
  | { kind: 'ready'; contexts: ReadonlyMap<string, AllowContext>; hint: string | undefined }
  | { kind: 'signing'; contexts: ReadonlyMap<string, AllowContext>; hint: string | undefined };

const NO_SETS: readonly AllowSetItem[] = [];

export function BatchAllowDialog({ items, sets = NO_SETS, onSetsDone, entryOf, initialChoice, api, onEvent, onDone, onClose }: BatchAllowDialogProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // The entries of every set that are ticked: the ones the page proposes (new ones), changed by the owner below.
  const [ticks, setTicks] = useState<Readonly<Record<string, ReadonlySet<number>>>>(() => Object.fromEntries(sets.map((i) => [i.set.id, defaultTicks(i.set)])));
  const tickedOf = (i: AllowSetItem): ReadonlySet<number> => ticks[i.set.id] ?? new Set<number>();
  const setPicks = (i: AllowSetItem) => setSelection(i.set.entries, tickedOf(i));
  const setRows: BatchRow[] = sets.flatMap((i) => setPicks(i).picked.map((e) => entryAsBatchRow(i.set, e)));
  const singleRows: BatchRow[] = items.map((i) => ({
    id: i.row.id,
    machine: i.machine,
    shell: i.row.shell,
    command: entryOf?.(i.row) ?? i.row.command,
    ...(entryOf !== undefined && entryOf(i.row) !== i.row.command ? { typed: true } : {}),
    ...(i.row.inputDecl !== undefined ? { input: i.row.inputDecl } : {}),
    ...(i.row.renewal !== undefined ? { renewal: { entry: i.row.renewal.entry, typed: i.row.renewal.typed, own: i.row.renewal.own, ...(i.row.renewal.own && i.row.peer !== undefined ? { peer: i.row.peer } : {}) } } : {}),
  }));
  const [choice, setChoice] = useState<LifetimeChoice>(() => initialChoice ?? ({ kind: readOnlyDefaultKind([...items.map((i) => i.row), ...setRows]), customKind: 'duration', customText: '' }));
  const mounted = useRef(true);

  // Only the machines that have something to sign get a policy: a set whose entries were all unticked adds none.
  const groups = groupSelection([...singleRows, ...setRows]);
  const entriesOf = (contexts: ReadonlyMap<string, AllowContext>) => groups.map((g) => ({ context: contexts.get(g.machine.uuid) as AllowContext, entries: g.entries }));
  // Every machine of the batch is read once, whatever is ticked now: ticking an entry of a set later needs the policy of its machine.
  const machines = [...new Map([...items.map((i) => i.machine), ...sets.map((i) => i.set.machine)].map((m) => [m.uuid, m])).values()];
  const machineNames = machines.map((m) => m.name).join(', ');
  const count = items.length + sets.length;

  useEffect(() => {
    mounted.current = true;
    (async () => {
      let contexts: ReadonlyMap<string, AllowContext> | undefined;
      try {
        const read = await loadContexts(api, machines.map((m) => m.uuid));
        contexts = new Map(machines.map((m, i) => [m.uuid, read[i] as AllowContext]));
        // Everything the policies can refuse is refused now, before the passphrase: nothing is signed for any machine when one refuses.
        if (groups.length > 0) {
          const prepared = await prepareBatch(entriesOf(contexts), {}, Math.floor(Date.now() / 1000));
          if (!mounted.current) {
            return;
          }
          if (prepared.every((p) => !p.changed)) {
            setPhase({ kind: 'info', message: `The selected commands are already allowed on ${prepared.map((p) => `"${p.machine.name}"`).join(', ')}: nothing to sign.` });
            return;
          }
        }
        // The hint of the key is stored in clear: on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'ready', contexts, hint });
        }
      } catch (e) {
        // A command the policy cannot hold, a base the pinned key did not sign: refused here, before any daemon route. ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, contexts !== undefined && groups.length > 0 ? failedBatch(entriesOf(contexts)) : { action: 'allow' as const }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'failed', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
    // The selection is fixed for the life of the dialog (the parent keys it by the selection); the ticks of the sets are read when the owner confirms.
  }, []);

  const resolution = lifetimeInput(choice);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const words = resolution.ok ? lifetimeWords(resolution.limits(nowSeconds), nowSeconds) : 'for the lifetime you enter';
  const title = `Allow ${count} ${count === 1 ? 'request' : 'requests'} on ${machineNames}?`;

  if (phase.kind === 'loading') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" onConfirm={() => undefined} onCancel={onClose} notes={['Checking the current policies...']} />;
  }
  if (phase.kind === 'info' || phase.kind === 'failed') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" error={phase.kind === 'failed' ? phase.message : null} errorNote={phase.kind === 'failed' ? (phase.auditNote ?? null) : null} notes={phase.kind === 'info' ? [phase.message] : []} onConfirm={() => undefined} onCancel={onClose} />;
  }

  const { contexts, hint } = phase;
  const confirm = (take: () => string | null) => {
    // Nothing ticked anywhere, or an invalid lifetime, stops here before the passphrase is taken: the field keeps what was typed and nothing is signed.
    if (groups.length === 0) {
      setError('Tick at least one entry to allow it, or cancel. Nothing was signed.');
      return;
    }
    if (!resolution.ok) {
      setError(resolution.message);
      return;
    }
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    setError(null);
    setPhase({ kind: 'signing', contexts, hint });
    let signed = false;
    // The ticks are those of this moment: the owner may have changed them since the dialog opened.
    const picks = sets.map((i) => ({ item: i, ...setPicks(i) }));
    signAndSubmitBatch(api, entriesOf(contexts), resolution.flags, passphrase, Math.floor(Date.now() / 1000), () => {
      signed = true;
      // Every policy is signed and the key locked: each request starts its own progress, and the dialog goes.
      for (const item of items) {
        onEvent(item, { type: 'start' });
        onEvent(item, { type: 'signed' });
      }
      onClose();
    }).then(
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
        if (setOutcomes.length > 0) onSetsDone?.(setOutcomes);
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
          setError(message);
          setAuditNote(auditNoteOf(e) ?? null);
          setPhase({ kind: 'ready', contexts, hint });
        }
      },
    );
  };

  const stdin = inputGroups(groups.flatMap((g) => g.rows));
  const exact = items.every((i) => (entryOf?.(i.row) ?? i.row.command) === i.row.command) && setRows.every((r) => r.typed !== true);
  const notes = [
    ...groups.map((g) => `${g.machine.name}: ${g.entries.length} ${g.entries.length === 1 ? 'entry' : 'entries'} in one policy.`),
    ...(groups.length > 1 ? [`${groups.length} machines, ${groups.length} policies, one passphrase.`] : []),
  ];
  const busy = phase.kind === 'signing';
  return (
    <ConfirmSignModal
      title={title}
      summary={`${count} selected ${count === 1 ? 'request' : 'requests'}, one lifetime for all.`}
      consequence={`Every trusted peer may then run ${exact ? (count === 1 ? 'exactly this command' : 'exactly these commands') : 'these commands and every variant of the generic ones'} on ${machineNames} ${untilPhrase(words)}.`}
      folded={
        <VerticalStack gap="gap-1">
          {notes.map((n) => (
            <LabelledStack as="p" direction="block" key={n}>
              <Text tone="muted" size="sm" text={n} />
            </LabelledStack>
          ))}
        </VerticalStack>
      }
      details={[]}
      warning=""
      confirmLabel="Sign and allow"
      busy={busy}
      error={error}
      errorNote={error === null ? null : auditNote}
      hint={hint ?? null}
      extensionSigning
      extensionIdentity={{ adminKeyId: (contexts.values().next().value as AllowContext).adminKeyId, adminPublicKey: (contexts.values().next().value as AllowContext).adminPublicKey }}
      onConfirm={confirm}
      onCancel={onClose}
    >
      {/* Visible, not folded: the payload on stdin is part of what this signature allows (one badge per distinct declaration). */}
      {stdin.length > 0 && (
        <VerticalStack gap="gap-1">
          {stdin.map((g) => (
            <LabelledStack key={JSON.stringify(g.input)} direction="row" wrap align="center" gap="1.5" textXs testId="stdin-group">
              <StdinBadge decl={g.input} />
              <TextRun tone="muted" text={`${g.count} ${g.count === 1 ? 'request' : 'requests'}`} />
            </LabelledStack>
          ))}
        </VerticalStack>
      )}
      {sets.map((i) => (
        <VerticalStack key={i.set.id} gap="gap-1">
          <Text size="sm" text={`Set "${i.set.name}" from ${i.set.peerText}: ${setPicks(i).picked.length} of ${i.set.entries.length} entries ticked. The entries you do not tick are marked declined for the caller.`} />
          <AllowSetEntries
            entries={i.set.entries}
            ticked={tickedOf(i)}
            canAllow
            frozen={busy}
            onToggle={(index, on) =>
              setTicks((prev) => {
                const next = new Set(prev[i.set.id] ?? []);
                if (on) next.add(index);
                else next.delete(index);
                return { ...prev, [i.set.id]: next };
              })
            }
          />
        </VerticalStack>
      ))}
      {sets.length > 0 && <Text size="xs" tone="muted" text="One lifetime for every entry: the hints of the callers are shown on the entries, they are not applied here." />}
      <LifetimePicker choice={choice} onChange={setChoice} busy={busy} label="How long?" quiet />
    </ConfirmSignModal>
  );
}

