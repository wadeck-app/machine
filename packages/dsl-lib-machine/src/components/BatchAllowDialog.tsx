import React, { useEffect, useRef, useState } from 'react';
import { Spinner, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AuditNote } from '../lib/adminFailure.js';
import type { AllowApi, AllowContext, AllowResult } from '../lib/allowFlow.js';
import { aliasesOfSelection, entryAsBatchRow } from '../lib/allowSetFlow.js';
import { groupSelection, type BatchRow } from '../lib/batchAllow.js';
import { singleRowsOf, type BatchAllowItem, type BatchSetOutcome } from '../lib/batchAllowModel.js';
import { lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { BatchReadUnavailableError } from '../lib/policyReadFlow.js';
import { repeatedAskHint } from '../lib/repeatedAskHint.js';
import { readOnlyDefaultKind } from '../lib/quickAllow.js';
import type { AllowSetItem } from './requestRows.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { LifetimePicker } from './LifetimePicker.js';
import { GrantList } from './GrantList.js';
import { grantEntries, grantSummary, hintedLifetime, setAllowTitle } from '../lib/grantBlock.js';
import { untilPhrase } from '../lib/allowDialogText.js';
import type { AllowDialogEvent } from './allowDialogEvent.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { submitBatchAllow } from './submitBatchAllow.js';
import type { SetSelection } from './useSetTicks.js';
import { useBatchAllowPhase } from './useBatchAllowPhase.js';

export type { BatchAllowItem, BatchSetOutcome } from '../lib/batchAllowModel.js';

// The confirmation of the Allow of SEVERAL requests (the bulk action of the unified table of the Requests page, and the Review of a set): ONE lifetime, ONE passphrase (or the key held in
// the page), one policy per machine, every selected command of a machine in the same version. The sets of commands in the batch put their ticked entries in the same policy of their
// machine; the entries that were not ticked are marked declined once it is delivered (the same marking as the card of a set). Opening it reads the policy of each machine and refuses
// HERE what a policy cannot hold, before the passphrase is asked. After the signature the dialog goes away: each request shows its own progress, so one machine failing never hides another's.


export interface BatchAllowDialogProps {
  items: BatchAllowItem[];
  /** The sets of commands in the batch: what is ticked in their open rows (`selections`, read at the click) is signed in the SAME policy per machine as the single requests. Nothing is ticked here (D-set-actions-in-bar). */
  sets?: readonly AllowSetItem[];
  /** What is ticked in each set, by set id: its entries, its definitions, and the entries to mark declined. */
  selections?: Readonly<Record<string, SetSelection>>;
  /** Every set of the batch, once its machine answered (the dialog has closed by then). A failed mark is in `mark`: the owner shows it, never silent. */
  onSetsDone?: (outcomes: BatchSetOutcome[]) => void;
  /** The policies are signed (the dialog goes away): the sets whose entries were signed wait for their machine. */
  onSetsSigned?: (sets: readonly AllowSetItem[], singles: readonly BatchAllowItem[]) => void;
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
const EMPTY_SELECTION: SetSelection = { ticked: new Set(), aliasPicks: new Set(), aliasSel: { signed: new Set(), lockedBy: new Map() }, picked: [], signedAliases: [], toDecline: [] };
const NO_SELECTIONS: Readonly<Record<string, SetSelection>> = {};

export function BatchAllowDialog({ items, sets = NO_SETS, selections = NO_SELECTIONS, onSetsDone, onSetsSigned, entryOf, initialChoice, autoSign = false, api, onEvent, onDone, onClose }: BatchAllowDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // Machines that could not be read (MACH-174): nothing was signed; the dialog lists each with its fix and, when every one holds a copy, offers the explicit choice to sign on those copies.
  const [unreadable, setUnreadable] = useState<BatchReadUnavailableError | null>(null);
  // What the owner ticked in the open rows of the sets, as it was at the click: the dialog reads it, it changes nothing.
  const selectionOf = (i: AllowSetItem): SetSelection => selections[i.set.id] ?? EMPTY_SELECTION;
  const setRows: BatchRow[] = sets.flatMap((i) => selectionOf(i).picked.map((e) => entryAsBatchRow(i.set, e)));
  const singleRows: BatchRow[] = singleRowsOf(items, entryOf);
  // What the callers asked as a lifetime (Q4): pre-filled when they all agree, said when they differ or when the owner already chose in the bar.
  const hints = hintedLifetime([...items.map((i) => i.row.ask), ...sets.flatMap((i) => selectionOf(i).picked.map((e) => ({ ...(e.times !== undefined ? { times: e.times } : {}), ...(e.for !== undefined ? { for: e.for } : {}) })))], initialChoice !== undefined);
  const [choice, setChoice] = useState<LifetimeChoice>(() => initialChoice ?? hints.choice ?? ({ kind: readOnlyDefaultKind([...items.map((i) => i.row), ...setRows.map((r) => (r.actor === undefined ? r : {}))]), customKind: 'duration', customText: '' }));

  // Only the machines that have something to sign get a policy: a set whose entries were all unticked adds none.
  const groups = groupSelection([...singleRows, ...setRows], sets.map((i) => ({ machine: i.set.machine, aliases: aliasesOfSelection(i.set, [], selectionOf(i).aliasPicks) })));
  const entriesOf = (contexts: ReadonlyMap<string, AllowContext>) => groups.map((g) => ({ context: contexts.get(g.machine.uuid) as AllowContext, entries: g.entries, addAliases: g.aliases }));
  // Every machine of the batch is read once, whatever is ticked now: ticking an entry of a set later needs the policy of its machine.
  const machines = [...new Map([...items.map((i) => i.machine), ...sets.map((i) => i.set.machine)].map((m) => [m.uuid, m])).values()];
  const machineNames = machines.map((m) => m.name).join(', ');
  const count = items.length + sets.length;
  const { phase, setPhase, mounted } = useBatchAllowPhase({ api, machines, groupCount: groups.length, entriesOf });

  // A refused row asked many times with a once/15 min lifetime: one line next to the picker (the options stay the owner's).
  const repeatedHint = repeatedAskHint(items.map((i) => i.row.countText), choice.kind);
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
  const onlySet = items.length === 0 && sets.length === 1 ? (sets[0] as AllowSetItem) : undefined;
  const title = onlySet !== undefined ? setAllowTitle({ picked: selectionOf(onlySet).picked.length, total: onlySet.set.entries.length, setName: onlySet.set.name, machines: machineNames }) : `Allow ${count} ${count === 1 ? 'request' : 'requests'} on ${machineNames}?`;

  if (phase.kind === 'loading') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" onConfirm={() => undefined} onCancel={onClose}>{/* MACH-255: the owner sees at once what the wait is (the PIN, then the policy of each machine is read), and can still cancel. */}<Spinner size="sm" label={`Reading the policy of ${machineNames}...`} /></ConfirmSignModal>;
  }
  if (phase.kind === 'info' || phase.kind === 'failed') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" error={phase.kind === 'failed' ? phase.message : null} errorNote={phase.kind === 'failed' ? (phase.auditNote ?? null) : null} notes={phase.kind === 'info' ? [phase.message] : []} onConfirm={() => undefined} onCancel={onClose} />;
  }

  const { contexts, hint } = phase;
  const confirm = (take: () => string | null, copyFor: ReadonlySet<string> = new Set()) => {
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
    setUnreadable(null);
    setPhase({ kind: 'signing', contexts, hint });
    submitBatchAllow({
      api,
      entries: entriesOf(contexts),
      flags: resolution.flags,
      passphrase,
      items,
      sets,
      picks: sets.map((i) => ({ item: i, picked: selectionOf(i).picked, toDecline: selectionOf(i).toDecline })),
      onSetsSigned: () => onSetsSigned?.(sets.filter((i) => selectionOf(i).picked.length > 0 || selectionOf(i).signedAliases.length > 0), items),
      mounted,
      onEvent,
      onDone,
      onSetsDone,
      onClose,
      copyFor,
      onRefused: (message, note, cause) => {
        setUnreadable(cause instanceof BatchReadUnavailableError ? cause : null);
        setError(message);
        setAuditNote(note);
        setPhase({ kind: 'ready', contexts, hint });
      },
    });
  };

  confirmRef.current = confirm;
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
      selectionOf(i).picked.flatMap((e) => {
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
      summary={groups.length === 1 ? grantSummary(machineNames, grantEntries((groups[0] as (typeof groups)[number]).rows.map((r) => ({ ...r, command: r.renewal?.entry ?? r.command })))) : `${count} selected ${count === 1 ? 'request' : 'requests'}, one lifetime for all.`}
      consequence={`Every trusted peer may then run ${exact ? (count === 1 ? 'exactly this command' : 'exactly these commands') : 'these commands and every variant of the generic ones'} on ${machineNames} ${untilPhrase(words)}.${setRows.some((r) => r.actor !== undefined) ? ' An entry for an actor is a message that the actor receives, not a command that is run.' : ''}`}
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
      onConfirm={(take) => confirm(take)}
      alternative={unreadable?.canSignOnCopy === true ? { label: `Sign on the last verified copy without reading ${unreadable.machines.map((m) => m.target.name).join(', ')}`, retryLabel: 'Read again and allow', onConfirm: (take) => confirm(take, new Set(unreadable.machines.map((m) => m.target.uuid))) } : undefined}
      onCancel={onClose}
    >
      {/* What is signed is read, not ticked, here: the ticks are those of the open row of each set. */}
      {sets.map((i) => (
        <Text key={i.set.id} size="sm" text={`Set "${i.set.name}" from ${i.set.peerText}: ${selectionOf(i).picked.length} of ${i.set.entries.length} entries ticked${selectionOf(i).signedAliases.length > 0 ? ` and ${selectionOf(i).signedAliases.length} ${selectionOf(i).signedAliases.length === 1 ? 'definition' : 'definitions'}` : ''}. The entries you did not tick are marked declined for the caller.`} />
      ))}
      {/* What is signed, entry by entry and machine by machine, before the lifetime and the passphrase. */}
      {groups.map((g) => (
        <GrantList key={g.machine.uuid} machine={g.machine.name} entries={grantEntries(g.rows.map((r) => ({ ...r, command: r.renewal?.entry ?? r.command })))} />
      ))}
      {hints.line !== undefined && <Text size="xs" tone="muted" data={{ testid: 'lifetime-hint' }} text={hints.line} />}
      <LifetimePicker choice={choice} onChange={setChoice} busy={busy} label="How long?" quiet />
      {repeatedHint !== undefined && <Text size="xs" tone="muted" text={repeatedHint} />}
    </ConfirmSignModal>
  );
}

