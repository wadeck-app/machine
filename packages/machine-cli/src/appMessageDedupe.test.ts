import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEDUPE_MIN_TTL_SECONDS } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppMessageDedupeStore } from './appMessageDedupe.js';

// distributed-mode.md plan step 2: persistent dedupe at consumption. The same id delivered twice runs the handler ONCE, also after a restart of the store.

const ORIGIN = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const id = (n: number): string => `${ORIGIN}:${String(n).padStart(22, 'a')}`;
const DAY = 86_400;
let dir: string;
let file: string;
let now: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-dedupe-'));
  file = join(dir, 'app-message-handled.json');
  now = 1_800_000_000;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const open = (cap?: number) => new AppMessageDedupeStore(file, { now: () => now, ...(cap === undefined ? {} : { cap }) });

describe('AppMessageDedupeStore', () => {
  it('the same id delivered twice runs the handler once, also after a store restart', async () => {
    let runs = 0;
    const handler = () => {
      runs++;
      return 'done';
    };
    expect(await open().consume(id(1), now + 600, handler)).toEqual({ outcome: 'handled', value: 'done' });
    expect(await open().consume(id(1), now + 600, handler)).toEqual({ outcome: 'duplicate' });
    // the first instance too, without restart
    const same = open();
    expect(await same.consume(id(1), now + 600, handler)).toEqual({ outcome: 'duplicate' });
    expect(runs).toBe(1);
  });

  it('two deliveries at the same time (before the handler ends) run the handler once', async () => {
    const store = open();
    let runs = 0;
    const slow = async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 20));
    };
    const [a, b] = await Promise.all([store.consume(id(2), now + 600, slow), store.consume(id(2), now + 600, slow)]);
    expect([a.outcome, b.outcome].sort()).toEqual(['duplicate', 'handled']);
    expect(runs).toBe(1);
  });

  it('a handler that throws releases the id (the sender retries) and the error is rethrown unchanged', async () => {
    const boom = new Error('handler failed');
    await expect(open().consume(id(3), now + 600, () => { throw boom; })).rejects.toBe(boom);
    expect(await open().consume(id(3), now + 600, () => 'second')).toEqual({ outcome: 'handled', value: 'second' });
  });

  it('a crash between "started" and "done" is reported as in-doubt after restart, the handler is NOT run again', async () => {
    // simulate the crash: the record is written before the handler runs, the process dies inside the handler
    const store = open();
    const crashed = store.consume(id(4), now + 600, () => new Promise(() => undefined));
    void crashed;
    await new Promise((r) => setTimeout(r, 10));
    let runs = 0;
    const r = await open().consume(id(4), now + 600, () => { runs++; });
    expect(r).toEqual({ outcome: 'in-doubt' });
    expect(runs).toBe(0);
  });

  it('keeps an id at least 7 days, and until notAfter + 2 skews when the message lives longer (a late retry of a 30 day message is still a duplicate)', async () => {
    await open().consume(id(5), now + 30 * DAY, () => undefined);
    await open().consume(id(6), now + 600, () => undefined);
    now += 7 * DAY - 1;
    expect((await open().consume(id(6), now + 600, () => undefined)).outcome).toBe('duplicate');
    now += 2;
    // id 6 is forgotten after its TTL (it would be refused as expired by the envelope check anyway)
    expect((await open().consume(id(6), now + 600, () => undefined)).outcome).toBe('handled');
    now += 20 * DAY;
    expect((await open().consume(id(5), now + 600, () => undefined)).outcome).toBe('duplicate');
    now += 3 * DAY + 61;
    expect((await open().consume(id(5), now + 600, () => undefined)).outcome).toBe('handled');
    expect(DEDUPE_MIN_TTL_SECONDS).toBe(7 * DAY);
  });

  it('is bounded: a full store of live ids refuses a NEW id loudly (never forgets a live one), and takes it again once an entry expires', async () => {
    const store = open(2);
    await store.consume(id(7), now + 600, () => undefined);
    await store.consume(id(8), now + 600, () => undefined);
    let ran = false;
    await expect(store.consume(id(9), now + 600, () => { ran = true; })).rejects.toThrow(/app-message-handled\.json is full \(2 live ids/);
    expect(ran).toBe(false);
    expect((await store.consume(id(7), now + 600, () => undefined)).outcome).toBe('duplicate');
    now += 7 * DAY + 1;
    expect((await open(2).consume(id(9), now + 600, () => undefined)).outcome).toBe('handled');
  });

  it('writes atomically and holds no payload: only ids, states and dates', async () => {
    await open().consume(id(10), now + 600, () => 'SECRET-RESULT');
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain('SECRET');
    expect(JSON.parse(text)).toMatchObject({ v: 1 });
    expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false);
  });

  it('a corrupt file is an error naming the file and the fix, never an empty store (it would run duplicates)', () => {
    writeFileSync(file, '{not json');
    expect(() => open()).toThrow(/app-message-handled\.json.*corrupt.*second time/s);
    writeFileSync(file, JSON.stringify({ v: 1, entries: { x: { state: 'weird', keepUntil: 1 } } }));
    expect(() => open()).toThrow(/corrupt/);
  });
});
