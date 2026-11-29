import { MAX_ADDRESSES } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { NOTICE_CONNECT_MS } from './noticeWiring.js';
import { NOTICE_CONNECT_TIMEOUT_MS } from './requestNotifier.js';

// Field evidence 2026-11-29 (mac-m2 to midgard2): the relay record held 6 addresses, the first one failed at once, the next ones needed 3 s each, and the
// notifier gave up after 10 s in total with "timeout: the connection did not answer within 10000 ms": the per-address causes (the only actionable text,
// for example `connect EHOSTUNREACH`) were thrown away. The limit around the whole connection must let the walk of ONE address record finish.
describe('the time a notice may spend connecting', () => {
  it('covers a lookup of 10 s and every address a record may hold, so the named causes of each address reach the audit line', () => {
    expect(NOTICE_CONNECT_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000 + MAX_ADDRESSES * NOTICE_CONNECT_MS);
  });
});
