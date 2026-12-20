import React from 'react';
import { ButtonAction, Card, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowApi } from '../lib/allowFlow.js';
import { reduceProgress } from '../lib/allowProgress.js';
import { resolveSet, type AllowSet } from '../lib/allowSetFlow.js';
import { AllowSetAnswer } from './AllowSetAnswer.js';
import { AllowSetEntries } from './AllowSetEntries.js';
import { AllowSetHeader } from './AllowSetHeader.js';
import { AllowSetProgress } from './AllowSetProgress.js';
import { AllowSetReady } from './AllowSetReady.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { DenyForm } from './DenyForm.js';
import { useAllowSetCard } from './useAllowSetCard.js';

// The card of ONE set of commands that a caller asked for in one request (allow-set-request.md, slice 3). The owner reads every entry exactly as it would be signed, ticks the ones it
// accepts, chooses the lifetime, and ONE Allow signs ONE policy for the ticked entries in this page (the same unlock as every Allow: the admin key held in the page, or the
// passphrase). A set grants nothing until that policy is signed (hard rule 4). Deny refuses the whole set: no signature, no passphrase, only the PIN. Every text of the set (name,
// entries, reasons) is the caller's: it is shown as text nodes only.

export interface AllowSetCardProps {
  set: AllowSet;
  /** `self`, or the uuid of the machine that holds the set (what the resolve names). */
  machineRef: string;
  /** Whether Allow is offered for the machine that holds the set (the admin machine, policy mode admin). */
  canAllow: boolean;
  /** Why Allow is not offered and what to run instead; shown when `canAllow` is false. */
  allowNote?: string;
  /** Epoch milliseconds at which `secondsLeft` was read: the countdown runs from it. */
  fetchedAtMs: number;
  saferMode?: boolean;
  /** `card` (default): the card of the list of sets. `panel`: the inside of a row of the unified table (the row already says the name, who asked whom and the time left): no frame, no header. */
  variant?: 'card' | 'panel';
  api: AllowApi;
  /** The card has something to keep on screen (a progress): the list keeps it even when its set left the list of the page. */
  onActive: (set: AllowSet | null) => void;
  /** The card is done and was dismissed, or the set was denied: the list hides it. `line` is the one sentence of a Deny. */
  onAnswered: (id: string, line?: string) => void;
}

