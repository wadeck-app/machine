import React, { useState } from 'react';
import { ButtonAction, ButtonSubmit, FieldText, Form, FormMessages, type FormMessage } from '@wadeck-app/dsl-ui';
import type { AllowApi } from '../lib/allowFlow.js';

/** The limits of machine-core's checkDenyReason: the agent reads the reason and the audit log keeps it. */
export const REASON_MAX = 200;

/** What the caller is told when no reason is given (machine-core NO_DENY_REASON_MESSAGE; denyReasonParity.test.ts keeps both equal). */
export const NO_REASON_TEXT = 'denied by the owner, no reason given';

/** Why a reason cannot be sent (the same words as the daemon), undefined when it can. A browser copy of machine-core checkDenyReason: denyReasonParity.test.ts keeps them one rule. */
export function reasonProblem(text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed.length > REASON_MAX) {
    return `the reason has ${trimmed.length} characters: at most ${REASON_MAX} (the agent reads it); shorten it`;
  }
  if (!/^[\x20-\x7e]*$/.test(trimmed)) {
    return 'the reason must be printable ASCII (no accent, no line break): the agent reads it and the audit log keeps it; rewrite it';
  }
  return undefined;
}

/**
 * The sentence shown when a Deny fails for the PIN: the PIN dialog was cancelled, or the sensitive route answered 401 elevation-required / 403 pin-not-set
 * (the shell normally handles both, so this is the fallback). The original text stays; the fix is added. Other errors are returned unchanged.
 */
export function denyFailureMessage(err: unknown): string {
  // violations-suppress: ts/no-err-message-direct getErrorMessage is not exported by the entry of dsl-renderer or dsl-ui: the fetcher rejects with an Error that carries the daemon's sentence
  const text = err instanceof Error ? err.message : String(err);
  if (/pin-not-set|pin not set/i.test(text)) {
    return `${text}. Deny needs the app-core PIN and none is chosen yet: run "app-core-cli pin set" (or choose one in the dashboard), then press Confirm deny again`;
  }
  if (/PIN not entered|elevation-required|\b401\b/i.test(text)) {
    return `${text}. Deny needs the app-core PIN (it answers a waiting caller): enter the app-core PIN, then press Confirm deny again`;
  }
  return text;
}

export interface DenyFormProps {
  /** The id of the held request. */
  id: string;
  /** The machine that holds it when it is not this one (uuid): the daemon of this machine tells it over the authenticated channel (decision 85). */
  machine?: string;
  api: AllowApi;
  /** What a Deny sends, for a surface that is not a held request (the Deny of a set of commands): the PIN is asked first, then this runs with the trimmed reason. Default: POST /deny. */
  send?: (reason: string | undefined) => Promise<unknown>;
  /** The label of the field when it is not a held request's caller (default: the caller). */
  who?: string;
  onCancel: () => void;
  /** The reason the caller was given (trimmed), undefined when none was typed. */
  onDenied: (reason: string | undefined) => void;
}


/**
 * The inline Deny form of a held request: an optional reason for the caller. A restricting action: no signature and no passphrase, but the route is sensitive, so the app-core PIN is asked first (as for Allow).
 * A failure (refused reason, refused PIN, answer of the daemon) is a message of the form that does NOT block (`blocks: false`): it reports the last attempt, so Confirm deny can be pressed again.
 */
export function DenyForm({ id, machine, api, send, who = 'the caller', onCancel, onDenied }: DenyFormProps) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    const problem = reasonProblem(reason);
    if (problem !== undefined) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    const trimmed = reason.trim();
    try {
      // The PIN first, like the Allow dialog (loadContext): a cancelled dialog stops here and nothing is posted.
      await api.elevate();
      await (send !== undefined ? send(trimmed === '' ? undefined : trimmed) : api.post('/deny', { id, ...(machine !== undefined ? { machine } : {}), ...(trimmed === '' ? {} : { reason: trimmed }) }));
    } catch (err: unknown) {
      setBusy(false);
      setError(denyFailureMessage(err));
      return;
    }
    onDenied(trimmed === '' ? undefined : trimmed);
  };

  const messages: FormMessage[] = error === null ? [] : [{ severity: 'error', text: error, blocks: false }];
  return (
    <Form
      onSubmit={submit}
      messages={messages}
      fields={
        <>
          <FieldText label={`Reason for ${who} (optional)`} description={`Shown to the agent and kept in the audit log: printable ASCII, at most ${REASON_MAX} characters, nothing secret.`} name="machine-deny-reason" autoComplete="off" maxLength={REASON_MAX} value={reason} disabled={busy} onChange={setReason} />
          <FormMessages />
        </>
      }
      actions={
        <>
          <ButtonSubmit label="Confirm deny" variant="danger" size="sm" />
          <ButtonAction label="Cancel" variant="secondary" size="sm" onClick={onCancel} disabled={busy} />
        </>
      }
    />
  );
}
