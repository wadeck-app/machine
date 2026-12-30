import { describe, expect, it } from 'vitest';
import { dedupeKeepUntil } from './appMessageDedupe.js';
import { OUTBOX_RETRY_BASE_SECONDS, OUTBOX_RETRY_MAX_SECONDS, retryDelaySeconds, scheduleOutbox, type OutboxEntry } from './appMessageOutbox.js';

const entry = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({ id: 'x', to: 'y', topic: 't', notAfter: 10_000, size: 1, enqueuedAt: 0, attempts: 0, lastAttemptAt: null, message: {} as never, ...over });

describe('scheduleOutbox (pure)', () => {
  it('doubles the delay up to the cap', () => {
    expect(retryDelaySeconds(1)).toBe(OUTBOX_RETRY_BASE_SECONDS);
    expect(retryDelaySeconds(2)).toBe(OUTBOX_RETRY_BASE_SECONDS * 2);
    expect(retryDelaySeconds(30)).toBe(OUTBOX_RETRY_MAX_SECONDS);
  });
  it('splits the outbox into send / wait / expired from (now, entries) only', () => {
    const fresh = entry({ id: 'fresh' });
    const waiting = entry({ id: 'waiting', attempts: 1, lastAttemptAt: 100 });
    const retry = entry({ id: 'retry', attempts: 1, lastAttemptAt: 100 });
    const dead = entry({ id: 'dead', notAfter: 50 });
    const r = scheduleOutbox({ v: 1, entries: { fresh, waiting, retry, dead } }, 100 + OUTBOX_RETRY_BASE_SECONDS - 1);
    expect(r.send.map((e) => e.id)).toEqual(['fresh']);
    expect(r.expired.map((e) => e.id)).toEqual(['dead']);
    expect(scheduleOutbox({ v: 1, entries: { retry } }, 100 + OUTBOX_RETRY_BASE_SECONDS).send.map((e) => e.id)).toEqual(['retry']);
  });
});

describe('dedupeKeepUntil', () => {
  it('is notAfter + 2 skews: after it the message is refused as expired, so the id is not needed', () => {
    expect(dedupeKeepUntil(100, 30)).toBe(160);
    expect(dedupeKeepUntil(30 * 86_400, 30)).toBe(30 * 86_400 + 60);
  });
});
