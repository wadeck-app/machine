import { useSyncExternalStore } from 'react';

// Below this the Requests table with the Actor and "Allowed fields" columns does not fit (measured in a browser: 1024 px overflows, 1280 does not).
const QUERY = '(max-width: 1179px)';

// jsdom has no matchMedia (every browser has it): a test that does not stub it gets the wide table.
const media = (): MediaQueryList | undefined => window.matchMedia?.(QUERY);

function subscribe(onChange: () => void): () => void {
  const list = media();
  list?.addEventListener('change', onChange);
  return () => list?.removeEventListener('change', onChange);
}

export const useNarrowWindow = (): boolean => useSyncExternalStore(subscribe, () => media()?.matches === true);
