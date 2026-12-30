import React, { useEffect, useRef, useState } from 'react';
import type { FieldSecretHandle } from '@wadeck-app/dsl-ui';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import type { ApprovalProgress } from '../lib/approvalTimeline.js';
import { checkApprovable, loadApproveContext, recordApprovalCode, signAndApprove, type Approvable, type ApproveContext, type ApproveResult, type ApproveRow } from '../lib/approveFlow.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { extensionUsableIn } from '../lib/signer/extensionReady.js';
import { useSignerRoute } from './useSignerRoute.js';

export type ApprovePhase =
  | { kind: 'loading' }
  | { kind: 'refused'; message: string; auditNote?: AuditNote }
  | { kind: 'ready'; context: ApproveContext; checked: Approvable; hint: string | undefined }
  | { kind: 'signing'; context: ApproveContext; checked: Approvable; hint: string | undefined }
  | { kind: 'done'; context: ApproveContext; result: ApproveResult; noCode: boolean };

export interface ApproveCandidacyOptions {
  row: ApproveRow;
  api: AllowApi;
  onProgress: (progress: ApprovalProgress | undefined) => void;
  onRunning: (running: boolean) => void;
}

/** The state and the actions of the inline approval of one candidacy: the checks before the form, the signature (the passphrase is taken once from the field), the distribution and its retry. */
export function useApproveCandidacy({ row, api, onProgress, onRunning }: ApproveCandidacyOptions) {
  const [phase, setPhase] = useState<ApprovePhase>({ kind: 'loading' });
  // `signOnlyWithExtension` ON: the passphrase is never typed in this page; the approval and the distribution are built inside the extension (E4), behind its window: no field, the state of the extension instead.
  const route = useSignerRoute();
  const viaExtension = route.enabled;
  const extensionReady = viaExtension && extensionUsableIn(route);
  useEffect(() => {
    if (viaExtension && route.detection === null && !route.checking) {
      void signerRoute.check();
    }
  }, [viaExtension, route.detection, route.checking]);
  const [error, setError] = useState<string | null>(null);
  // An empty field: said by the form itself, before anything is read or signed.
  const [localError, setLocalError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // The relay holds the approval: the documents are being delivered.
  const [delivering, setDelivering] = useState(false);
  // Why the security code could not be kept for later (it is still on screen).
  const [keepProblem, setKeepProblem] = useState<string | null>(null);
  const mounted = useRef(true);
  const progress = useRef<ApprovalProgress | undefined>(undefined);
  const passphrase = useRef<FieldSecretHandle>(null);
  const frame = useRef<HTMLElement>(null);

  const report = (next: ApprovalProgress | undefined) => {
    progress.current = next;
    onProgress(next);
  };

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadApproveContext(api, row);
        const checked = await checkApprovable(row, context);
        // The hint of the key is stored in clear: read it now, so it is on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'ready', context, checked, hint });
        }
      } catch (e) {
        // Refused before any signature (the machine, the context, the key file): ONE audit line (decision 125), and the panel says so.
        const note = await reportAdminFailure(api, { action: 'approve', target: { ...(row.uuid !== undefined ? { uuid: row.uuid } : {}), name: row.name } }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'refused', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [api, row]);

  const shown = localError ?? error;
  // The passphrase is asked here: the focus goes to the field when the form is usable (the person pressed Approve in a row, maybe far above) and again after an error.
  useEffect(() => {
    if (phase.kind === 'ready' && !viaExtension) {
      passphrase.current?.focus();
    }
  }, [phase.kind, shown, viaExtension]);

  // The form leaves the page when the result (or a refusal) replaces it: the focus goes to the region itself (its name is read, Enter presses nothing), never to the page body.
  useEffect(() => {
    if (phase.kind === 'done' || phase.kind === 'refused') {
      frame.current?.focus();
    }
  }, [phase.kind]);

  const confirm = (take: () => string | null) => {
    if (phase.kind !== 'ready') {
      return;
    }
    const { context, checked, hint } = phase;
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let secret = take();
    setError(null);
    setKeepProblem(null);
    setDelivering(false);
    setPhase({ kind: 'signing', context, checked, hint });
    onRunning(true);
    const candidate = { name: row.name, uuid: row.uuid as string };
    report({ candidate, signed: true, approved: false, selfApproval: checked.selfApproval, noCode: checked.noCode });
    signAndApprove(api, context, row, secret, Math.floor(Date.now() / 1000), {
      // The signature is made and the key is locked: what follows is the backend, the relay and the daemon.
      onSigned: () => {
        if (mounted.current) {
          setDelivering(true);
        }
      },
      onApproved: (code) => {
        report({ candidate, signed: true, approved: true, selfApproval: checked.selfApproval, noCode: checked.noCode });
        // The relay purges the random of an approved candidacy: the code cannot be recomputed later, so it is kept now (a public reminder). A failure is said, not hidden.
        if (checked.noCode) {
          return;
        }
        recordApprovalCode(api, candidate, code).catch((e: unknown) => {
          if (mounted.current) {
            setKeepProblem((e as Error).message);
          }
        });
      },
    }).then(
      (result) => {
        secret = '';
        report({ candidate, signed: true, approved: true, selfApproval: checked.selfApproval, noCode: checked.noCode, delivery: result.distribution.status, waiting: result.distribution.waiting });
        onRunning(false);
        if (mounted.current) {
          setPhase({ kind: 'done', context, result, noCode: checked.noCode });
        }
      },
      (e: unknown) => {
        secret = '';
        // Nothing was approved (the error says whether the backend or the signature stopped it): the timeline goes back to what the module computed, unless the relay holds the approval.
        if (progress.current?.approved !== true) {
          report(undefined);
        }
        onRunning(false);
        if (mounted.current) {
          setError((e as Error).message);
          setAuditNote(auditNoteOf(e) ?? null);
          setDelivering(false);
          setPhase({ kind: 'ready', context, checked, hint });
        }
      },
    );
  };

  // The person already pressed Approve on the row: with a usable extension its window opens by itself. Once per opening: a failure or a cancel never restarts it (the button does).
  const autoStarted = useRef(false);
  useEffect(() => {
    if (extensionReady && phase.kind === 'ready' && !autoStarted.current) {
      autoStarted.current = true;
      confirm(() => null);
    }
  });

  // Called by FormScope, which has already prevented the native submit.
  const submit = () => {
    if (viaExtension) {
      // No passphrase on this page: the extension asks for it in its own window, after showing what is approved.
      if (extensionReady && phase.kind === 'ready') {
        setLocalError(null);
        confirm(() => null);
      }
      return;
    }
    const field = passphrase.current;
    if (phase.kind !== 'ready' || field === null) {
      return;
    }
    if (field.read() === '') {
      setLocalError('Enter the admin passphrase to sign. Nothing was signed.');
      return;
    }
    setLocalError(null);
    confirm(() => {
      const value = field.read();
      field.clear();
      return value;
    });
  };

  /** Sends the documents again (no passphrase, nothing signed): the panel shows the new report and the timeline follows it. */
  const retryOf = (done: Extract<ApprovePhase, { kind: 'done' }>, retryDelivery: NonNullable<ApproveResult['retryDelivery']>) => async () => {
    onRunning(true);
    try {
      const next = await retryDelivery();
      if (progress.current !== undefined) {
        report({ ...progress.current, delivery: next.status, waiting: next.waiting });
      }
      if (mounted.current) {
        setPhase({ ...done, result: { ...done.result, distribution: next } });
      }
    } finally {
      onRunning(false);
    }
  };

  return { phase, shown, localError, auditNote, delivering, keepProblem, viaExtension, extensionReady, passphrase, frame, submit, retryOf };
}
