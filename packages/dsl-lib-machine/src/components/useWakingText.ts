import { useSyncExternalStore } from 'react';
import { wakingStore, wakingText } from '../lib/wakingStore.js';

/** "Waking <machine>..." while the page wakes one (MACH-260), else undefined: it replaces the line of the wait it is part of. */
export function useWakingText(): string | undefined {
  return wakingText(useSyncExternalStore(wakingStore.subscribe, wakingStore.names, wakingStore.names));
}
