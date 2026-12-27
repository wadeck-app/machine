import { useCallback, useState } from 'react';
import { hideRequests, readHidden, writeHidden, type HiddenMap } from '../lib/hiddenRequests.js';

// The refused requests the person hid from the unified table, kept in the browser storage (a view filter per machine of the page: nothing is signed, the audit log is never touched).
// Never silent: what the storage cannot do is a `problem` line.

type State = { uuid: string | undefined; hidden: HiddenMap; problem?: string | undefined };

/** The storage of the browser; reading the property itself can throw (storage blocked by the browser settings). */
function browserStorage(): { storage: Storage } | { problem: string } {
  try {
    return { storage: window.localStorage };
  } catch (e) {
    return { problem: `the browser storage is not available (${(e as Error).message}): the hidden requests are not remembered; allow site data for this page in the browser settings` };
  }
}

function read(machineUuid: string | undefined): State {
  if (machineUuid === undefined) {
    return { uuid: undefined, hidden: {} };
  }
  const found = browserStorage();
  return { uuid: machineUuid, ...('problem' in found ? { hidden: {}, problem: found.problem } : readHidden(found.storage, machineUuid)) };
}

export interface HiddenRequests {
  hidden: HiddenMap;
  problem: string | undefined;
  hide: (requests: Array<{ key: string; lastSeenAt: number | undefined }>) => void;
  /** Shows every hidden request again. */
  restore: () => void;
}

export function useHiddenRequests(machineUuid: string | undefined): HiddenRequests {
  const [state, setState] = useState<State>(() => read(machineUuid));
  // The machine changed (the page got its identity after the first render): read its own list.
  const current = state.uuid === machineUuid ? state : read(machineUuid);
  if (current !== state) {
    setState(current);
  }
  const store = useCallback(
    (next: (hidden: HiddenMap) => HiddenMap) => {
      setState((prev) => {
        const hidden = next(prev.uuid === machineUuid ? prev.hidden : {});
        if (machineUuid === undefined) {
          return { uuid: machineUuid, hidden, problem: 'this machine is not known yet: the hidden requests are not remembered' };
        }
        const found = browserStorage();
        const problem = 'problem' in found ? found.problem : writeHidden(found.storage, machineUuid, hidden);
        return { uuid: machineUuid, hidden, problem };
      });
    },
    [machineUuid],
  );
  const hide = useCallback((requests: Array<{ key: string; lastSeenAt: number | undefined }>) => store((hidden) => hideRequests(hidden, requests)), [store]);
  const restore = useCallback(() => store(() => ({})), [store]);
  return { hidden: current.hidden, problem: current.problem, hide, restore };
}
