import { useSyncExternalStore } from 'react';
import { hasPendingExtensionAsks, subscribePendingExtensionAsks } from '../lib/signer/bodySigner.js';

/** True while a request waits for the extension (the dialog can cancel it only then). */
export function usePendingExtensionAsk(): boolean {
  return useSyncExternalStore(subscribePendingExtensionAsks, hasPendingExtensionAsks, hasPendingExtensionAsks);
}
