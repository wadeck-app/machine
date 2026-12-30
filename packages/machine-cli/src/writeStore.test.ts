import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StoreError } from '@wadeck-app/machine-core';
import { FakeStoreFs, SimulatedCrash, fakeEnv } from '@wadeck-app/machine-core/src/storeFsFake.js';
import {
  RETENTION_SECONDS,
  WRITE_STORE_MAX_BYTES,
  WRITE_STORE_MAX_KEYS,
  WRITE_STORE_MIRROR_NAME,
  collectWriteGarbage,
  commitWrites,
  mergeWrites,
  pruneWrites,
  readWriteStore,
  writeGenerationName,
  type WriteCodec,
  type WriteStoreCaps,
  type WriteStoreCtx,
} from './writeStore.js';
import { createNodeStoreEnv, createNodeStoreFs } from './storeFs.js';

// The per-key store of the convergent model (convergent-policy-model.md 6, 7) on the in-memory fake: the write is OPAQUE, the codec below is the test's own.

interface W {
  key: string;
  kind: 'put' | 'remove';
  at: number;
  wid: string;
  payload?: string;
}

// @formatter:off
const codec: WriteCodec<W> = {
  keyOf: (w) => w.key,
  kindOf: (w) => w.kind,
  atOf: (w) => w.at,
  // The total order of the model: at, then restriction first, then wid.
  beats: (a, b) => (a.at !== b.at ? a.at > b.at : a.kind !== b.kind ? a.kind === 'remove' : a.wid > b.wid),
  encode: (w) => w,
  decode: (raw) => {
    const r = raw as Partial<W> | null;
    if (typeof r !== 'object' || r === null || typeof r.key !== 'string' || (r.kind !== 'put' && r.kind !== 'remove') || !Number.isSafeInteger(r.at) || typeof r.wid !== 'string') {
      throw new Error('not a write');
    }
    if (r.wid === 'forged') {
      throw new Error('signature does not verify');
    }
    return raw as W;
  },
};
// @formatter:on

// Small epoch so that the small `at` values below are inside the horizon (R is 2.68 million seconds).
const NOW = 1000;
const R = RETENTION_SECONDS;
const put = (key: string, at: number, wid = 'w1', payload?: string): W => ({ key, kind: 'put', at, wid, ...(payload === undefined ? {} : { payload }) });
const remove = (key: string, at: number, wid = 'w1'): W => ({ key, kind: 'remove', at, wid });

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(options: { dir?: string; platform?: 'posix' | 'win32'; caps?: WriteStoreCaps; prefix?: string } = {}) {
  const dir = options.dir ?? '/cfg';
  const clock = { ms: NOW * 1000 };
  const fs = new FakeStoreFs(() => clock.ms, options.platform ?? 'posix');
  // One env per writer name: its counter must go on across calls, like the process-unique names of the real one.
  const envs = new Map<string, ReturnType<typeof fakeEnv>>();
  const envOf = (prefix: string) => envs.get(prefix) ?? (envs.set(prefix, fakeEnv(prefix, clock)), envs.get(prefix) as ReturnType<typeof fakeEnv>);
  const mk = (now: number, prefix = options.prefix ?? 'a'): WriteStoreCtx<W> => ({ fs, env: envOf(prefix), dir, codec, now, ...(options.caps === undefined ? {} : { caps: options.caps }) });
  const path = (name: string): string => `${dir}/${name}`;
  const gens = (): string[] => fs.names(dir).filter((n) => /^write-store\.\d{10}\.json$/.test(n)).sort();
  const mirror = (): { gen: number; maxAt: number; digest?: string } => JSON.parse(fs.read(path(WRITE_STORE_MIRROR_NAME)));
  const temps = (): string[] => fs.names(dir).filter((n) => n.startsWith('write-store.tmp.'));
  return { fs, clock, mk, path, gens, mirror, temps, dir };
}

const committed = (r: ReturnType<typeof commitWrites>) => {
  if (r.status !== 'committed') {
    throw new Error(`expected committed, got ${JSON.stringify(r)}`);
  }
  return r;
};
const stateOf = (ctx: WriteStoreCtx<W>) => {
  const line = readWriteStore(ctx);
  if (line.kind === 'refused') {
    throw new Error(`expected a readable store, got ${line.code}: ${line.message}`);
  }
  return line;
};

