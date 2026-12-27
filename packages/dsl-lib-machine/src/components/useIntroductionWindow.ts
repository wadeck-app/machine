import { useEffect, useState } from 'react';
import { usePollTick } from '@wadeck-app/dsl-ui';
import type { AllowApi } from '../lib/allowFlow.js';
import {
  closeIntroduction,
  closedSentence,
  openIntroduction,
  readIntroduction,
  type IntroductionCloseReason,
  type IntroductionOpened,
  type IntroductionStatus,
} from '../lib/introductionFlow.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// The acceptance window of this machine as the "Add a machine" panel sees it: the status read from the daemon (at once, then while open), the PIN this page alone holds,
// the expiry clock, and the open / close / reopen actions with their busy and problem state.

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

interface View {
  status: IntroductionStatus | undefined;
  /** What the opening answered, while this page holds it (the only place of the PIN). */
  opened: IntroductionOpened | undefined;
  /** Why the window closed, as this page saw it (a status of the daemon, or the expiry time reached). */
  closedBecause: IntroductionCloseReason | undefined;
}

export function useIntroductionWindow(backend: AllowApi, pollMs: number) {
  const [view, setView] = useState<View>({ status: undefined, opened: undefined, closedBecause: undefined });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [readProblem, setReadProblem] = useState<string | undefined>(undefined);
  const [now, setNow] = useState(nowSeconds);

  const status = view.status;
  const reportedOpen = status?.open === true;
  // The expiry time of the window, from the opening (if this page holds it) or from the daemon.
  const expiresAt = reportedOpen ? (view.opened?.expiresAt ?? status?.expiresAt) : undefined;
  const expired = expiresAt !== undefined && now >= expiresAt;
  // Past its expiry time the window is closed for this page, even if a read that was already on its way still says open (the clock of the daemon may differ).
  const open = reportedOpen && !expired;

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
          if (alive) {
            take(next);
          }
        },
        (e: unknown) => {
          if (alive) {
            setReadProblem(`Could not read the state of the window: ${getErrorMessage(e)}`);
          }
        },
      );
    };
    read();
    return () => {
      alive = false;
    };
  }, [backend]);
  // Then, while it is open, one more read per tick (the tick is 0 until the first interval has passed: the read above already covers it).
  const tick = usePollTick({ active: open, intervalMs: pollMs });
  useEffect(() => {
    if (!open || tick === 0) {
      return undefined;
    }
    let alive = true;
    setNow(nowSeconds());
    readIntroduction(backend).then(
      (next) => {
        if (alive) {
          take(next);
        }
      },
      (e: unknown) => {
        if (alive) {
          setReadProblem(`Could not read the state of the window: ${getErrorMessage(e)}`);
        }
      },
    );
    return () => {
      alive = false;
    };
    // Only a new tick reads: `open` and the backend are read at that moment, they do not start a read by themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  // The expiry time is reached: the PIN goes now, without waiting for the daemon to be asked again.
  useEffect(() => {
    if (!expired) {
      return;
    }
    setView((v) => ({ status: { open: false, closedBecause: 'timeout' }, opened: undefined, closedBecause: v.closedBecause ?? 'timeout' }));
  }, [expired]);

  const run = async (what: string, action: () => Promise<void>): Promise<void> => {
    setProblem(undefined);
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setProblem(`Could not ${what}: ${getErrorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const showOpened = (opened: IntroductionOpened, onNewWindow: () => void): void => {
    setNow(nowSeconds());
    onNewWindow();
    setView({ status: { open: true, expiresAt: opened.expiresAt, failures: 0 }, opened, closedBecause: undefined });
  };

  /** `onNewWindow` runs when a new window is shown (the panel drops the decision of the previous one). */
  const openWindow = (onNewWindow: () => void): Promise<void> =>
    run('open the window', async () => showOpened(await openIntroduction(backend), onNewWindow));
  const closeWindow = (): Promise<void> => run('close the window', async () => take(await closeIntroduction(backend)));
  // A window already open cannot be opened again (the daemon refuses): the person who lost the PIN closes it and opens another, in one press.
  const reopenWindow = (onNewWindow: () => void): Promise<void> =>
    run('open a new window', async () => {
      await closeIntroduction(backend);
      showOpened(await openIntroduction(backend), onNewWindow);
    });

  return {
    status,
    open,
    expiresAt,
    now,
    busy,
    problem,
    readProblem,
    opened: open ? view.opened : undefined,
    closedWhy: open ? undefined : closedSentence(view.closedBecause ?? status?.closedBecause),
    take,
    run,
    openWindow,
    closeWindow,
    reopenWindow,
  };
}
