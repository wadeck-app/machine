import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_ALLOW_LIFETIME, readAllowLifetime, writeAllowLifetime } from '../lib/allowLifetimePref.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// The lifetime of the row Allow of the Requests page, kept in the browser storage. Never silent: what the storage cannot do is a `problem` line, and a stored value that is not an
// option is also one console warning. Every table of the page shows the same dropdown: a choice in one is told to the others through a window event (no module state).

const CHANGED = 'machine:requests:allowLifetime:changed';

function read(): { id: string; problem?: string | undefined } {
  try {
    return readAllowLifetime(window.localStorage);
  } catch (e) {
    return { id: DEFAULT_ALLOW_LIFETIME, problem: `the browser storage is not available (${(e as Error).message}): the Allow lifetime is Once and is not remembered` };
  }
}

export function useAllowLifetime(): { id: string; problem: string | undefined; choose: (id: string) => void } {
  const [state, setState] = useState<{ id: string; problem?: string | undefined }>(read);
  const warned = useRef(false);
  useEffect(() => {
    if (state.problem !== undefined && !warned.current) {
      warned.current = true;
      console.warn(`Requests page: ${state.problem}`);
    }
  }, [state.problem]);
  useEffect(() => {
    const onChanged = (e: Event) => setState((e as CustomEvent<{ id: string; problem?: string | undefined }>).detail);
    window.addEventListener(CHANGED, onChanged);
    return () => window.removeEventListener(CHANGED, onChanged);
  }, []);
  const choose = useCallback((id: string) => {
    let problem: string | undefined;
    try {
      problem = writeAllowLifetime(window.localStorage, id);
    } catch (e) {
      if (!(e instanceof Error) || !getErrorMessage(e).includes('is not offered')) {
        problem = `the browser storage is not available (${(e as Error).message}): the Allow lifetime is kept for this page only`;
      } else {
        throw e;
      }
    }
    window.dispatchEvent(new CustomEvent(CHANGED, { detail: { id, problem } }));
  }, []);
  return { id: state.id, problem: state.problem, choose };
}