export function AllowSetCard({ set, machineRef, canAllow, allowNote, fetchedAtMs, saferMode = false, variant = 'card', api, onActive, onAnswered }: AllowSetCardProps) {
  const flow = useAllowSetCard({ set, machineRef, saferMode, api, onActive });
  const { phase, setPhase, picked, toDecline, setRecord } = flow;
  const left = Math.max(0, set.secondsLeft - Math.floor((flow.now - fetchedAtMs) / 1000));

  // After the signature the card is the progress of this set (the same card as a held request).
  if (flow.record !== null) {
    return (
      <AllowSetProgress
        set={set}
        pickedCount={picked.length}
        aliasCount={flow.signedAliases.length}
        record={flow.record}
        now={flow.now}
        api={api}
        outcomeResult={flow.outcomeResult}
        mark={flow.marker.mark}
        marking={flow.marker.marking}
        onMarkAgain={() => void flow.marker.markAgain()}
        onDelivered={() => setRecord((r) => (r === null ? r : reduceProgress(r, { type: 'redelivered' }, Date.now())))}
        onRetry={() => {
          // Back to the entries (the ticks are kept): the policy was not installed.
          setRecord(null);
          setPhase({ kind: 'idle' });
          onActive(null);
        }}
        onDismiss={() => {
          onActive(null);
          onAnswered(set.id);
        }}
      />
    );
  }

  const other = machineRef === 'self' ? undefined : set.machine.name;
  const nextCommand = `machine admin allow-set ${set.machine.name} ${set.id.slice(0, 8)} --entries ${set.entries.filter((e) => e.selected).map((e) => e.index).join(',') || '<numbers>'}`;
  const panel = variant === 'panel';
  const idle = () => setPhase({ kind: 'idle' });
  const body = (
    <VerticalStack gap="gap-1.5">
      {/* The panel of a row of the table has no header: the digest and the facts of the set are in the open row above it. */}
      {!panel && <AllowSetHeader set={set} other={other} left={left} />}
      {!panel && <Text size="xs" tone="muted" text={`${set.entries.length} ${set.entries.length === 1 ? 'command' : 'commands'} asked for in one request${set.why !== undefined ? `; reason given: ${set.why}` : ''}. Nothing is allowed until you sign: the ticked entries are signed in one policy.`} />}
      {set.statusNote !== undefined && <Notice variant="warning" label={set.statusNote} />}
      {/* What is not ticked is said ONCE, above Allow (AllowSetAnswer); why an entry needs a look is the tooltip of its badge. `set.lookNote` is no longer shown. */}
      <AllowSetEntries entries={set.entries} ticked={flow.ticked} aliases={set.proposedAliases ?? []} aliasTicks={flow.aliasSel} canAllow={canAllow && left > 0} frozen={flow.frozen} onToggle={flow.tick} onToggleAlias={flow.tickAlias} />
      {!canAllow && (
        <VerticalStack gap="gap-1">
          {allowNote !== undefined && allowNote !== '' && <Notice variant="default" label={allowNote} />}
          <Text mono size="xs" wrap="anywhere" text={nextCommand} />
        </VerticalStack>
      )}
      {left > 0 && phase.kind !== 'denying' && phase.kind !== 'ready' && phase.kind !== 'signing' && (
        <AllowSetAnswer
          setName={set.name}
          canAllow={canAllow}
          pickedCount={picked.length}
          aliasCount={flow.signedAliases.length}
          toDecline={toDecline}
          confirming={phase.kind === 'confirm'}
          frozen={flow.frozen}
          mode={flow.mode}
          onMode={flow.setMode}
          choice={flow.choice}
          onChoice={flow.setChoice}
          flags={flow.flags}
          problem={flow.problem}
          onAllow={flow.go}
          onCancelConfirm={idle}
          onDeny={() => setPhase({ kind: 'denying' })}
        />
      )}
      {left <= 0 && <Notice variant="default" label="This set expired on the machine that holds it: nothing was granted. The caller sends its manifest again if it still needs it." />}
      {phase.kind === 'loading' && <Notice variant="default" label="Checking the current policy..." />}
      {phase.kind === 'signing' && <Notice variant="default" label="Signing..." />}
      {phase.kind === 'failed' && (
        <VerticalStack gap="gap-1">
          <HorizontalStack wrap gap="gap-2" align="items-center">
            <Notice variant="danger" label={phase.message} />
            <ButtonAction label="Close" variant="secondary" size="sm" onClick={idle} />
          </HorizontalStack>
          <AuditNoteLine note={phase.auditNote} />
        </VerticalStack>
      )}
      {phase.kind === 'ready' && (
        <AllowSetReady
          setName={set.name}
          pickedCount={picked.length}
          declinedCount={toDecline.length}
          context={phase.context}
          prepared={phase.prepared}
          hint={phase.hint}
          lifetimeSentence={flow.lifetimeSentence(phase.prepared)}
          busy={flow.busy}
          error={flow.error}
          errorNote={flow.errorNote}
          onCancel={idle}
          onSubmit={(take) => flow.sign(phase.context, phase.prepared, take)}
        />
      )}
      {phase.kind === 'denying' && (
        <DenyForm
          id={set.id}
          api={api}
          who={`the caller of "${set.name}"`}
          send={(reason) => resolveSet(api, { id: set.id, machineRef, deny: true, ...(reason !== undefined ? { reason } : {}) }, { pinAsked: true })}
          onCancel={idle}
          onDenied={(reason) => onAnswered(set.id, `Denied the set "${set.name}"${other !== undefined ? ` on ${other}` : ''}: nothing was allowed. The caller reads it denied: ${reason ?? 'denied by the owner, no reason given'}`)}
        />
      )}
    </VerticalStack>
  );
  return (
    <VerticalStack as="li" gap="gap-0" ariaLabel={`Set of commands ${set.name}`} data-testid="set-card">
      {panel ? body : <Card padding="sm">{body}</Card>}
    </VerticalStack>
  );
}
