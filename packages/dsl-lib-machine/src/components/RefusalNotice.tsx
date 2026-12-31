import React from 'react';
import { CommandNotice } from './CommandNotice.js';
import { ErrorNotice } from './ErrorNotice.js';
import { REFUSED_LINE } from '../lib/adminFailure.js';

/** A refusal of the daemon, as a danger alert: the cause in the box, the fix in monospace under it, the rest folded in Details (see CommandNotice). */
export function RefusalNotice({ message }: { message: string }) {
  return message === REFUSED_LINE ? <ErrorNotice message={message} /> : <CommandNotice variant="danger" label={message} />;
}
