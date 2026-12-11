import React, { useRef } from 'react';
import { ButtonAction, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { LabelledStack } from './forks/LabelledStack.js';
import type { MachineTableRow } from './MachinesTable.js';
import { NoticeRecipientsForm } from './NoticeRecipientsForm.js';
import { OutcomeDialog } from './OutcomeDialog.js';
import { useNoticeRecipients } from './useNoticeRecipients.js';

// Who receives request notices (request-notices.md, decisions 83 and 84; admin-ui.md), on the Machines page. ONE list for the whole network, signed by the admin key and held
// by every machine: the machines that are told when a request is held or refused somewhere, and that may deny a held request. The panel is one line at rest. Change opens the
// machines as checkboxes (PIN first), says in one line what will change, and Save opens the usual confirmation that signs IN THE BROWSER (the passphrase, or the key this page
// holds). The list is information only: it grants no right.

export interface NoticeRecipientsPanelProps {
  /** The machines of the page (`$sources.machines.machines`): this machine and the peers it trusts. */
  rows?: MachineTableRow[];
  /** The sentence of the daemon (`$sources.machines.noticesText`, with the list serial). Absent: built from the rows. */
  text?: string;
  /**
   * Re-runs the page's sources, so the Machines list shows who receives notices after a change. Defaults to the page's `$refresh`.
   * @ctxDefault $refresh
   */
  onRefresh?: (source?: string) => Promise<void>;
}

/**
 * The panel of the Machines page that says who receives request notices and lets the admin change it (signs in the browser with the admin passphrase or the held key).
 *
 * @registryCategory composite
 * @registryTags machines notices recipients admin
 */
export function NoticeRecipientsPanel({ rows = [], text = '', onRefresh }: NoticeRecipientsPanelProps) {
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();
  const flow = useNoticeRecipients(api.current, onRefresh);
  const { phase } = flow;

  const receivers = rows.filter((r) => r.receivesNotices === 'yes').map((r) => r.name);
  const line = text !== '' ? text : receivers.length > 0 ? `Request notices go to ${receivers.join(', ')}.` : 'Nobody receives request notices, or the list is not known on this machine yet.';

  if (phase.kind === 'done') {
    const { result } = phase;
    const { distribution, retryDelivery } = result;
    const onRetry = retryDelivery === undefined || !canRetryFromPage(distribution) ? undefined : flow.retryOf(result, retryDelivery);
    return (
      <LabelledStack direction="block" testId="notice-recipients">
        <Text text={line} />
        <OutcomeDialog
          title="Request notice recipients saved"
          outcome={outcomeOf(distribution, onRetry !== undefined)}
          text={distribution.text}
          retryCommand={distribution.retryCommand}
          {...(onRetry === undefined ? {} : { onRetry })}
          onClose={flow.close}
        />
      </LabelledStack>
    );
  }

  if (phase.kind === 'rest' || phase.kind === 'loading') {
    return (
      <HorizontalStack align="items-center" justify="justify-between" gap="gap-3" data-testid="notice-recipients">
        <LabelledStack direction="block" grow>
          <Text text={phase.kind === 'loading' ? 'Reading the list of notice recipients...' : line} {...(phase.kind === 'loading' ? { tone: 'muted' as const } : {})} />
        </LabelledStack>
        <LabelledStack direction="block" noShrink>
          <ButtonAction label="Change recipients" variant="neutral" size="xs" disabled={phase.kind === 'loading'} onClick={flow.open} />
        </LabelledStack>
      </HorizontalStack>
    );
  }

  if (phase.kind === 'refused') {
    return (
      <VerticalStack gap="gap-2" data-testid="notice-recipients">
        <Notice variant="danger" label={phase.message} />
        <AuditNoteLine note={phase.auditNote ?? null} />
        <LabelledStack direction="block">
          <ButtonAction label="Close" variant="neutral" size="xs" onClick={flow.close} />
        </LabelledStack>
      </VerticalStack>
    );
  }

  const ctx = phase.context;
  return (
    <NoticeRecipientsForm
      context={ctx}
      selected={flow.selected}
      preview={flow.preview}
      confirming={phase.kind === 'confirm'}
      busy={flow.busy}
      sending={flow.sending}
      error={flow.error}
      auditNote={flow.auditNote}
      hint={flow.hint}
      onToggle={flow.toggle}
      onSave={() => flow.setPhase({ kind: 'confirm', context: ctx })}
      onCancel={flow.close}
      onConfirm={(take) => flow.sign(ctx, take)}
      onCancelConfirm={() => flow.backToForm(ctx)}
    />
  );
}