describe('numbers chosen', () => {
  it('R is 31 days, the byte cap 4 MiB, the key cap 4096', () => {
    expect(RETENTION_SECONDS).toBe(31 * 86400);
    expect(WRITE_STORE_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(WRITE_STORE_MAX_KEYS).toBe(4096);
  });
});

describe('round trip', () => {
  it('a fresh directory is an empty store that the loader accepts', () => {
    const { mk } = setup();
    const line = readWriteStore(mk(NOW));
    expect(line).toMatchObject({ kind: 'fresh', gen: 0, state: { writes: [], maxAt: 0 } });
  });

  it('commits, reloads the same winners sorted by key, and writes the mirror apart', () => {
    const { mk, gens, mirror, path, fs } = setup();
    const r = committed(commitWrites(mk(NOW), [put('b', NOW - 10), remove('a', NOW - 5), put('c', NOW - 20)]));
    expect(r.gen).toBe(1);
    expect(r.outcomes.map((o) => o.outcome)).toEqual(['won', 'won', 'won']);
    expect(gens()).toEqual([writeGenerationName(1)]);
    const line = stateOf(mk(NOW));
    expect(line.kind).toBe('ok');
    expect(line.state.writes.map((w) => w.key)).toEqual(['a', 'b', 'c']);
    expect(line.state.maxAt).toBe(NOW - 5);
    expect(mirror()).toMatchObject({ gen: 1, maxAt: NOW - 5 });
    expect(mirror().digest).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.exists(path(WRITE_STORE_MIRROR_NAME))).toBe(true);
  });

  it('per-key last write wins; duplicates and losers write nothing', () => {
    const { mk, gens } = setup();
    committed(commitWrites(mk(NOW), [put('a', 100, 'w1', 'old')]));
    const same = commitWrites(mk(NOW), [put('a', 100, 'w1', 'old')]);
    expect(same).toMatchObject({ status: 'unchanged', outcomes: [{ key: 'a', outcome: 'duplicate' }] });
    const older = commitWrites(mk(NOW), [put('a', 99, 'w9', 'older')]);
    expect(older).toMatchObject({ status: 'unchanged', outcomes: [{ key: 'a', outcome: 'lost' }] });
    expect(gens()).toEqual([writeGenerationName(1)]);
    const newer = committed(commitWrites(mk(NOW), [remove('a', 101)]));
    expect(newer.gen).toBe(2);
    expect(stateOf(mk(NOW)).state.writes).toEqual([remove('a', 101)]);
  });

  it('the order of arrival does not change the stored state', () => {
    const a = setup();
    const b = setup();
    const ws = [put('k', 10, 'x'), remove('k', 10, 'y'), put('k', 11, 'z'), put('j', 5)];
    for (const w of ws) commitWrites(a.mk(NOW), [w]);
    for (const w of [...ws].reverse()) commitWrites(b.mk(NOW), [w]);
    expect(stateOf(a.mk(NOW)).state).toEqual(stateOf(b.mk(NOW)).state);
  });

  it('collects old generations (keeps three) and a stale temp, never a young one', () => {
    const { mk, gens, fs, path, clock } = setup();
    fs.seed(path('write-store.tmp.stale'), 'x');
    fs.setMtime(path('write-store.tmp.stale'), clock.ms - 11 * 60 * 1000);
    fs.seed(path('write-store.tmp.young'), 'x');
    for (let i = 0; i < 5; i++) committed(commitWrites(mk(NOW), [put(`k${i}`, 100 + i)]));
    expect(gens()).toEqual([writeGenerationName(3), writeGenerationName(4), writeGenerationName(5)]);
    expect(fs.exists(path('write-store.tmp.stale'))).toBe(false);
    expect(fs.exists(path('write-store.tmp.young'))).toBe(true);
    expect(collectWriteGarbage(mk(NOW)).deletedGenerations).toEqual([]);
  });
});

