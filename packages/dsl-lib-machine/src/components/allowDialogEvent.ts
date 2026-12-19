import type { ProgressEvent } from '../lib/allowProgress.js';

/** What an Allow tells the page of its progress (decision 86): `start` when the passphrase is taken, then the events of the signature and of the answer, `failed` when it did not go through. */
export type AllowDialogEvent = ProgressEvent | { type: 'start' };
