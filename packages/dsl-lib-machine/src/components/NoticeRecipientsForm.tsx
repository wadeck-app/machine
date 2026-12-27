import React from 'react';
import { ButtonAction, Checkbox, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AuditNote } from '../lib/adminFailure.js';
import { previewNoticeChange, type NoticeRecipientsContext } from '../lib/noticeRecipientsFlow.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { LabelledStack } from './forks/LabelledStack.js';

export interface NoticeRecipientsFormProps {
  context: NoticeRecipientsContext;
  selected: string[];
  /** The preview of the change for `selected` (the hook memoises it; absent: computed here). */
  preview: ReturnType<typeof previewNoticeChange> | undefined;
  /** The confirmation that signs is open. */
  confirming: boolean;
  busy: boolean;
  sending: boolean;
  error: string | null;
  auditNote: AuditNote | null;
  hint: string | null;
  onToggle: (uuid: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onConfirm: (take: () => string | null) => void;
  onCancelConfirm: () => void;
}

const names = (list: Array<{ name: string }>): string => list.map((m) => m.name).join(', ');

/** The machines as checkboxes, the one-line summary of what will change, and the confirmation that signs in the browser. */
export function NoticeRecipientsForm({ context: ctx, selected, preview, confirming, busy, sending, error, auditNote, hint, onToggle, onSave, onCancel, onConfirm, onCancelConfirm }: NoticeRecipientsFormProps) {
  const view = preview ?? previewNoticeChange(ctx, selected);
  const summary = view.problem !== undefined ? view.problem : !view.changed ? 'No change' : [view.added.length > 0 ? `Adds ${names(view.added)}.` : '', view.removed.length > 0 ? `Removes ${names(view.removed)}.` : ''].filter((s) => s !== '').join(' ');
  const empty = selected.length === 0;
  const atMax = selected.length >= ctx.max;
  // Why Save is off (also the hover of the disabled button): nothing changed, nobody ticked, or a selection the plan refuses.
  const reason = view.problem !== undefined ? view.problem : empty ? 'Tick at least one machine: with nobody, nobody would receive notices and no machine could deny a held request from another machine. The terminal command `machine admin notify-to` needs at least one machine too.' : !view.changed ? 'Nothing changed yet.' : undefined;

  return (
    <VerticalStack gap="gap-2" role="group" ariaLabel="Notice recipients" data-testid="notice-recipients">
      <Text text="Machines that receive the notices of held requests (and may deny them):" />
      <VerticalStack as="ul" gap="gap-1">
        {ctx.machines.map((m) => (
          <VerticalStack as="li" gap="gap-0" key={m.uuid}>
            <Checkbox label={m.uuid === ctx.adminMachine.uuid ? `${m.name} (this machine)` : m.name} checked={selected.includes(m.uuid)} disabled={atMax && !selected.includes(m.uuid)} onChange={() => onToggle(m.uuid)} />
          </VerticalStack>
        ))}
      </VerticalStack>
      {atMax && <Text size="sm" tone="muted" text={`At most ${ctx.max} recipients: untick one to choose another machine.`} />}
      <LabelledStack direction="block" live>
        <Text size="sm" tone={view.problem !== undefined ? 'default' : 'muted'} text={summary} />
      </LabelledStack>
      {/* The summary already says "No change" or the refused selection; only the empty list needs its own explanation. */}
      {empty && view.problem === undefined && <Text size="sm" tone="muted" text={reason ?? ''} />}
      <HorizontalStack align="items-center" gap="gap-2">
        <ButtonAction label="Save" variant="primary" size="xs" disabled={reason !== undefined} {...(reason === undefined ? {} : { disabledReason: reason })} onClick={onSave} />
        <ButtonAction label="Cancel" variant="neutral" size="xs" onClick={onCancel} />
      </HorizontalStack>
      {confirming && (
        <ConfirmSignModal
          title="Change who receives request notices?"
          details={[
            ...(view.added.length > 0 ? [{ label: 'Added', value: names(view.added) }] : []),
            ...(view.removed.length > 0 ? [{ label: 'Removed', value: names(view.removed) }] : []),
            { label: 'Recipients', value: names(ctx.machines.filter((m) => selected.includes(m.uuid))) },
          ]}
          warning="Information only: this decides who receives notices of held requests and who can deny them; it grants no right. Signed here, then sent to every trusted machine."
          confirmLabel="Sign and save"
          busy={busy}
          busyLabel={sending ? 'Sending the documents...' : 'Signing...'}
          error={error}
          errorNote={error === null ? null : auditNote}
          hint={hint}
          extensionSigning
          // Save was the decision; nothing more to choose here: the extension window opens by itself.
          autoStartExtension
          extensionIdentity={{ adminKeyId: ctx.adminKeyId, adminPublicKey: ctx.adminPublicKey }}
          onConfirm={onConfirm}
          onCancel={onCancelConfirm}
        />
      )}
    </VerticalStack>
  );
}
