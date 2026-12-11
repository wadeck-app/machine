import React from 'react';
import { Notice } from '@wadeck-app/dsl-ui';
import { peerFailureGroups } from '../lib/peerFailureWording.js';
import { DetailedNotice } from './DetailedNotice.js';
import type { RemoteRequests } from './useRemoteRequests.js';

export interface RequestsNoticesProps {
  remote: { available: boolean; note: string } | undefined;
  peerCount: number;
  startError: string | null;
  remoteState: RemoteRequests;
  noticesError: string;
  /** The machines that did not answer, already limited to the chosen ones. */
  failures: Array<{ peer: { name: string }; message: string }>;
}

/** What is wrong or missing about the other machines, above the lists: why they cannot be asked, the failure of the pull, the notices that may be missing, one line per cause of a peer that did not answer. */
export function RequestsNotices({ remote, peerCount, startError, remoteState, noticesError, failures }: RequestsNoticesProps) {
  return (
    <>
      {remote !== undefined && !remote.available && remote.note !== '' && <Notice variant="default" label={remote.note} />}
      {remote?.available === true && peerCount === 0 && <Notice variant="default" label="This machine trusts no other machine yet: there is nothing to load (see the Machines page)." />}
      {startError !== null && <Notice variant="danger" label={startError} />}
      {remoteState.error !== null && <Notice variant="danger" label={remoteState.error} />}
      {noticesError !== '' && <DetailedNotice variant="danger" label="Notices from the other machines may be missing." details={noticesError} />}
      {/* One line per cause, the names merged; Retry reads the machines again (the ones that ask for the key have the Unlock button above); the whole message is in Details. */}
      {peerFailureGroups(failures.map((f) => ({ name: f.peer.name, message: f.message }))).map((g) => (
        <DetailedNotice key={g.line} variant="warning" label={g.line} details={g.details} {...(g.action === 'retry' ? { action: { label: 'Retry', onClick: remoteState.refresh, disabled: remoteState.pulling } } : {})} />
      ))}
    </>
  );
}
