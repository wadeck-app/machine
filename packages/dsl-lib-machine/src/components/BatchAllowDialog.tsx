import React, { useEffect, useRef, useState } from 'react';
import { HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AuditNote } from '../lib/adminFailure.js';
import type { AllowApi, AllowContext, AllowResult } from '../lib/allowFlow.js';
import { aliasTicks, aliasesOfSelection, defaultTicks, entryAsBatchRow, selectionOf as setSelection } from '../lib/allowSetFlow.js';
import { groupSelection, inputGroups, type BatchRow } from '../lib/batchAllow.js';
import { singleRowsOf, type BatchAllowItem, type BatchSetOutcome } from '../lib/batchAllowModel.js';
import { lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { readOnlyDefaultKind } from '../lib/quickAllow.js';
import { AllowSetEntries } from './AllowSetEntries.js';
import type { AllowSetItem } from './requestRows.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { LifetimePicker } from './LifetimePicker.js';
import { StdinBadge } from './StdinBadge.js';
import { untilPhrase } from '../lib/allowDialogText.js';
import type { AllowDialogEvent } from './allowDialogEvent.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { submitBatchAllow } from './submitBatchAllow.js';
import { useBatchAllowPhase } from './useBatchAllowPhase.js';

export type { BatchAllowItem, BatchSetOutcome } from '../lib/batchAllowModel.js';

// The confirmation of the Allow of SEVERAL requests (the bulk action of the unified table of the Requests page, and the Review of a set): ONE lifetime, ONE passphrase (or the key held in
// the page), one policy per machine, every selected command of a machine in the same version. The sets of commands in the batch put their ticked entries in the same policy of their
// machine; the entries that were not ticked are marked declined once it is delivered (the same marking as the card of a set). Opening it reads the policy of each machine and refuses
// HERE what a policy cannot hold, before the passphrase is asked. After the signature the dialog goes away: each request shows its own progress, so one machine failing never hides another's.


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
  /** The extension window is the confirmation (one click on the page): once the policies are read and prepared, the dialog signs by itself with what it shows. An error keeps the dialog open. */
  autoSign?: boolean;
  api: AllowApi;
  /** The progress of ONE request, as for a single Allow. */
  onEvent: (item: BatchAllowItem, event: AllowDialogEvent) => void;
  /** A request whose policy was delivered (its machine answered). */
  onDone: (item: BatchAllowItem, result: AllowResult) => void;
  /** The dialog is no longer needed: cancelled, or the signature was submitted (the progress lives on the rows). */
  onClose: () => void;
}

const NO_SETS: readonly AllowSetItem[] = [];

