import React, { useState } from 'react';
import { ButtonAction, Collapsible, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowApi } from '../lib/allowFlow.js';
import { loadFailureView, SOURCE_SUBJECTS, type FailureView, type SourceError } from '../lib/loadFailure.js';
import { AdminLoginPanel } from './AdminLoginPanel.js';
import { CommandNotice } from './CommandNotice.js';
import { LabelledStack } from './forks/LabelledStack.js';

// A failed source of a page, told by what it is (lib/loadFailure.ts, admin-ui.md "A failed source: three cases"): an internal error says so and copies its details; a
// missing admin relay token is a state to configure, with a button that logs in from the page; the relay that does not answer is the cause and Retry. A command is never
// the headline: it is folded in "Details" and copyable.

export interface SourceFailureNoticeProps {
  /** The key of the failed source (`candidacies`): names the route in "Copy details" and the thing that could not be loaded. */
  source?: string;
  /** What could not be loaded, as the object of "Could not load ..." ("the candidacies"). Default: the subject of the source. */
  subject?: string;
  error: SourceError;
  /** Loads the sources of the page again (`$refresh`). Without it there is no Retry: the sentence says to reload the page. */
  onRefresh?: () => Promise<void> | void;
  /** The module backend and the PIN (tests give a fake; the page uses the shell's). */
  api?: AllowApi;
  /** How often the login started from the page is read while it waits (tests shorten it). */
  pollMs?: number;
}

const DEFAULT_POLL_MS = 3000;
const NOTICE_VARIANT = { info: 'info', warning: 'warning', danger: 'danger' } as const;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const clock = (d: Date): string => d.toTimeString().slice(0, 8);

/** The failed source as ONE state: the sentence, the actions that fit its case, the whole message folded. */
export function SourceFailureNotice({ source, subject, error, onRefresh, api, pollMs = DEFAULT_POLL_MS }: SourceFailureNoticeProps) {
  const what = subject ?? (source === undefined ? 'the data' : (SOURCE_SUBJECTS[source] ?? `the data of "${source}"`));
  const view = loadFailureView(what, error, source);
  const [retrying, setRetrying] = useState(false);
  const [checked, setChecked] = useState<string | undefined>(undefined);
  const [retryProblem, setRetryProblem] = useState<string | undefined>(undefined);
  const [copyNote, setCopyNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  // While the login waits for the relay console, Cancel is the only action: a Retry next to it would reload sources that cannot load until the wait ends (UX review 6, 7).
  const [loginWaits, setLoginWaits] = useState(false);

  const copy = async (text: string, done: string): Promise<void> => {
    try {
      if (navigator.clipboard === undefined) throw new Error('this browser gives the page no clipboard');
      await navigator.clipboard.writeText(text);
      setCopyNote({ ok: true, text: done });
    } catch (e) {
      setCopyNote({ ok: false, text: `Could not copy (${errorText(e)}): open Details and select the text.` });
    }
  };

  const retry = async (): Promise<void> => {
    if (onRefresh === undefined) return;
    setRetrying(true);
    setRetryProblem(undefined);
    try {
      await onRefresh();
      setChecked(clock(new Date()));
    } catch (e) {
      setRetryProblem(`Could not retry: ${errorText(e)}`);
    } finally {
      setRetrying(false);
    }
  };

  const isError = view.kind === 'internal' || view.kind === 'unexpected';
  // The command is the main action where the page cannot act itself; for the login case the button is, and the command stays in Details.
  const commandOutside = view.command !== undefined && !view.canLogin;

  return (
    <VerticalStack gap="gap-2">
      <CommandNotice variant={NOTICE_VARIANT[view.tone]} label={view.headline} />
      {view.canLogin && <AdminLoginPanel what={what} onRefresh={onRefresh} api={api} pollMs={pollMs} onWaiting={setLoginWaits} />}
      <HorizontalStack gap="gap-2" align="items-center" wrap>
        {onRefresh !== undefined && !loginWaits && <ButtonAction label="Retry" variant="secondary" size="xs" loading={retrying} onClick={() => void retry()} />}
        {isError && <ButtonAction label="Copy details" variant="neutral" size="xs" onClick={() => void copy(view.copyText, 'Details copied.')} />}
        {commandOutside && <ButtonAction label="Copy command" variant="neutral" size="xs" onClick={() => void copy(view.command as string, 'Command copied.')} />}
      </HorizontalStack>
      {onRefresh === undefined && <Text tone="muted" size="sm" text="Reload the page to try again." />}
      {checked !== undefined && !retrying && <Text tone="muted" size="sm" text={`Checked again at ${checked}, still failing.`} />}
      {retryProblem !== undefined && <Notice variant="danger" label={retryProblem} />}
      {copyNote !== undefined && <Text tone={copyNote.ok ? 'success' : 'danger'} size="sm" text={copyNote.text} />}
      <Details view={view} onCopyCommand={view.canLogin && view.command !== undefined ? () => void copy(view.command as string, 'Command copied.') : undefined} />
    </VerticalStack>
  );
}

function Details({ view, onCopyCommand }: { view: FailureView; onCopyCommand: (() => void) | undefined }) {
  return (
    <Collapsible title="Details">
      <VerticalStack gap="gap-2">
        {view.command !== undefined && (
          <LabelledStack direction="block" breakWords="all">
            <Text mono size="xs" text={view.command} />
          </LabelledStack>
        )}
        {onCopyCommand !== undefined && <ButtonAction label="Copy command" variant="neutral" size="xs" onClick={onCopyCommand} />}
        <LabelledStack direction="block" breakWords="words">
          <Text mono size="xs" text={view.details} />
        </LabelledStack>
      </VerticalStack>
    </Collapsible>
  );
}
