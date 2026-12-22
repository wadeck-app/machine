import { useCallback, useEffect, useRef, useState } from 'react';
import { readStateFilter, writeStateFilter } from '../lib/stateFilterPref.js';
import type { StateFilter } from '../lib/requestsTable.js';

// The status chip of the Requests table, restored from the browser storage and written on every change. Never silent: what the storage cannot do is a `problem` line and one console warning.

function read(fallback: StateFilter): { state: StateFilter; problem?: string | undefined } {
  try {
    return readStateFilter(window.localStorage, fallback);
  } catch (e) {
    return { state: fallback, problem: `the browser storage is not available (${(e as Error).message}): the filter is not remembered; allow site data for this page in the browser settings` };
  }
}

export function useStateFilterPref(fallback: StateFilter): { state: StateFilter; problem: string | undefined; choose: (s: StateFilter) => void } {
  const [value, setValue] = useState(() => read(fallback));
  const warned = useRef(false);
  useEffect(() => {
    if (value.problem !== undefined && !warned.current) {
      warned.current = true;
      console.warn(`Requests page: ${value.problem}`);
    }
  }, [value.problem]);
  const choose = useCallback((state: StateFilter) => {
    let problem: string | undefined;
    try {
      problem = writeStateFilter(window.localStorage, state);
    } catch (e) {
      problem = `the browser storage is not available (${(e as Error).message}): the filter is kept for this page only`;
    }
    setValue({ state, problem });
  }, []);
  return { state: value.state, problem: value.problem, choose };
}