describe('crash between the steps', () => {
  it('a crash before the link leaves the previous state and an invisible temp; the next commit works', () => {
    const { mk, fs, gens, temps } = setup();
    committed(commitWrites(mk(NOW), [put('a', 100)]));
    fs.before('link', () => {
      throw new SimulatedCrash('before the link');
    });
    expect(() => commitWrites(mk(NOW), [put('b', 101)])).toThrow(SimulatedCrash);
    expect(gens()).toEqual([writeGenerationName(1)]);
    expect(temps()).toHaveLength(1);
    expect(stateOf(mk(NOW)).state.writes.map((w) => w.key)).toEqual(['a']);
    committed(commitWrites(mk(NOW), [put('b', 101)]));
    expect(stateOf(mk(NOW)).state.writes.map((w) => w.key)).toEqual(['a', 'b']);
  });

  it('a crash after the link but before the mirror: the new generation is in force, the mirror lags, the next commit catches it up', () => {
    const { mk, fs, mirror } = setup();
    committed(commitWrites(mk(NOW), [put('a', 100)]));
    fs.before('writeFileAtomic', () => {
      throw new SimulatedCrash('before the mirror');
    });
    expect(() => commitWrites(mk(NOW), [put('b', 101)])).toThrow(SimulatedCrash);
    expect(mirror().gen).toBe(1);
    expect(stateOf(mk(NOW))).toMatchObject({ kind: 'ok', gen: 2 });
    committed(commitWrites(mk(NOW), [put('c', 102)]));
    expect(mirror().gen).toBe(3);
  });

  it('a failed mirror write is a loud warning, never a failed commit', () => {
    const { mk, fs } = setup();
    fs.fail('writeFileAtomic', 'EIO', { times: 1 });
    const r = committed(commitWrites(mk(NOW), [put('a', 100)]));
    expect(r.mirror.ok).toBe(false);
    expect(r.warnings.join('\n')).toMatch(/mirror|EIO/);
    expect(stateOf(mk(NOW)).gen).toBe(1);
  });

  it('POSIX: a power cut after a commit keeps it (the directory was synced)', () => {
    const { mk, fs } = setup({ platform: 'posix' });
    const r = committed(commitWrites(mk(NOW), [put('a', 100)]));
    expect(r.dirSync).toBe('synced');
    fs.crash();
    expect(stateOf(mk(NOW)).state.writes).toHaveLength(1);
  });

  it('Windows residual: a power cut loses the unsynced entry, and the mirror turns it into a loud refusal naming the file', () => {
    const { mk, fs, dir } = setup({ platform: 'win32' });
    const r = committed(commitWrites(mk(NOW), [put('a', 100)]));
    expect(r.dirSync).toBe('skipped');
    fs.crash();
    const line = readWriteStore(mk(NOW));
    expect(line).toMatchObject({ kind: 'refused', code: 'store-missing' });
    if (line.kind === 'refused') {
      expect(line.message).toContain(`${dir}/${writeGenerationName(1)}`);
      expect(line.message).toContain(`${dir}/${WRITE_STORE_MIRROR_NAME}`);
      expect(line.message).toMatch(/every command is refused/);
    }
  });

  it('a lost temp (a sweep) between the write and the link restarts the commit', () => {
    const { mk, fs } = setup();
    fs.before('link', (p) => {
      // The temp of this commit is removed by a sweeper just before the link.
      fs.remove(fs.names('/cfg').filter((n) => n.startsWith('write-store.tmp.')).map((n) => `/cfg/${n}`)[0] ?? p);
    });
    const r = committed(commitWrites(mk(NOW), [put('a', 100)]));
    expect(r.gen).toBe(1);
  });
});

