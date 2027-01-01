import { useRef, useState } from 'react';
import type { AllowApi, AllowResult } from '../lib/allowFlow.js';
import { copyText } from '../lib/clipboard.js';
import { retryOfflineAllow, type OfflineRetryOutcome } from '../lib/offlineRetry.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// The state of "Retry delivery" of a policy Allow whose target was offline (#279), shared by the panel of the card (layout A) and the notice of the row (variant B): one retry at a time, the
// last outcome, the refusal of the daemon, the result of Copy command. Nothing is signed here: no passphrase.

export interface OfflineRetry {
  last: OfflineRetryOutcome | undefined;
  running: boolean;
  /** The sentence of a refusal other than "nothing retained" (no admin relay token ...). */
  problem: string | undefined;
  copyNote: { ok: boolean; text: string } | undefined;
  retry: () => void;
  copy: (command: string) => Promise<void>;
}

export function useOfflineRetry(api: AllowApi, result: AllowResult, onDelivered: (outcome: Extract<OfflineRetryOutcome, { kind: 'delivered' }>) => void): OfflineRetry {
  const [last, setLast] = useState<OfflineRetryOutcome | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [copyNote, setCopyNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  // A second click while the first retry runs must not send twice (the button is disabled, this covers the render before it).
  const busy = useRef(false);

  const retry = (): void => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setRunning(true);
    setProblem(undefined);
    retryOfflineAllow(api, result)
      .then((outcome) => {
        setLast(outcome);
        if (outcome.kind === 'still-offline') {
          setProblem(outcome.notWoken);
        }
        if (outcome.kind === 'delivered') {
          onDelivered(outcome);
        }
      })
      .catch((e: unknown) => setProblem(getErrorMessage(e)))
      .finally(() => {
        busy.current = false;
        setRunning(false);
      });
  };

  const copy = async (command: string): Promise<void> => {
    setCopyNote(await copyText(command));
  };

  return { last, running, problem, copyNote, retry, copy };
}
