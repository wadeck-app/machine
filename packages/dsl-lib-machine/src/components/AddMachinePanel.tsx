import React, { useEffect, useRef, useState } from 'react';
import { ButtonAction, Card, CodeBlock, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import {
  closeIntroduction,
  closedSentence,
  joinCommand,
  minutesLeft,
  openIntroduction,
  readIntroduction,
  type IntroductionCandidate,
  type IntroductionCloseReason,
  type IntroductionOpened,
  type IntroductionStatus,
} from '../lib/introductionFlow.js';
import { CommandNotice } from './CommandNotice.js';

// "Add a machine" on the Candidacies page (decision 179, relay-free.md 3.5, app-module-parity P2.10). The person opens an acceptance window on THIS machine, reads the 4-digit PIN
// (shown once), types it on the new machine (`machine join --via <address>`), sees the machine that joined with the way to compare its security code, and closes the window.
// The window grants no right and asks no passphrase: the admin signature comes afterwards, on the machine that joined. The PIN lives in the state of this component only: never
// in a storage, a URL, a source or a later status answer; it is dropped on close, on expiry, when the daemon says the window is closed, and a reload shows no PIN.

export interface AddMachinePanelProps {
  /** The module backend and the app-core PIN (tests give a fake; the page uses the shell's). */
  api?: AllowApi;
  /** How often the window is read while it is open (tests shorten it). */
  pollMs?: number;
}

const DEFAULT_POLL_MS = 3000;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

interface View {
  status: IntroductionStatus | undefined;
  /** What the opening answered, while this page holds it (the only place of the PIN). */
  opened: IntroductionOpened | undefined;
  /** Why the window closed, as this page saw it (a status of the daemon, or the expiry time reached). */
  closedBecause: IntroductionCloseReason | undefined;
}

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
  const [view, setView] = useState<View>({ status: undefined, opened: undefined, closedBecause: undefined });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [readProblem, setReadProblem] = useState<string | undefined>(undefined);
  const [now, setNow] = useState(nowSeconds);

  const status = view.status;
  const open = status?.open === true;
  // The expiry time of the window, from the opening (if this page holds it) or from the daemon.
  const expiresAt = open ? (view.opened?.expiresAt ?? status?.expiresAt) : undefined;
  const expired = expiresAt !== undefined && now >= expiresAt;

  // A status of the daemon: when it says closed the PIN is dropped, whatever the page thought.
  const take = (next: IntroductionStatus): void => {
    setReadProblem(undefined);
    setView((v) => (next.open ? { ...v, status: next } : { status: next, opened: undefined, closedBecause: next.closedBecause }));
  };

  // The window as the daemon holds it, at once (a page reloaded while a window is open shows it, with no PIN), then while it is open.
  useEffect(() => {
    let alive = true;
    const read = (): void => {
      readIntroduction(backend).then(
        (next) => {
          if (alive) take(next);
        },
        (e: unknown) => {
          if (alive) setReadProblem(`Could not read the state of the window: ${errorText(e)}`);
        },
      );
    };
    read();
    return () => {
      alive = false;
    };
  }, [backend]);
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    const timer = setInterval(() => {
      setNow(nowSeconds());
      readIntroduction(backend).then(
        (next) => {
          if (alive) take(next);
        },
        (e: unknown) => {
          if (alive) setReadProblem(`Could not read the state of the window: ${errorText(e)}`);
        },
      );
    }, pollMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [backend, open, pollMs]);

  // The expiry time is reached: the PIN goes now, without waiting for the daemon to be asked again.
  useEffect(() => {
    if (!expired) return;
    setView((v) => ({ status: { open: false, closedBecause: 'timeout' }, opened: undefined, closedBecause: v.closedBecause ?? 'timeout' }));
  }, [expired]);

  const run = async (what: string, action: () => Promise<void>): Promise<void> => {
    setProblem(undefined);
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setProblem(`Could not ${what}: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const openWindow = (): Promise<void> =>
    run('open the window', async () => {
      const opened = await openIntroduction(backend);
      setNow(nowSeconds());
      setView({ status: { open: true, expiresAt: opened.expiresAt, failures: 0 }, opened, closedBecause: undefined });
    });
  const closeWindow = (): Promise<void> => run('close the window', async () => take(await closeIntroduction(backend)));
  // A window already open cannot be opened again (the daemon refuses): the person who lost the PIN closes it and opens another, in one press.
  const reopenWindow = (): Promise<void> =>
    run('open a new window', async () => {
      await closeIntroduction(backend);
      const opened = await openIntroduction(backend);
      setNow(nowSeconds());
      setView({ status: { open: true, expiresAt: opened.expiresAt, failures: 0 }, opened, closedBecause: undefined });
    });

  const closedWhy = open ? undefined : closedSentence(view.closedBecause ?? status?.closedBecause);
  const candidate = open ? status?.candidate : undefined;
  const opened = open ? view.opened : undefined;

  return (
    <Card padding="md" header={<Text weight="semibold" text="Add a machine" />}>
      <VerticalStack gap="gap-3">
        {status === undefined && readProblem === undefined && <Text tone="muted" size="sm" text="Reading the state of the acceptance window..." />}
        {status !== undefined && !open && <ClosedState why={closedWhy} busy={busy} onOpen={() => void openWindow()} />}
        {open && opened !== undefined && <PinState opened={opened} minutes={minutesLeft(opened.expiresAt, now)} />}
        {open && opened === undefined && expiresAt !== undefined && <NoPinState minutes={minutesLeft(expiresAt, now)} />}
        {open && candidate !== undefined && <JoinedMachine candidate={candidate} address={opened?.addresses[0]} />}
        {open && (
          <HorizontalStack gap="gap-2" align="items-center" wrap>
            {opened === undefined && <ButtonAction label="Open a new window" variant="secondary" size="sm" loading={busy} onClick={() => void reopenWindow()} />}
            <ButtonAction label="Close window" variant="secondary" size="sm" disabled={busy} onClick={() => void closeWindow()} />
          </HorizontalStack>
        )}
        {problem !== undefined && <CommandNotice variant="danger" label={problem} />}
        {readProblem !== undefined && <CommandNotice variant="warning" label={readProblem} />}
      </VerticalStack>
    </Card>
  );
}

function ClosedState({ why, busy, onOpen }: { why: string | undefined; busy: boolean; onOpen: () => void }) {
  return (
    <VerticalStack gap="gap-2">
      {why === undefined ? (
        <Text size="sm" text="Opens a 15-minute window on this machine and gives you a 4-digit PIN: type the PIN on the new machine." />
      ) : (
        <CommandNotice variant={why.startsWith('Closed after 3') ? 'warning' : 'info'} label={why} />
      )}
      <HorizontalStack gap="gap-2" align="items-center" wrap>
        <ButtonAction label={why === undefined ? 'Open acceptance window' : 'Open a new window'} variant="primary" size="sm" loading={busy} onClick={onOpen} />
      </HorizontalStack>
    </VerticalStack>
  );
}

function PinState({ opened, minutes }: { opened: IntroductionOpened; minutes: number }) {
  return (
    <VerticalStack gap="gap-2">
      <Text size="sm" text="Type this PIN on the new machine. It is shown only once." />
      <Text mono size="lg" weight="bold" text={opened.pin} />
      <Text tone="muted" size="sm" text={`Closes in ${minutes} min. One use: the window closes after 3 wrong PINs or at the first decision.`} />
      {opened.addresses.length > 0 ? (
        <VerticalStack gap="gap-1">
          <Text size="sm" text={opened.addresses.length === 1 ? 'On the new machine run:' : 'On the new machine run one of these (the first address that works):'} />
          {opened.addresses.map((address) => (
            <CodeBlock key={address} wrap ariaLabel={`Command for ${address}`} text={joinCommand(address)} />
          ))}
        </VerticalStack>
      ) : (
        <CommandNotice variant="warning" label={opened.addressProblem ?? 'This machine listed no address: connect it to the network, then open a new window.'} />
      )}
      {opened.addresses.length > 0 && opened.addressProblem !== undefined && <CommandNotice variant="warning" label={opened.addressProblem} />}
      <Text tone="muted" size="sm" text="Opening the window needs no passphrase: you approve the machine after it joins, with the admin key." />
    </VerticalStack>
  );
}

function NoPinState({ minutes }: { minutes: number }) {
  return <Text size="sm" text={`A window is open and closes in ${minutes} min. Its PIN is shown only once, when the window opens: close it and open a new window if you lost it.`} />;
}

function JoinedMachine({ candidate, address }: { candidate: IntroductionCandidate; address: string | undefined }) {
  return (
    <VerticalStack as="section" ariaLabel={`${candidate.name} joined`}>
    <Card padding="sm" header={<Text weight="semibold" text={`${candidate.name} joined`} />}>
      <VerticalStack gap="gap-1">
        <Text size="sm" text={`Connected from ${candidate.address}${candidate.hostname === '' ? '' : ` (${candidate.hostname})`} with the right PIN.`} />
        {candidate.status === 'pending' && candidate.connected && (
          <>
            <Text size="sm" text="It shows a security code: compare it with the one shown on the new machine before you approve." />
            <Text tone="muted" size="sm" text="Not approved yet: this machine trusts it only after you approve it." />
          </>
        )}
        {candidate.status === 'pending' && !candidate.connected && (
          <Text size="sm" text={`Its connection ended, nothing was decided. Ask it to run ${address === undefined ? '`machine join --via <address>`' : `\`${joinCommand(address)}\``} again with the same PIN.`} />
        )}
        {candidate.status === 'approved' && <Text size="sm" text="Approved: it finishes on the new machine once its security code is confirmed there." />}
        {candidate.status === 'rejected' && <Text size="sm" text="Rejected: it has to start again with a new window." />}
      </VerticalStack>
    </Card>
    </VerticalStack>
  );
}