describe('unverifiable store: refuse everything, loudly', () => {
  const seedGen = (gen: number, text: string) => (s: ReturnType<typeof setup>) => s.fs.seed(s.path(writeGenerationName(gen)), text);
  const cases: Array<[string, (s: ReturnType<typeof setup>) => void, RegExp]> = [
    ['not JSON', seedGen(1, '{oops'), /not valid JSON/],
    ['not an object', seedGen(1, '[]'), /not a write store generation/],
    ['a newer schema', seedGen(1, JSON.stringify({ schema: 2, gen: 1, maxAt: 0, writes: [] })), /newer build/],
    ['schema missing', seedGen(1, JSON.stringify({ gen: 1, maxAt: 0, writes: [] })), /schema/],
    ['file name and gen disagree', seedGen(2, JSON.stringify({ schema: 1, gen: 1, maxAt: 0, writes: [] })), /named generation 2/],
    ['no list of writes', seedGen(1, JSON.stringify({ schema: 1, gen: 1, maxAt: 0 })), /no list of writes/],
    ['a write that does not decode', seedGen(1, JSON.stringify({ schema: 1, gen: 1, maxAt: 0, writes: [{ nope: 1 }] })), /entry 0: not a write/],
    ['a write whose signature fails', seedGen(1, JSON.stringify({ schema: 1, gen: 1, maxAt: 5, writes: [{ ...put('a', 5), wid: 'forged' }] })), /signature does not verify/],
    ['a key held twice', seedGen(1, JSON.stringify({ schema: 1, gen: 1, maxAt: 5, writes: [put('a', 5), put('a', 6)] })), /twice/],
  ];

  for (const [name, seed, message] of cases) {
    it(`${name}: reads refuse with the path and the fix, commits refuse and write nothing`, () => {
      const s = setup();
      seed(s);
      const line = readWriteStore(s.mk(NOW));
      expect(line).toMatchObject({ kind: 'refused', code: 'store-damaged' });
      if (line.kind !== 'refused') {
        return;
      }
      expect(line.message).toMatch(message);
      expect(line.message).toContain('/cfg/write-store.');
      expect(line.message).toMatch(/every command is refused/);
      expect(line.message).toMatch(/restore|update this build/);
      const before = s.fs.names(s.dir).sort();
      const r = commitWrites(s.mk(NOW), [put('a', NOW)]);
      expect(r).toMatchObject({ status: 'refused', code: 'store-damaged' });
      expect(s.fs.names(s.dir).filter((n) => !n.startsWith('policy-store.probe')).sort()).toEqual(before);
    });
  }

  it('the newest generation never falls back to a lower valid one', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW), [remove('a', 100)]));
    s.fs.seed(s.path(writeGenerationName(2)), '{oops');
    expect(readWriteStore(s.mk(NOW))).toMatchObject({ kind: 'refused', code: 'store-damaged' });
  });

  it('a file above the byte limit is refused without being parsed', () => {
    const s = setup({ caps: { bytes: 200 } });
    s.fs.seed(s.path(writeGenerationName(1)), `{"schema":1,"gen":1,"maxAt":0,"writes":[],"pad":"${'x'.repeat(300)}"}`);
    const line = readWriteStore(s.mk(NOW));
    expect(line).toMatchObject({ kind: 'refused', code: 'store-damaged' });
    if (line.kind === 'refused') {
      expect(line.message).toMatch(/above the 200 byte limit/);
    }
  });

  it('a corrupt mirror is a warning on read (the store alone is the floor) and a loud non-fatal warning on commit', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW), [put('a', 100)]));
    s.fs.seed(s.path(WRITE_STORE_MIRROR_NAME), '{broken');
    const line = stateOf(s.mk(NOW));
    expect(line.warnings.join('\n')).toMatch(/corrupt or invalid/);
    const r = committed(commitWrites(s.mk(NOW), [put('b', 101)]));
    expect(r.mirror.ok).toBe(false);
    expect(s.fs.read(s.path(WRITE_STORE_MIRROR_NAME))).toBe('{broken');
  });

  it('an I/O failure on the listing is a refusal naming the directory, not a crash', () => {
    const s = setup();
    s.fs.fail('list', 'EIO', { times: 1 });
    const line = readWriteStore(s.mk(NOW));
    expect(line).toMatchObject({ kind: 'refused', code: 'store-io' });
    if (line.kind === 'refused') {
      expect(line.message).toContain('/cfg');
    }
  });
});

