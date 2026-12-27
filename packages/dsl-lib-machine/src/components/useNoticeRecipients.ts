import { useEffect, useMemo, useRef, useState } from 'react';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import { loadNoticeRecipientsContext, previewNoticeChange, signAndSetNoticeRecipients, type NoticeRecipientsContext, type NoticeRecipientsResult } from '../lib/noticeRecipientsFlow.js';
import { useAdminKey } from './useAdminKey.js';

export type NoticeRecipientsPhase =
  | { kind: 'rest' }
  | { kind: 'loading' }
  | { kind: 'refused'; message: string; auditNote?: AuditNote }
  | { kind: 'form'; context: NoticeRecipientsContext }
  | { kind: 'confirm'; context: NoticeRecipientsContext }
  | { kind: 'done'; result: NoticeRecipientsResult };

/** The state and the actions of the notice recipients panel: loading the signed list, the ticks, the signature in the browser and the retry of the delivery. */
export function useNoticeRecipients(client: AllowApi, onRefresh: ((source?: string) => Promise<void>) | undefined) {
  const [phase, setPhase] = useState<NoticeRecipientsPhase>({ kind: 'rest' });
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

  const confirming = phase.kind === 'confirm';
  // The hint of the key is stored in clear and shown above the passphrase field; a key the page holds needs no passphrase, so nothing is read then.
  useEffect(() => {
    if (!confirming || unlocked) {
      return;
    }
    readAdminKeyHint(client).then(
      (h) => {
        if (mounted.current) {
          setHint(h ?? null);
        }
      },
      (e: unknown) => {
        if (mounted.current) {
          setError((e as Error).message);
        }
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

  /** Back from the confirmation to the ticks of the same context. */
  const backToForm = (ctx: NoticeRecipientsContext): void => {
    setError(null);
    setAuditNote(null);
    setPhase({ kind: 'form', context: ctx });
  };

  const toggle = (uuid: string): void => {
    setError(null);
    setSelected((now) => (now.includes(uuid) ? now.filter((u) => u !== uuid) : [...now, uuid]));
  };

  const sign = (ctx: NoticeRecipientsContext, take: () => string | null): void => {
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    setError(null);
    setSending(false);
    setBusy(true);
    signAndSetNoticeRecipients(client, ctx, selected, passphrase, Math.floor(Date.now() / 1000), {
      onSigned: () => {
        if (mounted.current) {
          setSending(true);
        }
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

  /** Sends the documents again (no passphrase, nothing signed) and shows the new report in the same phase. */
  const retryOf = (result: NoticeRecipientsResult, retryDelivery: () => Promise<NoticeRecipientsResult['distribution']>) => async () => {
    const next = await retryDelivery();
    if (mounted.current) {
      setPhase({ kind: 'done', result: { ...result, distribution: next } });
    }
  };

  return { phase, selected, hint, error, auditNote, busy, sending, preview, open, close, backToForm, toggle, sign, setPhase, retryOf };
}
