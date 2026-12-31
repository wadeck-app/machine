import React from 'react';
import { Collapsible, FieldReadOnly, FormScope, Notice, Spinner, Text, VerticalStack, type FieldSecretHandle } from '@wadeck-app/dsl-ui';
import { PassphraseRow } from './PassphraseRow.js';
import { KeepUnlockedSelect } from './KeepUnlockedSelect.js';
import { UnlockedKeyBar } from './UnlockedKeyBar.js';
import { ExtensionWaitHint } from './ExtensionWaitHint.js';
import { ExtensionSignRow } from './ExtensionSignRow.js';
import { ErrorNotice } from './ErrorNotice.js';
import { useWakingText } from './useWakingText.js';
import type { IdentitySource } from './ExtensionPairPanel.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The body of the signing dialog (ConfirmSignModal): what is about to happen, then the form that signs (passphrase, extension row or unlocked bar) and the alert of the last failure.

/** What the core says when the key cannot be unlocked (machine-webcrypto adminKey.ts): the same message for a wrong passphrase and a damaged file. */
const WRONG_PASSPHRASE = /wrong passphrase or damaged key file/;

/** The message the dialog shows: a wrong passphrase says what to do first (nothing was signed, retype), the message of the core follows as the detail. */
function shownMessage(message: string): string {
  return WRONG_PASSPHRASE.test(message) ? `Nothing was signed. Retype the passphrase. Detail: ${message}` : message;
}

// The form the footer submit button belongs to (HTML `form` attribute): one signing dialog is open at a time.
export const FORM_ID = 'confirm-sign-form';


export interface ConfirmSignBodyProps {
  busy: boolean;
  busyLabel: string;
  /** The extension route is on (setting ON): no passphrase field, no page-held key. */
  viaSetting: boolean;
  viaExtension: boolean;
  extensionSigning: boolean;
  extensionFolder: string | undefined;
  extensionIdentity: IdentitySource | undefined;
  needsPassphrase: boolean;
  /** The extension is installed but not paired with this page: said above the passphrase field. */
  unpaired: boolean;
  askEveryTime: boolean;
  /** The admin key is held unlocked in this page and the caller accepts it: no passphrase field. */
  unlocked: boolean;
  compact: boolean;
  summary: string | undefined;
  consequence: string | undefined;
  folded: React.ReactNode;
  details: Array<{ label: string; value: string }>;
  notes: string[];
  warning: string;
  children: React.ReactNode;
  hint: string | null;
  passphrase: React.Ref<FieldSecretHandle>;
  /** The error to show (local or of the flow) and the audit note that belongs to it (null for a local one). */
  shown: string | null;
  note: React.ReactNode;
  /** The ref that measures the body, and the height to hold while busy (0: none). */
  attachBody: (el: HTMLElement | null) => void;
  minHeightPx: number;
  onSubmit: () => void;
}

export function ConfirmSignBody(p: ConfirmSignBodyProps) {
  const { busy, viaSetting, viaExtension, needsPassphrase, askEveryTime, unlocked, compact, shown } = p;
  const waking = useWakingText();
  return (
    <LabelledStack ref={p.attachBody} direction="block" testId="sign-body" {...(busy && p.minHeightPx > 0 ? { minHeightPx: p.minHeightPx } : {})}>
    <VerticalStack gap="gap-3">
      {/* While busy the form is replaced by ONE status line. The fields stay MOUNTED (plain `hidden`, not unmounted): the caller took the passphrase already, and the focus effect of useSignSubmit refocuses the field after an error. */}
      {busy && (
        <LabelledStack direction="block" testId="busy-line">
          <Spinner size="sm" label={waking ?? (viaExtension ? 'Waiting for the extension window...' : p.busyLabel)} />
        </LabelledStack>
      )}
      {busy && viaExtension && <ExtensionWaitHint />}
      <LabelledStack direction="block" hidden={busy}>
        <VerticalStack gap="gap-3">
          {compact ? (
            <>
              {p.summary !== undefined && (
                <LabelledStack as="p" direction="block">
                  <Text tone="muted" size="sm" text={p.summary} />
                </LabelledStack>
              )}
              {p.children}
              {p.consequence !== undefined && p.consequence !== '' && (
                <LabelledStack as="p" direction="block" testId="consequence">
                  <Text size="sm" text={p.consequence} />
                </LabelledStack>
              )}
              {(p.folded !== undefined || (needsPassphrase && !unlocked && !askEveryTime && !viaSetting)) && (
                <Collapsible title="Details">
                  <VerticalStack gap="gap-3">
                    {p.folded}
                    {/* The unlock time is a setting, not a question: it sits in Details (its default, 5 min, is the one of the page chip). */}
                    {needsPassphrase && !unlocked && !askEveryTime && !viaSetting && <KeepUnlockedSelect busy={busy} />}
                  </VerticalStack>
                </Collapsible>
              )}
            </>
          ) : (
            <>
              {p.details.map(d => (
                <FieldReadOnly key={d.label} label={d.label} value={d.value} mono />
              ))}
              {p.notes.map((n, i) => (
                <Notice key={i} variant="default" label={n} />
              ))}
              {p.children}
              {needsPassphrase && p.warning !== '' && <Notice variant="warning" label={p.warning} />}
            </>
          )}
        </VerticalStack>
      </LabelledStack>
      <FormScope id={FORM_ID} onSubmit={p.onSubmit}>
        <VerticalStack gap="gap-3">
          <LabelledStack direction="block" hidden={busy}>
            <VerticalStack gap="gap-3">
              {needsPassphrase && unlocked && !compact && !viaSetting && <UnlockedKeyBar />}
              {viaSetting && <ExtensionSignRow supported={p.extensionSigning} extensionFolder={p.extensionFolder} identity={p.extensionIdentity} />}
              {needsPassphrase && !unlocked && !viaSetting && (
                <>
                  {p.unpaired && <Notice variant="default" label="The signer extension is installed but not paired with this page, so the passphrase is asked here. Pair it from the Machine signer card to sign with the extension." />}
                  <PassphraseRow passphrase={p.passphrase} hint={p.hint} busy={busy} showKeep={!askEveryTime && !compact} />
                </>
              )}
              {/* The alert about the passphrase has its place reserved (two lines): when it appears the buttons below do not jump, which would move them under the pointer. */}
              {needsPassphrase && !compact ? (
                <LabelledStack direction="block" reserve testId="alert-slot">
                  {shown !== null && <ErrorNotice message={shownMessage(shown)} />}
                  {shown !== null && p.note}
                </LabelledStack>
              ) : (
                shown !== null && (
                  <>
                    <ErrorNotice message={shownMessage(shown)} />
                    {p.note}
                  </>
                )
              )}
            </VerticalStack>
          </LabelledStack>
        </VerticalStack>
      </FormScope>
    </VerticalStack>
    </LabelledStack>
  );
}
