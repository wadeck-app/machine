import React, { useMemo, useState } from 'react';
import { auditNoteOf, type AuditNote } from '../lib/adminFailure.js';
import { allowRenewalOf, renewalSummary, signAndSubmitAllow, type AllowApi, type AllowResult } from '../lib/allowFlow.js';
import type { ProgressEvent } from '../lib/allowProgress.js';
import { allowDetailNotes } from '../lib/allowDetailNotes.js';
import { consequenceText, renewalConsequenceText, untilPhrase } from '../lib/allowDialogText.js';
import { choiceFromAsk } from '../lib/callerAsk.js';
import { choiceFromLimits, lifetimeInput, lifetimeWords, type LifetimeChoice, type LifetimeKind } from '../lib/lifetimeChoice.js';
import { HorizontalStack, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { PatternText } from './PatternText.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { LifetimePicker } from './LifetimePicker.js';
import type { PendingRequestRow } from './AllowRequestsTable.js';
import { CallerAskNote } from './CallerAskNote.js';
import { GenericScope } from './GenericScope.js';
import { StdinBadge } from './StdinBadge.js';
import { entryTextOf, genericOf, type AllowScope } from '../lib/genericAllow.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { CommandBox } from './forks/CommandBox.js';
import { useAllowPhase } from './useAllowPhase.js';

export { untilPhrase };

/** What the dialog tells the owner of the progress (decision 86): `start` when the passphrase is taken, then the events of the signature and of the answer, `failed` when it did not go through. */
export type AllowDialogEvent = ProgressEvent | { type: 'start' };

export interface AllowDialogProps {
  row: PendingRequestRow;
  machine: { uuid: string; name: string };
  api: AllowApi;
  /** The lifetime preselected: `once` for a request a caller is waiting for (it runs once, then is refused again), `permanent` for the list of refused commands. Default permanent. */
  defaultLifetime?: Extract<LifetimeKind, 'once' | 'permanent'>;
  /** What a read-only request with a generic form starts from: its template (default) or the exact command. A request without a generic form is always exact. */
  initialScope?: AllowScope;
  onClose: () => void;
  /**
   * Called when the command is already allowed (nothing to sign): the owner drops what is obsolete (the request notice of the row, or a refresh of the list).
   * It rejects when it cannot; the dialog then says so. Absent: the dialog only says the list catches up at its next refresh.
   */
  onAlreadyAllowed?: () => Promise<void>;
  /** `entry`: the text that was signed (the command asked, or its generic template). */
  onDone: (result: AllowResult, entry: string) => void;
  /**
   * The owner shows the progress on its own card (decision 86). When given, this dialog is only the CONFIRMATION: it closes itself (`onClose`) as soon as
   * the signing is submitted, and a failure of the signature or of the post is reported with the event `failed` (the card shows it and offers Allow
   * again). Absent (the table of refused commands): the dialog stays open and busy until the result, and shows a failure itself.
   */
  onEvent?: (event: AllowDialogEvent) => void;
  /** The folder of the unpacked signer extension, for the install steps shown when signing needs it and the browser does not report it (NOT BUILT on the backend: absent says where to find it). */
  extensionFolder?: string;
}


/** Longer than this, the title carries a cut copy and the whole command is shown once in a bounded block. */
const TITLE_COMMAND_MAX = 40;

/** The confirmation of ONE row: loads the context (after the PIN), shows the exact change and its lifetime, asks the passphrase, signs in the page and posts. */
export function AllowDialog({ row: asked, machine, api, defaultLifetime = 'permanent', initialScope = 'generic', onClose, onAlreadyAllowed, onDone, onEvent, extensionFolder }: AllowDialogProps) {
  // A read-only request with a generic form is allowed as that template unless the owner picks the exact command (user rule 2026-12-05): `row` is the row as it is signed.
  const [scope, setScope] = useState<AllowScope>(initialScope);
  const row = useMemo(() => ({ ...asked, command: entryTextOf(asked, scope) }), [asked, scope]);
  const generic = scope === 'generic' && genericOf(asked) !== undefined;
  const renewal = allowRenewalOf(row);
  const { phase, setPhase, mounted } = useAllowPhase({ api, machine, row, generic, renewal, onAlreadyAllowed });
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // A renewal starts from the limits the entry had (the owner can change them before signing); any other request from the default of its list.
  // What the CALLER asked for wins as the starting point (the owner edits it before signing); it is never applied by itself.
  const [choice, setChoice] = useState<LifetimeChoice>((row.ask !== undefined ? choiceFromAsk(row.ask) : undefined) ?? (row.renewal !== undefined ? choiceFromLimits({ ...(row.renewal.maxCalls !== undefined ? { maxCalls: row.renewal.maxCalls } : {}), ...(row.renewal.expiresAt !== undefined ? { expiresAt: row.renewal.expiresAt } : {}) }) : { kind: defaultLifetime, customKind: 'duration', customText: '' }));

  const resolution = useMemo(() => lifetimeInput(choice), [choice]);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const words = resolution.ok ? lifetimeWords(resolution.limits(nowSeconds), nowSeconds) : null;

  const confirm = (take: () => string | null) => {
    if (phase.kind !== 'ready') {
      return;
    }
    const { context, prepared, hint } = phase;
    // An invalid lifetime stops here, before the passphrase is taken: the field keeps what was typed and nothing is signed.
    if (!resolution.ok) {
      setError(resolution.message);
      return;
    }
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    setError(null);
    setPhase({ kind: 'signing', context, prepared, hint });
    onEvent?.({ type: 'start' });
    // The passphrase is taken: with an owner that shows the progress on its card, this confirmation has done its job and goes away.
    if (onEvent !== undefined) {
      onClose();
    }
    signAndSubmitAllow(api, context, { shell: row.shell, command: row.command, ...(generic ? { typed: true } : {}), lifetime: resolution.flags, ...(renewal !== undefined ? { renewal } : {}), ...(row.inputDecl !== undefined ? { input: row.inputDecl } : {}) }, passphrase, Math.floor(Date.now() / 1000), () => onEvent?.({ type: 'signed' })).then(
      result => {
        passphrase = '';
        // The owner learns the result even when the dialog was closed meanwhile: the progress goes on in its card.
        onEvent?.({ type: 'result', result });
        onDone(result, row.command);
      },
      (e: unknown) => {
        passphrase = '';
        const message = (e as Error).message;
        if (onEvent !== undefined) {
          // The dialog is gone: the card shows the failure (and Allow again), with whether it was recorded in the audit log.
          const auditNote = auditNoteOf(e);
          onEvent({ type: 'failed', message, ...(auditNote !== undefined ? { auditNote } : {}) });
          return;
        }
        if (!mounted.current) {
          return;
        }
        setError(message);
        setAuditNote(auditNoteOf(e) ?? null);
        setPhase({ kind: 'ready', context, prepared, hint });
      },
    );
  };

  if (phase.kind === 'loading') {
    return <ConfirmSignModal title={`Allow on ${machine.name}`} details={[]} warning="" needsPassphrase={false} confirmLabel="" onConfirm={() => undefined} onCancel={onClose} notes={['Checking the current policy...']} />;
  }
  if (phase.kind === 'info' || phase.kind === 'failed') {
    return <ConfirmSignModal title={`Allow on ${machine.name}`} details={[]} warning="" needsPassphrase={false} confirmLabel="" error={phase.kind === 'failed' ? phase.message : null} errorNote={phase.kind === 'failed' ? (phase.auditNote ?? null) : null} notes={phase.kind === 'info' ? [phase.message] : []} onConfirm={() => undefined} onCancel={onClose} />;
  }
  const { prepared, context, hint } = phase;
  // What a renewal replaces and with which limits: both are said before the passphrase (the old ones are those of the policy this page verified, else those the daemon reported).
  const before = prepared.renewed[0]?.before.limits ?? (row.renewal === undefined ? undefined : { ...(row.renewal.maxCalls !== undefined ? { maxCalls: row.renewal.maxCalls } : {}), ...(row.renewal.expiresAt !== undefined ? { expiresAt: row.renewal.expiresAt } : {}) });
  const renewalLine = renewal !== undefined && resolution.ok ? renewalSummary(renewal.entry, before, resolution.limits(nowSeconds), nowSeconds) : undefined;
  // Everything that is not the question of the dialog: ONE folded Details (decision 124).
  const notes = allowDetailNotes({ machineName: machine.name, shell: row.shell, inputDecl: row.inputDecl, renewalLine, prepared, context, choice });
  const oneLine = row.command.replace(/\s+/g, ' ').trim();
  const cut = oneLine.length > TITLE_COMMAND_MAX || row.command.includes('\n');
  const shown = cut ? `${oneLine.slice(0, TITLE_COMMAND_MAX)}...` : oneLine;
  const sentenceWords = words ?? 'for the lifetime you enter';
  return (
    <ConfirmSignModal
      title={`Allow ${shown} on ${machine.name}?`}
      titleContent={
        <HorizontalStack as="span" align="items-baseline" gap="gap-1.5" itemSizes={[undefined, 'shrink', undefined]}>
          <Text tone="inherit" text="Allow" />
          <Tooltip content={row.command} maxWidth="md" describe={false} shrinkable capped>
            <TextRun wrap="truncate">
              <PatternText text={shown} />
            </TextRun>
          </Tooltip>
          <Text tone="inherit" wrap="never" text={`on ${machine.name}?`} />
        </HorizontalStack>
      }
      summary={`Asked by ${row.peerText} (${row.countText}), shell ${row.shell}.`}
      consequence={renewal !== undefined ? renewalConsequenceText(machine.name, renewal.entry, sentenceWords) : consequenceText(machine.name, sentenceWords, generic)}
      folded={
        <VerticalStack gap="gap-1">
          {notes.map((n, i) => (
            <LabelledStack as="p" direction="block" key={i}>
              <Text tone="muted" size="sm" text={n} />
            </LabelledStack>
          ))}
        </VerticalStack>
      }
      details={[]}
      warning=""
      confirmLabel="Sign and allow"
      busy={phase.kind === 'signing'}
      error={error}
      errorNote={error === null ? null : auditNote}
      hint={hint ?? null}
      onConfirm={confirm}
      onCancel={onClose}
      extensionSigning
      extensionFolder={extensionFolder}
      extensionIdentity={{ adminKeyId: context.adminKeyId, adminPublicKey: context.adminPublicKey }}
    >
      {cut && (
        <CommandBox testId="allow-command">
          <PatternText text={row.command} />
        </CommandBox>
      )}
      {/* Visible, not folded: the payload on stdin is part of what this signature allows (user feedback 2026-12-06). */}
      {row.inputDecl !== undefined && <StdinBadge decl={row.inputDecl} />}
      <GenericScope row={asked} scope={scope} onChange={setScope} disabled={phase.kind === 'signing'} />
      {row.ask !== undefined && <CallerAskNote ask={row.ask} where="dialog" />}
      <LifetimePicker choice={choice} onChange={setChoice} busy={phase.kind === 'signing'} label="How long?" quiet />
    </ConfirmSignModal>
  );
}
