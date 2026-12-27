import { useSyncExternalStore } from 'react';

// Whether a FULL outdated-extension banner (the 4 steps) is mounted in the page right now. A second place that would repeat the steps (the Allow dialog
// under the requests table) draws a compact line instead while one is on screen.
let mounted = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Count one full banner as shown; returns the function that stops counting it (call it on unmount). */
export function registerFullBanner(): () => void {
  mounted += 1;
  emit();
  let done = false;
  return () => {
    if (done) {
      return;
    }
    done = true;
    mounted -= 1;
    emit();
  };
}

export function useFullBannerShown(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => mounted > 0,
    () => false,
  );
}
