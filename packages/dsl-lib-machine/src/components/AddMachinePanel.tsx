import React, { useRef, useState } from 'react';
import { ButtonAction, Card, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import type { ApproveRow } from '../lib/approveFlow.js';
import { minutesLeft, rejectIntroductionCandidate, readIntroduction } from '../lib/introductionFlow.js';
import { ClosedState, NoPinState, PinState } from './AddMachineStates.js';
import { ApproveCandidacyPanel } from './ApproveCandidacyPanel.js';
import { CommandNotice } from './CommandNotice.js';
import { JoinedMachine } from './JoinedMachine.js';
import { RejectCandidacyConfirm } from './RejectCandidacyConfirm.js';
import { useIntroductionWindow } from './useIntroductionWindow.js';
import { useJoinedMachineRow } from './useJoinedMachineRow.js';

// "Add a machine" on the Candidacies page (decision 179, relay-free.md 3.5, app-module-parity P2.10). The person opens an acceptance window on THIS machine, reads the 4-digit PIN
// (shown once), types it on the new machine (`machine join --via <address>`), sees the machine that joined, approves or rejects it, and closes the window.
// The window grants no right and asks no passphrase: the admin signature comes afterwards, on the machine that joined, with the SAME approval as a relay candidacy (ApproveCandidacyPanel:
// the passphrase is asked at every approval and used in this page only). The approval is handed to the window of the daemon, which forwards it to the waiting machine and closes at
// this first decision, so what the person sees after it comes from this component's own state, never from the status alone. The PIN lives in the state of this component only: never
// in a storage, a URL, a source or a later status answer; it is dropped on close, on expiry, when the daemon says the window is closed, and a reload shows no PIN.

export interface AddMachinePanelProps {
  /** The module backend and the app-core PIN (tests give a fake; the page uses the shell's). */
  api?: AllowApi;
  /** How often the window is read while it is open (tests shorten it). */
  pollMs?: number;
}

const DEFAULT_POLL_MS = 3000;

// No props: the interface exists so that the registry generator does not take the component for a container of children.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface AddMachineProps {}

/**
 * "Add a machine" of the Candidacies page: opens the acceptance window of this machine, shows its 4-digit PIN once with the command to type on the new machine, follows the
 * machine that joins and closes the window. The window grants no right and asks no passphrase; the admin signature comes after, on the machine that joined. Put it once on the
 * Candidacies page, above the table of candidacies.
 *
 * @registryCategory composite
 * @registryTags add machine introduction pin acceptance window enroll candidacies
 */
export function AddMachine(_props: AddMachineProps) {
  return <AddMachinePanel />;
}

/** The panel: one state of the window at a time, each with its next step. */
export function AddMachinePanel({ api, pollMs = DEFAULT_POLL_MS }: AddMachinePanelProps) {
  const shell = useRef<AllowApi | null>(null);
  shell.current ??= api ?? shellAllowApi();
  const backend = api ?? shell.current;
  const win = useIntroductionWindow(backend, pollMs);
  const { status, open, opened, expiresAt, now, busy, problem, readProblem, take, run } = win;
  // The approval panel is open for this row; the confirmation of a rejection is open; the approval (signature, decision, documents) is running.
  const [review, setReview] = useState<ApproveRow | undefined>(undefined);
  const [rejecting, setRejecting] = useState(false);
  const [running, setRunning] = useState(false);
  // What the person decided: it outlives the window (which closes at the first decision).
  const [decision, setDecision] = useState<{ kind: 'approved' | 'rejected'; text: string } | undefined>(undefined);
  const dropDecision = (): void => setDecision(undefined);

  const candidate = open ? status?.candidate : undefined;
  // The machine waiting for a decision: its row is read once (the key and random are public values it sent), never at every poll of the window.
  const waiting = open && candidate?.status === 'pending' && candidate.connected ? candidate : undefined;
  const { row, rowProblem } = useJoinedMachineRow(backend, waiting?.id, waiting?.name);

  const reject = (target: { id: string; name: string }): Promise<void> =>
    run(`reject ${target.name}`, async () => {
      const message = await rejectIntroductionCandidate(backend, target);
      setRejecting(false);
      setDecision({ kind: 'rejected', text: message });
      // The window closed with the decision: read it now instead of waiting for the next poll.
      take(await readIntroduction(backend));
    });

  return (
    <Card padding="md" header={<Text weight="semibold" text="Add a machine" />}>
      <VerticalStack gap="gap-3">
        {status === undefined && readProblem === undefined && <Text tone="muted" size="sm" text="Reading the state of the acceptance window..." />}
        {status !== undefined && !open && <ClosedState why={win.closedWhy} busy={busy} running={running} onOpen={() => void win.openWindow(dropDecision)} />}
        {open && opened !== undefined && <PinState opened={opened} minutes={minutesLeft(opened.expiresAt, now)} />}
        {open && opened === undefined && expiresAt !== undefined && <NoPinState minutes={minutesLeft(expiresAt, now)} />}
        {open && candidate !== undefined && (
          <JoinedMachine
            candidate={candidate}
            address={opened?.addresses[0]}
            row={row}
            rowProblem={rowProblem}
            deciding={review !== undefined || rejecting}
            busy={busy}
            onApprove={() => row !== undefined && setReview(row)}
            onReject={() => setRejecting(true)}
          />
        )}
        {rejecting && waiting !== undefined && <RejectCandidacyConfirm name={waiting.name} onConfirm={() => void reject(waiting)} onCancel={() => setRejecting(false)} />}
        {/* The approval stays mounted after the window closed (it closes at the first decision): its result is what the person reads. */}
        {review !== undefined && (
          <ApproveCandidacyPanel
            key={review.id}
            row={review}
            api={backend}
            onClose={() => setReview(undefined)}
            onProgress={(progress) => {
              if (progress?.approved === true) {
                setDecision({ kind: 'approved', text: `${review.name} was approved. It finishes on the new machine once its security code is confirmed there.` });
              }
            }}
            onRunning={setRunning}
          />
        )}
        {review === undefined && decision !== undefined && <CommandNotice variant={decision.kind === 'approved' ? 'success' : 'info'} label={decision.text} />}
        {open && (
          <HorizontalStack gap="gap-2" align="items-center" wrap>
            {opened === undefined && <ButtonAction label="Open a new window" variant="secondary" size="sm" loading={busy} disabled={running} onClick={() => void win.reopenWindow(dropDecision)} />}
            <ButtonAction label="Close window" variant="secondary" size="sm" disabled={busy || running} onClick={() => void win.closeWindow()} />
          </HorizontalStack>
        )}
        {problem !== undefined && <CommandNotice variant="danger" label={problem} />}
        {readProblem !== undefined && <CommandNotice variant="warning" label={readProblem} />}
      </VerticalStack>
    </Card>
  );
}