describe('byte cap', () => {
  it('refuses with store-full when the commit would grow past the cap, writes nothing, and names the numbers and the fix', () => {
    const s = setup({ caps: { bytes: 400 } });
    committed(commitWrites(s.mk(NOW), [put('a', NOW, 'w1', 'x'.repeat(100))]));
    const before = s.gens();
    const r = commitWrites(s.mk(NOW), [put('b', NOW, 'w1', 'y'.repeat(400))]);
    expect(r).toMatchObject({ status: 'refused', code: 'store-full' });
    if (r.status !== 'refused') {
      return;
    }
    expect(r.message).toMatch(/limit 400/);
    expect(r.message).toContain('/cfg');
    expect(r.message).toMatch(/ask the admin|wait/);
    expect(r.message).toMatch(/not acknowledged/);
    expect(s.gens()).toEqual(before);
    expect(stateOf(s.mk(NOW)).state.writes.map((w) => w.key)).toEqual(['a']);
  });

  it('a batch is all or nothing', () => {
    const s = setup({ caps: { bytes: 400 } });
    const r = commitWrites(s.mk(NOW), [put('small', NOW), put('big', NOW, 'w1', 'z'.repeat(500))]);
    expect(r).toMatchObject({ status: 'refused', code: 'store-full' });
    expect(readWriteStore(s.mk(NOW)).kind).toBe('fresh');
  });

  it('a commit that does not grow the file is never refused (a replacement at the cap, a remove): the store cannot lock itself', () => {
    const s = setup({ caps: { bytes: 330 } });
    committed(commitWrites(s.mk(NOW), [put('a', 100, 'w1', 'p'.repeat(100))]));
    const bytes = stateOf(s.mk(NOW)).bytes;
    expect(bytes).toBeLessThanOrEqual(330);
    // Same size replacement at the cap.
    committed(commitWrites(s.mk(NOW), [put('a', 101, 'w1', 'q'.repeat(100))]));
    // A remove is smaller than the put it replaces.
    committed(commitWrites(s.mk(NOW), [remove('a', 102)]));
  });

  it('warns from 75 % with the figures, below that stays silent', () => {
    const s = setup({ caps: { bytes: 1000 } });
    const quiet = committed(commitWrites(s.mk(NOW), [put('a', NOW, 'w1', 'x'.repeat(100))]));
    expect(quiet.warnings).toEqual([]);
    const loud = committed(commitWrites(s.mk(NOW), [put('b', NOW, 'w1', 'x'.repeat(560))]));
    expect(loud.bytes).toBeGreaterThanOrEqual(750);
    expect(loud.warnings.join('\n')).toMatch(/\[warn\] the write store holds \d+ of 1000 bytes/);
    expect(stateOf(s.mk(NOW)).warnings.join('\n')).toMatch(/of 1000 bytes/);
  });

  it('measures bytes, not characters', () => {
    const s = setup({ caps: { bytes: 330 } });
    // 100 three-byte characters: 300 bytes of payload in 100 characters.
    const r = commitWrites(s.mk(NOW), [put('a', NOW, 'w1', '\u20ac'.repeat(100))]);
    expect(r).toMatchObject({ status: 'refused', code: 'store-full' });
  });
});

describe('key cap', () => {
  it('refuses a new key past the cap, accepts a write to a held key and a remove of a held key', () => {
    const s = setup({ caps: { keys: 3 } });
    committed(commitWrites(s.mk(NOW), [put('a', 1), put('b', 1), put('c', 1)]));
    const r = commitWrites(s.mk(NOW), [put('d', 2)]);
    expect(r).toMatchObject({ status: 'refused', code: 'store-full' });
    if (r.status === 'refused') {
      expect(r.message).toMatch(/number of keys 4 \(limit 3, now 3\)/);
    }
    committed(commitWrites(s.mk(NOW), [put('a', 2)]));
    committed(commitWrites(s.mk(NOW), [remove('b', 2)]));
    expect(stateOf(s.mk(NOW)).keys).toBe(3);
  });

  it('warns from 75 % of the key cap', () => {
    const s = setup({ caps: { keys: 4 } });
    const r = committed(commitWrites(s.mk(NOW), [put('a', 1), put('b', 1), put('c', 1)]));
    expect(r.warnings.join('\n')).toMatch(/3 of 4 keys/);
  });

  it('an expired tombstone frees its key for a new one', () => {
    const s = setup({ caps: { keys: 2 } });
    const later = NOW + R + 10;
    committed(commitWrites(s.mk(later), [remove('a', NOW), put('b', later)]));
    // Merged (a remove always is) then dropped at once: only b remains.
    expect(stateOf(s.mk(later)).keys).toBe(1);
    committed(commitWrites(s.mk(later), [put('c', later)]));
  });
});

