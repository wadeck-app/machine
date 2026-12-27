import { useEffect, useState } from 'react';
import type { AllowApi } from '../lib/allowFlow.js';
import type { ApproveRow } from '../lib/approveFlow.js';
import { readIntroductionCandidates } from '../lib/introductionFlow.js';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The machine waiting for a decision, as the module lists it (the key and random the approval is computed from; public values it sent), read once per machine,
 * never at every poll of the window. `rowProblem` says why it could not be read.
 */
export function useJoinedMachineRow(backend: AllowApi, waitingId: string | undefined, waitingName: string | undefined) {
  const [row, setRow] = useState<ApproveRow | undefined>(undefined);
  const [rowProblem, setRowProblem] = useState<string | undefined>(undefined);
  useEffect(() => {
    setRow(undefined);
    setRowProblem(undefined);
    if (waitingId === undefined) {
      return undefined;
    }
    let alive = true;
    readIntroductionCandidates(backend).then(
      (rows) => {
        if (!alive) {
          return;
        }
        const found = rows.find((r) => r.id === waitingId);
        if (found === undefined) {
          setRowProblem(`The window no longer lists ${waitingName ?? 'this machine'} (it left, or the window closed). Reload the page; if it is still waiting, close the window and open a new one.`);
        } else {
          setRow(found);
        }
      },
      (e: unknown) => {
        if (alive) {
          setRowProblem(`Could not read what ${waitingName ?? 'the new machine'} sent, so it cannot be approved from here: ${errorText(e)}`);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [backend, waitingId, waitingName]);
  return { row, rowProblem };
}
