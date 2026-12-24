import { PEER_RUN_LIMIT_SECONDS } from '@wadeck-app/machine-core';
import { expect, it } from 'vitest';
import { DEFAULT_TIMEOUT_MS } from './peerService.js';

// The message of the stop names PEER_RUN_LIMIT_SECONDS (machine-core, browser-safe); the peer applies DEFAULT_TIMEOUT_MS: they must be the same number.
it('the limit named in the stop message is the limit the peer applies', () => {
  expect(DEFAULT_TIMEOUT_MS).toBe(PEER_RUN_LIMIT_SECONDS * 1000);
});