describe('time drop at exactly R', () => {
  it('a tombstone of age R is kept, of age R + 1 s is dropped by the next commit', () => {
    const s = setup();
    committed(commitWrites(s.mk(1000), [remove('a', 1000), put('b', 1000)]));
    expect(commitWrites(s.mk(1000 + R), [])).toMatchObject({ status: 'unchanged' });
    expect(stateOf(s.mk(1000 + R)).state.writes.map((w) => w.key)).toEqual(['a', 'b']);
    const r = committed(commitWrites(s.mk(1000 + R + 1), []));
    expect(r.dropped).toEqual(['a']);
    expect(stateOf(s.mk(1000 + R + 1)).state.writes.map((w) => w.key)).toEqual(['b']);
  });

  it('pruneWrites commits the drop alone and is idempotent', () => {
    const s = setup();
    committed(commitWrites(s.mk(1000), [remove('a', 1000)]));
    expect(committed(pruneWrites(s.mk(1000 + R + 1))).dropped).toEqual(['a']);
    expect(pruneWrites(s.mk(1000 + R + 1))).toMatchObject({ status: 'unchanged' });
  });

  it('the winning puts are never forgotten, however old', () => {
    const s = setup();
    committed(commitWrites(s.mk(1000), [put('a', 1000)]));
    expect(pruneWrites(s.mk(1000 + 10 * R))).toMatchObject({ status: 'unchanged' });
    expect(stateOf(s.mk(1000 + 10 * R)).state.writes).toHaveLength(1);
  });

  it('a put of age R is admitted, of age R + 1 s is older-than-horizon and changes nothing', () => {
    const s = setup();
    const now = NOW + R;
    const ok = committed(commitWrites(s.mk(now), [put('a', now - R)]));
    expect(ok.outcomes[0]?.outcome).toBe('won');
    const old = commitWrites(s.mk(now), [put('b', now - R - 1)]);
    expect(old).toMatchObject({ status: 'unchanged', outcomes: [{ key: 'b', outcome: 'older-than-horizon' }] });
  });

  it('an aged remove still beats the older put it replaces, then the key is gone (no resurrection, no leftover)', () => {
    const s = setup();
    committed(commitWrites(s.mk(1000), [put('a', 900)]));
    const r = committed(commitWrites(s.mk(1000 + R + 1), [remove('a', 950)]));
    expect(r.outcomes[0]?.outcome).toBe('won');
    expect(r.dropped).toEqual(['a']);
    expect(stateOf(s.mk(1000 + R + 1)).state.writes).toEqual([]);
  });

  it('keepTombstone keeps a remove past R (the legacy base still lists the key) and releases it later', () => {
    const s = setup();
    committed(commitWrites(s.mk(1000), [remove('a', 1000)]));
    expect(pruneWrites(s.mk(1000 + R + 5), { keepTombstone: (w) => w.key === 'a' })).toMatchObject({ status: 'unchanged' });
    expect(committed(pruneWrites(s.mk(1000 + R + 5))).dropped).toEqual(['a']);
  });

  it('maxAt is not lowered by a drop (the rollback floor outlives the tombstone)', () => {
    const s = setup();
    committed(commitWrites(s.mk(1000), [remove('a', 1000)]));
    committed(pruneWrites(s.mk(1000 + R + 1)));
    expect(stateOf(s.mk(1000 + R + 1)).state).toEqual({ writes: [], maxAt: 1000 });
  });

  it('mergeWrites is pure: the held map is not modified and a repeat gives the same result', () => {
    const held = new Map([['a', put('a', 5)]]);
    const a = mergeWrites(held, [remove('a', 6)], 10, codec);
    expect([...held.values()]).toEqual([put('a', 5)]);
    expect(mergeWrites(a.writes, [remove('a', 6)], 10, codec)).toMatchObject({ changed: false, outcomes: [{ outcome: 'duplicate' }] });
  });
});

