import React from 'react';
import { Notice } from '@wadeck-app/dsl-ui';
import { DetailedNotice } from './DetailedNotice.js';
import { ErrorNotice } from './ErrorNotice.js';
import type { RemoteRequests } from './useRemoteRequests.js';

export interface RequestsNoticesProps {
  remote: { available: boolean; note: string } | undefined;
  peerCount: number;
  startError: string | null;
  remoteState: RemoteRequests;
  noticesError: string;
}

/** What is wrong or missing about the other machines, above the lists: why they cannot be asked, the failure of the pull, the notices that may be missing. */
export function RequestsNotices({ remote, peerCount, startError, remoteState, noticesError }: RequestsNoticesProps) {
  return (
    <>
      {remote !== undefined && !remote.available && remote.note !== '' && <Notice variant="default" label={remote.note} />}
      {remote?.available === true && peerCount === 0 && <Notice variant="default" label="This machine trusts no other machine yet: there is nothing to load (see the Machines page)." />}
      {startError !== null && <Notice variant="danger" label={startError} />}
      {remoteState.error !== null && <ErrorNotice message={remoteState.error} />}
      {noticesError !== '' && <DetailedNotice variant="danger" label="Notices from the other machines may be missing." details={noticesError} />}
    </>
  );
}
