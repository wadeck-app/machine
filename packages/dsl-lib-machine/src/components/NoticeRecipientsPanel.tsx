import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ButtonAction, Checkbox, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { readAdminKeyHint, shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import { loadNoticeRecipientsContext, previewNoticeChange, signAndSetNoticeRecipients, type NoticeRecipientsContext, type NoticeRecipientsResult } from '../lib/noticeRecipientsFlow.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { LabelledStack } from './forks/LabelledStack.js';
import type { MachineTableRow } from './MachinesTable.js';
import { OutcomeDialog } from './OutcomeDialog.js';
import { useAdminKey } from './useAdminKey.js';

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
  const client = api.current;
  type Phase =
    | { kind: 'rest' }
    | { kind: 'loading' }
    | { kind: 'refused'; message: string; auditNote?: AuditNote }
    | { kind: 'form'; context: NoticeRecipientsContext }
    | { kind: 'confirm'; context: NoticeRecipientsContext }
    | { kind: 'done'; result: NoticeRecipientsResult };
  const [phase, setPhase] = useState<Phase>({ kind: 'rest' });
  const [selected, setSelected] = useState<string[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const { unlocked } = useAdminKey();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const receivers = rows.filter((r) => r.receivesNotices === 'yes').map((r) => r.name);
  const line = text !== '' ? text : receivers.length > 0 ? `Request notices go to ${receivers.join(', ')}.` : 'Nobody receives request notices, or the list is not known on this machine yet.';

  const confirming = phase.kind === 'confirm';
  // The hint of the key is stored in clear and shown above the passphrase field; a key the page holds needs no passphrase, so nothing is read then.
  useEffect(() => {
    if (!confirming || unlocked) {
      return;
    }
    readAdminKeyHint(client).then(
      (h) => {
        if (mounted.current) setHint(h ?? null);
      },
      (e: unknown) => {
        if (mounted.current) setError((e as Error).message);
      },
    );
  }, [confirming, unlocked, client]);

  const context = phase.kind === 'form' || phase.kind === 'confirm' ? phase.context : undefined;
  const preview = useMemo(() => (context === undefined ? undefined : previewNoticeChange(context, selected)), [context, selected]);

  const open = (): void => {
    setError(null);
    setAuditNote(null);
    setPhase({ kind: 'loading' });
    loadNoticeRecipientsContext(client).then(
      (ctx) => {
        if (mounted.current) {
          setSelected(ctx.current?.body.recipients.filter((u) => ctx.machines.some((m) => m.uuid === u)) ?? []);
          setPhase({ kind: 'form', context: ctx });
        }
      },
      async (e: unknown) => {
        // Refused before any signature (no admin key here, the module, the daemon): ONE audit line (decision 125), and the panel says so.
        const note = await reportAdminFailure(client, { action: 'notice-recipients' }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'refused', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      },
    );
  };

  const close = (): void => {
    setError(null);
    setAuditNote(null);
    setPhase({ kind: 'rest' });
  };

  const sign = (ctx: NoticeRecipientsContext, take: () => string | null): void => {
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    setError(null);
    setSending(false);
    setBusy(true);
    signAndSetNoticeRecipients(client, ctx, selected, passphrase, Math.floor(Date.now() / 1000), {
      onSigned: () => {
        if (mounted.current) setSending(true);
      },
    }).then(
      (result) => {
        passphrase = '';
        // The daemon kept the list: the page list catches up now, behind the result.
        void onRefresh?.('machines');
        if (mounted.current) {
          setBusy(false);
          setPhase({ kind: 'done', result });
        }
      },
      (e: unknown) => {
        passphrase = '';
        if (mounted.current) {
          setError((e as Error).message);
          setAuditNote(auditNoteOf(e) ?? null);
          setBusy(false);
        }
      },
    );
  };

  if (phase.kind === 'done') {
    const { result } = phase;
    const { distribution, retryDelivery } = result;
    const onRetry =
      retryDelivery === undefined || !canRetryFromPage(distribution)
        ? undefined
        : async () => {
            const next = await retryDelivery();
            if (mounted.current) setPhase({ kind: 'done', result: { ...result, distribution: next } });
          };
    return (
      <LabelledStack direction="block" testId="notice-recipients">
        <Text text={line} />
        <OutcomeDialog
          title="Request notice recipients saved"
          outcome={outcomeOf(distribution, onRetry !== undefined)}
          text={distribution.text}
          retryCommand={distribution.retryCommand}
          {...(onRetry === undefined ? {} : { onRetry })}
          onClose={close}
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
          <ButtonAction label="Change recipients" variant="neutral" size="xs" disabled={phase.kind === 'loading'} onClick={open} />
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
          <ButtonAction label="Close" variant="neutral" size="xs" onClick={close} />
        </LabelledStack>
      </VerticalStack>
    );
  }

  const ctx = phase.context;
  const view = preview ?? previewNoticeChange(ctx, selected);
  const names = (list: Array<{ name: string }>): string => list.map((m) => m.name).join(', ');
  const summary = view.problem !== undefined ? view.problem : !view.changed ? 'No change' : [view.added.length > 0 ? `Adds ${names(view.added)}.` : '', view.removed.length > 0 ? `Removes ${names(view.removed)}.` : ''].filter((s) => s !== '').join(' ');
  const empty = selected.length === 0;
  const atMax = selected.length >= ctx.max;
  // Why Save is off (also the hover of the disabled button): nothing changed, nobody ticked, or a selection the plan refuses.
  const reason = view.problem !== undefined ? view.problem : empty ? 'Tick at least one machine: with nobody, nobody would receive notices and no machine could deny a held request from another machine. The terminal command `machine admin notify-to` needs at least one machine too.' : !view.changed ? 'Nothing changed yet.' : undefined;

  const toggle = (uuid: string): void => {
    setError(null);
    setSelected((now) => (now.includes(uuid) ? now.filter((u) => u !== uuid) : [...now, uuid]));
  };

  return (
    <VerticalStack gap="gap-2" role="group" ariaLabel="Notice recipients" data-testid="notice-recipients">
      <Text text="Machines that receive the notices of held requests (and may deny them):" />
      <LabelledStack as="ul" gap="1" textSm>
        {ctx.machines.map((m) => (
          <LabelledStack as="li" direction="block" key={m.uuid}>
            <Checkbox label={m.uuid === ctx.adminMachine.uuid ? `${m.name} (this machine)` : m.name} checked={selected.includes(m.uuid)} disabled={atMax && !selected.includes(m.uuid)} onChange={() => toggle(m.uuid)} />
          </LabelledStack>
        ))}
      </LabelledStack>
      {atMax && <Text size="sm" tone="muted" text={`At most ${ctx.max} recipients: untick one to choose another machine.`} />}
      <LabelledStack direction="block" live>
        <Text size="sm" tone={view.problem !== undefined ? 'default' : 'muted'} text={summary} />
      </LabelledStack>
      {/* The summary already says "No change" or the refused selection; only the empty list needs its own explanation. */}
      {empty && view.problem === undefined && <Text size="sm" tone="muted" text={reason ?? ''} />}
      <HorizontalStack align="items-center" gap="gap-2">
        <ButtonAction label="Save" variant="primary" size="xs" disabled={reason !== undefined} {...(reason === undefined ? {} : { disabledReason: reason })} onClick={() => setPhase({ kind: 'confirm', context: ctx })} />
        <ButtonAction label="Cancel" variant="neutral" size="xs" onClick={close} />
      </HorizontalStack>
      {phase.kind === 'confirm' && (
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
          extensionIdentity={{ adminKeyId: ctx.adminKeyId, adminPublicKey: ctx.adminPublicKey }}
          onConfirm={(take) => sign(ctx, take)}
          onCancel={() => {
            setError(null);
            setAuditNote(null);
            setPhase({ kind: 'form', context: ctx });
          }}
        />
      )}
    </VerticalStack>
  );
}