describe('rollback and restore: what is detected and what is not', () => {
  it('detects a deleted newest generation (mirror gen above the store)', () => {
    const s = setup();
    for (let i = 0; i < 3; i++) committed(commitWrites(s.mk(NOW), [put(`k${i}`, 100 + i)]));
    s.fs.remove(s.path(writeGenerationName(3)));
    const line = readWriteStore(s.mk(NOW));
    expect(line).toMatchObject({ kind: 'refused', code: 'store-rolled-back' });
    if (line.kind === 'refused') {
      expect(line.message).toMatch(/generation 2 .* already committed generation 3/);
      expect(line.message).toContain('/cfg/write-state.json');
    }
    expect(commitWrites(s.mk(NOW), [put('z', NOW)])).toMatchObject({ status: 'refused', code: 'store-rolled-back' });
  });

  it('detects the store directory restored to an older snapshot while the mirror stayed', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW), [put('a', 100)]));
    const snapshot = s.fs.read(s.path(writeGenerationName(1)));
    committed(commitWrites(s.mk(NOW), [remove('a', 200)]));
    s.fs.remove(s.path(writeGenerationName(2)));
    s.fs.seed(s.path(writeGenerationName(1)), snapshot);
    expect(readWriteStore(s.mk(NOW))).toMatchObject({ kind: 'refused', code: 'store-rolled-back' });
  });

  it('detects older content under the same generation number by the highest timestamp', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW), [put('a', 100)]));
    s.fs.seed(s.path(WRITE_STORE_MIRROR_NAME), JSON.stringify({ v: 1, gen: 1, maxAt: 500 }));
    const line = readWriteStore(s.mk(NOW));
    expect(line).toMatchObject({ kind: 'refused', code: 'store-rolled-back' });
    if (line.kind === 'refused') {
      expect(line.message).toMatch(/older copy was restored/);
    }
  });

  it('detects content edited in place under the same generation (digest of the mirror)', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW), [remove('a', 100)]));
    // A valid file of the same generation and a higher maxAt, but not what this machine committed: the tombstone is gone.
    s.fs.seed(s.path(writeGenerationName(1)), `${JSON.stringify({ schema: 1, gen: 1, maxAt: 100, writes: [] })}\n`);
    const line = readWriteStore(s.mk(NOW));
    expect(line).toMatchObject({ kind: 'refused', code: 'store-damaged' });
    if (line.kind === 'refused') {
      expect(line.message).toMatch(/differs from what this machine committed/);
    }
  });

  it('CANNOT detect a restore of the store AND the mirror together (one backup of the folder): documented limit', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW), [put('a', 100)]));
    const store1 = s.fs.read(s.path(writeGenerationName(1)));
    const mirror1 = s.fs.read(s.path(WRITE_STORE_MIRROR_NAME));
    committed(commitWrites(s.mk(NOW), [remove('a', 200)]));
    s.fs.remove(s.path(writeGenerationName(2)));
    s.fs.remove(s.path(writeGenerationName(1)));
    s.fs.seed(s.path(writeGenerationName(1)), store1);
    s.fs.seed(s.path(WRITE_STORE_MIRROR_NAME), mirror1);
    const line = readWriteStore(s.mk(NOW));
    // The remove at 200 is lost and nothing says so: the key is allowed again.
    expect(line.kind).toBe('ok');
    expect(stateOf(s.mk(NOW)).state.writes).toEqual([put('a', 100)]);
  });

  it('CANNOT detect the loss of a tombstone when the mirror lags behind a restored newer-looking store (mirror write failed earlier)', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW), [put('a', 100)]));
    s.fs.fail('writeFileAtomic', 'EIO', { times: 1 });
    committed(commitWrites(s.mk(NOW), [remove('a', 200)]));
    // The mirror still says generation 1; deleting generation 2 now looks like an ordinary lag.
    s.fs.remove(s.path(writeGenerationName(2)));
    expect(readWriteStore(s.mk(NOW)).kind).toBe('ok');
  });

  it('the mirror is a max, not a compare-and-set: a frozen writer can leave it LOWER (known), which only weakens detection and the next commit repairs it', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW), [put('a', 100)]));
    // The frozen writer computed generation 2 before the others went on, and writes its mirror last.
    s.fs.before('writeFileAtomic', () => {
      committed(commitWrites(s.mk(NOW, 'b'), [put('a', 300)]));
      committed(commitWrites(s.mk(NOW, 'b'), [put('a', 400)]));
    });
    const frozen = commitWrites(s.mk(NOW, 'a'), [put('z', 150)]);
    expect(frozen.status).toBe('committed');
    // The frozen writer read the mirror before the others went on and wrote its stale max after them.
    expect(s.mirror().gen).toBe(2);
    expect(readWriteStore(s.mk(NOW))).toMatchObject({ kind: 'ok', gen: 4 });
    committed(commitWrites(s.mk(NOW), [put('y', 500)]));
    expect(s.mirror()).toMatchObject({ gen: 5, maxAt: 500 });
  });
});