export function BatchAllowDialog({ items, sets = NO_SETS, onSetsDone, entryOf, initialChoice, autoSign = false, api, onEvent, onDone, onClose }: BatchAllowDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // The entries of every set that are ticked: the ones the page proposes (new ones), changed by the owner below.
  const [ticks, setTicks] = useState<Readonly<Record<string, ReadonlySet<number>>>>(() => Object.fromEntries(sets.map((i) => [i.set.id, defaultTicks(i.set)])));
  const tickedOf = (i: AllowSetItem): ReadonlySet<number> => ticks[i.set.id] ?? new Set<number>();
  // The definitions the owner ticked by themselves (an alias is allowable alone): the ones a ticked entry uses come with it and are locked (`aliasTicks`).
  const [aliasPicks, setAliasPicks] = useState<Readonly<Record<string, ReadonlySet<string>>>>({});
  const explicitOf = (i: AllowSetItem): ReadonlySet<string> => aliasPicks[i.set.id] ?? new Set<string>();
  const setPicks = (i: AllowSetItem) => setSelection(i.set.entries, tickedOf(i));
  const setRows: BatchRow[] = sets.flatMap((i) => setPicks(i).picked.map((e) => entryAsBatchRow(i.set, e)));
  const singleRows: BatchRow[] = singleRowsOf(items, entryOf);
  const [choice, setChoice] = useState<LifetimeChoice>(() => initialChoice ?? ({ kind: readOnlyDefaultKind([...items.map((i) => i.row), ...setRows]), customKind: 'duration', customText: '' }));

  // Only the machines that have something to sign get a policy: a set whose entries were all unticked adds none.
  const groups = groupSelection([...singleRows, ...setRows], sets.map((i) => ({ machine: i.set.machine, aliases: aliasesOfSelection(i.set, [], explicitOf(i)) })));
  const entriesOf = (contexts: ReadonlyMap<string, AllowContext>) => groups.map((g) => ({ context: contexts.get(g.machine.uuid) as AllowContext, entries: g.entries, addAliases: g.aliases }));
  // Every machine of the batch is read once, whatever is ticked now: ticking an entry of a set later needs the policy of its machine.
  const machines = [...new Map([...items.map((i) => i.machine), ...sets.map((i) => i.set.machine)].map((m) => [m.uuid, m])).values()];
  const machineNames = machines.map((m) => m.name).join(', ');
  const count = items.length + sets.length;
  const { phase, setPhase, mounted } = useBatchAllowPhase({ api, machines, groupCount: groups.length, entriesOf });

  const resolution = lifetimeInput(choice);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const words = resolution.ok ? lifetimeWords(resolution.limits(nowSeconds), nowSeconds) : 'for the lifetime you enter';
  // The signature starts once, when the policies are ready: a refusal puts the dialog back to `ready` and the owner clicks again (never a loop).
  const confirmRef = useRef<((take: () => string | null) => void) | null>(null);
  const autoFired = useRef(false);
  useEffect(() => {
    if (autoSign && phase.kind === 'ready' && !autoFired.current) {
      autoFired.current = true;
      confirmRef.current?.(() => null);
    }
  }, [autoSign, phase.kind]);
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
      setError('Tick at least one entry or alias to allow it, or cancel. Nothing was signed.');
      return;
    }
    if (!resolution.ok) {
      setError(resolution.message);
      return;
    }
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    const passphrase = take();
    setError(null);
    setPhase({ kind: 'signing', contexts, hint });
    submitBatchAllow({
      api,
      entries: entriesOf(contexts),
      flags: resolution.flags,
      passphrase,
      items,
      sets,
      // The ticks are those of this moment: the owner may have changed them since the dialog opened.
      picks: sets.map((i) => {
        const pick = setPicks(i);
        // Definitions ticked alone decide no entry: nothing is marked declined (the set keeps waiting, the entries come after the alias).
        return { item: i, ...pick, toDecline: pick.picked.length === 0 && aliasesOfSelection(i.set, [], explicitOf(i)).length > 0 ? [] : pick.toDecline };
      }),
      mounted,
      onEvent,
      onDone,
      onSetsDone,
      onClose,
      onRefused: (message, note) => {
        setError(message);
        setAuditNote(note);
        setPhase({ kind: 'ready', contexts, hint });
      },
    });
  };

  confirmRef.current = confirm;
  const stdin = inputGroups(groups.flatMap((g) => g.rows));
  const exact = items.every((i) => (entryOf?.(i.row) ?? i.row.command) === i.row.command) && setRows.every((r) => r.typed !== true);
  const notes = [
    ...groups.map((g) => `${g.machine.name}: ${g.entries.length} ${g.entries.length === 1 ? 'entry' : 'entries'}${g.aliases.length > 0 ? ` and the ${g.aliases.length === 1 ? 'definition' : 'definitions'} of ${g.aliases.map((a) => `<@${a.name}>`).join(', ')}` : ''} in one policy.`),
    // A command alias (command-aliases.md): the entry is signed in alias form, so it follows the alias; the full expansion is said here, never only the short form.
    ...items.flatMap((i) => {
      const names = [...new Set([...i.row.command.matchAll(/<@([a-z][a-z0-9_-]*)>/g)].map((m) => m[1]))];
      return names.length === 0 ? [] : [`"${i.row.command}" follows ${names.map((n) => `<@${n}>`).join(', ')}${i.row.expanded !== undefined ? ` and runs ${i.row.expanded}` : ''}: if the alias changes later, this entry changes with it.`];
    }),
    // The ticked entries of a set follow their alias the same way (command-aliases.md section 7).
    ...sets.flatMap((i) =>
      setPicks(i).picked.flatMap((e) => {
        const names = [...new Set([...e.text.matchAll(/<@([a-z][a-z0-9_-]*)>/g)].map((m) => m[1]))];
        return names.length === 0 ? [] : [`"${e.text}" follows ${names.map((n) => `<@${n}>`).join(', ')}${e.expanded !== undefined ? ` and runs ${e.expanded}` : ''}: if the alias changes later, this entry changes with it.`];
      }),
    ),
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
            <HorizontalStack key={JSON.stringify(g.input)} wrap align="items-center" gap="gap-1.5" data-testid="stdin-group">
              <StdinBadge decl={g.input} />
              <Text tone="muted" size="xs" text={`${g.count} ${g.count === 1 ? 'request' : 'requests'}`} />
            </HorizontalStack>
          ))}
        </VerticalStack>
      )}
      {sets.map((i) => (
        <VerticalStack key={i.set.id} gap="gap-1">
          <Text size="sm" text={`Set "${i.set.name}" from ${i.set.peerText}: ${setPicks(i).picked.length} of ${i.set.entries.length} entries ticked. The entries you do not tick are marked declined for the caller.`} />
          <AllowSetEntries
            entries={i.set.entries}
            ticked={tickedOf(i)}
            aliases={i.set.proposedAliases ?? []}
            aliasTicks={aliasTicks(i.set, tickedOf(i), explicitOf(i))}
            canAllow
            frozen={busy}
            onToggleAlias={(name, on) =>
              setAliasPicks((prev) => {
                const next = new Set(prev[i.set.id] ?? []);
                if (on) next.add(name);
                else next.delete(name);
                return { ...prev, [i.set.id]: next };
              })
            }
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

