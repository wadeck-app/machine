import { useRef, useState } from 'react';
import type { AllowApi } from '../lib/allowFlow.js';
import { resolveSet, type MarkOutcome } from '../lib/allowSetFlow.js';

/**
 * What the owner did not tick is marked declined once the policy of a set is delivered: this keeps what was sent (`remember`), the outcome of the marking,
 * and the retry of a marking that failed (`markAgain`).
 */
export function useSetMark(api: AllowApi, machineRef: string) {
  const [mark, setMark] = useState<MarkOutcome>({ status: 'none' });
  const [marking, setMarking] = useState(false);
  const sentRef = useRef<{ id: string; declined: number[] } | null>(null);

  const remember = (id: string, declined: number[]): void => {
    sentRef.current = { id, declined };
  };

  const markAgain = async (): Promise<void> => {
    const sent = sentRef.current;
    if (sent === null) return;
    setMarking(true);
    try {
      await resolveSet(api, { id: sent.id, machineRef, declined: sent.declined });
      setMark({ status: 'marked', declined: sent.declined });
    } catch (e) {
      setMark({ status: 'failed', declined: sent.declined, message: `The entries you did not tick (${sent.declined.join(', ')}) are still not marked declined: ${(e as Error).message}` });
    } finally {
      setMarking(false);
    }
  };

  return { mark, setMark, marking, remember, markAgain };
}
