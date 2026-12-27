import { useCallback, useState } from 'react';
import { readCleared, writeCleared } from '../lib/clearedHistory.js';

// The cleared-before marker of the history of one machine, kept in the browser storage (a view filter: the audit log is never touched). Never silent: what the storage cannot do is a `problem` line.

/** The storage of the browser; reading the property itself can throw (storage blocked by the browser settings). */
function browserStorage(): { storage: Storage } | { problem: string } {
  try {
    return { storage: window.localStorage };
  } catch (e) {
    return { problem: `the browser storage is not available (${(e as Error).message}): the cleared history is not remembered; allow site data for this page in the browser settings` };
  }
}

export function useClearedHistory(machineUuid: string | undefined): { before: number | null; problem: string | undefined; set: (before: number | null) => void } {
  const [state, setState] = useState<{ uuid: string | undefined; before: number | null; problem?: string | undefined }>(() => read(machineUuid));
  // The machine changed (the page got its identity after the first render): read its own marker.
  const current = state.uuid === machineUuid ? state : read(machineUuid);
  if (current !== state) {
    setState(current);
  }
  const set = useCallback(
    (before: number | null) => {
      if (machineUuid === undefined) {
        return;
      }
      const found = browserStorage();
      const problem = 'problem' in found ? found.problem : writeCleared(found.storage, machineUuid, before);
      setState({ uuid: machineUuid, before, problem });
    },
    [machineUuid],
  );
  return { before: current.before, problem: current.problem, set };
}

function read(machineUuid: string | undefined): { uuid: string | undefined; before: number | null; problem?: string | undefined } {
  if (machineUuid === undefined) {
    return { uuid: undefined, before: null };
  }
  const found = browserStorage();
  return { uuid: machineUuid, ...('problem' in found ? { before: null, problem: found.problem } : readCleared(found.storage, machineUuid)) };
}
