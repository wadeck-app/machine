import React, { useEffect, useRef, useState } from 'react';
import { ButtonAction, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { failedBatch, loadContexts, prepareBatch, readAdminKeyHint, signAndSubmitBatch, type AllowApi, type AllowContext, type AllowResult } from '../lib/allowFlow.js';
import { groupSelection, inputGroups, selectionSummary } from '../lib/batchAllow.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { StickyBar } from './forks/StickyBar.js';
import { TextRun } from './forks/TextRun.js';
import { StdinBadge } from './StdinBadge.js';
import { readOnlyDefaultKind } from '../lib/quickAllow.js';
import { untilPhrase, type AllowDialogEvent } from './AllowDialog.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { InlineAllowForm } from './InlineAllowForm.js';

/** One selected request, with the machine it is signed for and how the progress hook names that machine. */
export interface BatchItem<R> {
  row: R & { id: string; shell: string; command: string; peer?: string; renewal?: WaitingRenewal; inputDecl?: InputDeclaration };
  machine: { uuid: string; name: string };
  /** `self` for this machine, else the uuid: what the hold polling asks the daemon about. */
  machineRef: string;
}

export interface BatchAllowBarProps<R> {
  items: Array<BatchItem<R>>;
  /** The entry text each request is signed as (its generic template, or its command). Absent: the command of the request. */
  entryOf?: (row: BatchItem<R>['row']) => string;
  api: AllowApi;
  /** The progress of ONE request, as for a single Allow. */
  onEvent: (item: BatchItem<R>, event: AllowDialogEvent) => void;
  /** A request whose policy was delivered (its machine answered). */
  onDone: (item: BatchItem<R>, result: AllowResult) => void;
  /** The selection is no longer needed: cleared, or signed (the progress lives on the cards). */
  onClear: () => void;
}

type Phase =
  | { kind: 'collapsed' }
  | { kind: 'loading' }
  | { kind: 'ready'; contexts: AllowContext[]; hint: string | undefined }
  | { kind: 'info'; message: string }
  | { kind: 'failed'; message: string; auditNote?: AuditNote };

/**
 * The sticky bar of the held list, for the selected requests: ONE lifetime, ONE passphrase, ONE unlock of the admin key, one policy per machine (every
 * selected command of a machine in the same version). Opening it asks the PIN once and reads the policy of each machine, so a command the policy cannot
 * hold is refused HERE, before the passphrase is asked. A failure before the signature stays in the form with its cause (the selection is kept); after
 * it, each request's card shows its own machine's outcome, so one machine failing never hides another's progress.
 *
 * The parent keys this component by the selection: another selection starts again from the closed bar.
 */
/** The bar sticks to the bottom of the list while the requests above it are read. */

export function BatchAllowBar<R>({ items, entryOf, api, onEvent, onDone, onClear }: BatchAllowBarProps<R>) {
  const [phase, setPhase] = useState<Phase>({ kind: 'collapsed' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const groups = groupSelection(items.map((i) => ({ id: i.row.id, machine: i.machine, shell: i.row.shell, command: entryOf?.(i.row) ?? i.row.command, ...(entryOf !== undefined && entryOf(i.row) !== i.row.command ? { typed: true } : {}), ...(i.row.inputDecl !== undefined ? { input: i.row.inputDecl } : {}), ...(i.row.renewal !== undefined ? { renewal: { entry: i.row.renewal.entry, typed: i.row.renewal.typed, own: i.row.renewal.own, ...(i.row.renewal.own && i.row.peer !== undefined ? { peer: i.row.peer } : {}) } } : {}) })));
  const stdinGroups = inputGroups(groups.flatMap((g) => g.rows));
  const entriesOf = (contexts: AllowContext[]) => groups.map((g, i) => ({ context: contexts[i] as AllowContext, entries: g.entries }));

  const open = async () => {
    setPhase({ kind: 'loading' });
    let contexts: AllowContext[] | undefined;
    try {
      contexts = await loadContexts(api, groups.map((g) => g.machine.uuid));
      // Everything the policies can refuse is refused now, before the passphrase: nothing is signed for any machine when one refuses.
      const prepared = await prepareBatch(entriesOf(contexts), {}, Math.floor(Date.now() / 1000));
      if (!mounted.current) {
        return;
      }
      if (prepared.every((p) => !p.changed)) {
        setPhase({ kind: 'info', message: `The selected commands are already allowed on ${prepared.map((p) => `"${p.machine.name}"`).join(', ')}: nothing to sign.` });
        return;
      }
      // The hint is stored in clear: on screen before the passphrase is typed (a damaged key file stops here, with its fix).
      const hint = await readAdminKeyHint(api);
      if (mounted.current) {
        setPhase({ kind: 'ready', contexts, hint });
      }
    } catch (e) {
      // A command the policy cannot hold, a base the pinned key did not sign: refused here, before any daemon route. ONE audit line (decision 125), and the bar says so.
      // Before the contexts are read the machines are known from the selection only.
      const what = contexts !== undefined ? failedBatch(entriesOf(contexts)) : { action: 'allow' as const };
      const note = await reportAdminFailure(api, what, e, 'derive');
      if (mounted.current) {
        setPhase({ kind: 'failed', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
      }
    }
  };

  const itemsOf = (uuid: string) => items.filter((i) => i.machine.uuid === uuid);

  return (
    <StickyBar label="Allow selected requests">
      {/* One badge per distinct declaration: the stdin the signature accepts is said before the click and before the passphrase (user feedback 2026-12-06). */}
      {stdinGroups.length > 0 && (phase.kind === 'collapsed' || phase.kind === 'ready') && (
        <VerticalStack gap="gap-1">
          {stdinGroups.map((g) => (
            <LabelledStack key={JSON.stringify(g.input)} direction="row" wrap align="center" gap="1.5" testId="stdin-group">
              <StdinBadge decl={g.input} />
              <Text size="xs" tone="muted" text={`${g.count} ${g.count === 1 ? 'request' : 'requests'}`} />
            </LabelledStack>
          ))}
        </VerticalStack>
      )}
      {phase.kind === 'collapsed' && (
        <HorizontalStack wrap align="items-center" justify="justify-between" gap="gap-2">
          <ButtonAction label={selectionSummary(groups)} variant="primary" onClick={() => void open()} />
          <ButtonAction label="Clear" variant="secondary" onClick={onClear} />
        </HorizontalStack>
      )}
      {phase.kind === 'loading' && <Notice variant="default" label="Checking the current policies..." />}
      {(phase.kind === 'info' || phase.kind === 'failed') && (
        <VerticalStack gap="gap-1">
          <HorizontalStack wrap align="items-center" justify="justify-between" gap="gap-2">
            <Notice variant={phase.kind === 'failed' ? 'danger' : 'default'} label={phase.message} />
            <ButtonAction label="Close" variant="secondary" size="sm" onClick={() => setPhase({ kind: 'collapsed' })} />
          </HorizontalStack>
          {phase.kind === 'failed' && <AuditNoteLine note={phase.auditNote} />}
        </VerticalStack>
      )}
      {phase.kind === 'ready' && (
        <>
          <TextRun block size="sm" weight="semibold" text={selectionSummary(groups, true)} />
          <InlineAllowForm
            label={selectionSummary(groups)}
            hint={phase.hint}
            defaultKind={readOnlyDefaultKind(items.map((i) => i.row))}
            busy={busy}
            error={error}
            errorNote={error === null ? null : auditNote}
            cancelLabel="Cancel"
            extensionIdentity={{ adminKeyId: (phase.contexts.values().next().value as AllowContext).adminKeyId, adminPublicKey: (phase.contexts.values().next().value as AllowContext).adminPublicKey }}
            consequence={(words) => `Every trusted peer may then run ${items.some((i) => (entryOf?.(i.row) ?? i.row.command) !== i.row.command) ? 'these commands and every variant of the generic ones' : items.length === 1 ? 'exactly this command' : 'exactly these commands'} on ${groups.map((g) => g.machine.name).join(', ')} ${untilPhrase(words)}.`}
            onCancel={() => setPhase({ kind: 'collapsed' })}
            onSubmit={(lifetime, take) => {
              // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
              let passphrase = take();
              setError(null);
              setBusy(true);
              const contexts = phase.contexts;
              let signed = false;
              signAndSubmitBatch(api, entriesOf(contexts), lifetime.flags, passphrase, Math.floor(Date.now() / 1000), () => {
                signed = true;
                // Every policy is signed and the key locked: each card starts its own progress, and the bar and the selection go.
                for (const item of items) {
                  onEvent(item, { type: 'start' });
                  onEvent(item, { type: 'signed' });
                }
                onClear();
              }).then(
                (outcomes) => {
                  passphrase = '';
                  for (const outcome of outcomes) {
                    for (const item of itemsOf(outcome.machine.uuid)) {
                      // The requests of a machine share its outcome (one policy, one delivery); one whose entry was already allowed was not signed: it says so.
                      if (outcome.status === 'posted') {
                        onEvent(item, { type: 'result', result: outcome.result });
                        onDone(item, outcome.result);
                      } else {
                        onEvent(item, { type: 'failed', message: outcome.message, ...(outcome.status === 'failed' && outcome.auditNote !== undefined ? { auditNote: outcome.auditNote } : {}) });
                      }
                    }
                  }
                },
                (e: unknown) => {
                  passphrase = '';
                  const message = (e as Error).message;
                  if (signed) {
                    // Cannot happen after the signature (every post is caught per machine); never silent if it does.
                    const auditNote = auditNoteOf(e);
                    for (const item of items) {
                      onEvent(item, { type: 'failed', message, ...(auditNote !== undefined ? { auditNote } : {}) });
                    }
                    return;
                  }
                  if (mounted.current) {
                    setError(message);
                    setAuditNote(auditNoteOf(e) ?? null);
                    setBusy(false);
                  }
                },
              );
            }}
          />
        </>
      )}
    </StickyBar>
  );
}