describe('concurrent writers', () => {
  it('a writer that loses the link race recomputes on the new top and both writes survive', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW, 'a'), [put('base', 1)]));
    let other: ReturnType<typeof commitWrites> | undefined;
    s.fs.before('link', () => {
      other = commitWrites(s.mk(NOW, 'b'), [put('theirs', 2)]);
    });
    const mine = committed(commitWrites(s.mk(NOW, 'a'), [put('mine', 3)]));
    expect(other?.status).toBe('committed');
    expect(mine.gen).toBe(3);
    expect(stateOf(s.mk(NOW)).state.writes.map((w) => w.key)).toEqual(['base', 'mine', 'theirs']);
  });

  it('the same write sent by two writers is committed once (the second recompute finds it and writes nothing)', () => {
    const s = setup();
    // Not the probe's link of the fresh directory: the link of generation 1.
    s.fs.before('link', () => {
      committed(commitWrites(s.mk(NOW, 'b'), [put('a', 5)]));
    }, (p) => p.endsWith(writeGenerationName(1)));
    const r = commitWrites(s.mk(NOW, 'a'), [put('a', 5)]);
    expect(r).toMatchObject({ status: 'unchanged', outcomes: [{ outcome: 'duplicate' }] });
    expect(s.gens()).toEqual([writeGenerationName(1)]);
  });

  it('a writer that keeps losing is refused cleanly with store-busy, nothing half written, its temps removed', () => {
    const s = setup();
    s.fs.fail('link', 'EEXIST', { times: 5, match: (p) => p.includes('write-store.') });
    let error: unknown;
    try {
      commitWrites(s.mk(NOW), [put('a', 5)]);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(StoreError);
    expect((error as StoreError).code).toBe('store-busy');
    expect((error as Error).message).toMatch(/5 commits in a row.*\/cfg.*run the command again/s);
    expect(s.gens()).toEqual([]);
    expect(s.temps()).toEqual([]);
  });

  it('an orphan below a higher generation is never acknowledged: the commit recomputes', () => {
    const s = setup();
    committed(commitWrites(s.mk(NOW, 'a'), [put('base', 1)]));
    // Another writer publishes generation 3 after my link of generation 2 and before my read-back listing.
    s.fs.before('list', () => {
      s.fs.seed(s.path(writeGenerationName(3)), `${JSON.stringify({ schema: 1, gen: 3, maxAt: 1, writes: [put('base', 1)] })}\n`);
    }, () => s.fs.exists(s.path(writeGenerationName(2))));
    const r = committed(commitWrites(s.mk(NOW, 'a'), [put('mine', 2)]));
    expect(r.gen).toBe(4);
  });

  it('a transient access-denied (scanner) on the temp write is retried with back-off', () => {
    const s = setup();
    s.fs.fail('createFileSynced', 'EBUSY', { times: 2, match: (p) => p.includes('write-store.tmp.') });
    const ctx = s.mk(NOW);
    committed(commitWrites(ctx, [put('a', 1)]));
    expect((ctx.env as ReturnType<typeof fakeEnv>).sleeps).toEqual([20, 40]);
  });

  it('a file system without hard links is refused loudly before anything is written', () => {
    const s = setup();
    s.fs.hardLinks = false;
    expect(() => commitWrites(s.mk(NOW), [put('a', 1)])).toThrow(/cannot create hard links.*\/cfg/s);
    expect(s.gens()).toEqual([]);
  });
});

describe('Windows paths', () => {
  const dir = 'C:/Users/John Doe/AppData/Roaming/machine';

  it('a drive-letter folder with a space round-trips on a win32 fake and the messages carry the full path', () => {
    const s = setup({ dir, platform: 'win32' });
    committed(commitWrites(s.mk(NOW), [put('a', 100), remove('b', 100)]));
    expect(stateOf(s.mk(NOW)).state.writes.map((w) => w.key)).toEqual(['a', 'b']);
    s.fs.seed(`${dir}/${writeGenerationName(2)}`, '{oops');
    const line = readWriteStore(s.mk(NOW));
    expect(line).toMatchObject({ kind: 'refused', code: 'store-damaged' });
    if (line.kind === 'refused') {
      expect(line.message).toContain(`${dir}/${writeGenerationName(2)}`);
    }
  });

  it('on the REAL file system (hard links, atomic rename, backslash paths on Windows) a commit, a reload and a collection work', () => {
    const base = mkdtempSync(join(tmpdir(), 'write store test '));
    dirs.push(base);
    const real = join(base, 'config dir');
    const ctx: WriteStoreCtx<W> = { fs: createNodeStoreFs(), env: createNodeStoreEnv(), dir: real, codec, now: NOW };
    for (let i = 0; i < 5; i++) committed(commitWrites(ctx, [put(`k${i}`, NOW - 100 + i), remove('gone', NOW - 50)]));
    const line = readWriteStore(ctx);
    expect(line).toMatchObject({ kind: 'ok', gen: 5, keys: 6 });
    expect(ctx.fs.list(real).filter((n) => /^write-store\.\d{10}\.json$/.test(n)).sort()).toEqual([writeGenerationName(3), writeGenerationName(4), writeGenerationName(5)]);
    expect(ctx.fs.list(real).filter((n) => n.startsWith('write-store.tmp.'))).toEqual([]);
    expect(commitWrites(ctx, [put('k0', NOW - 100)])).toMatchObject({ status: 'unchanged' });
  });
});
