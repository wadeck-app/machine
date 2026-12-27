import { describe, expect, it } from 'vitest';
import {
  GENERATION_PATTERN,
  PROBE_PREFIX,
  StoreError,
  TEMP_MAX_AGE_MS,
  TEMP_PREFIX,
  assessStore,
  collectGarbage,
  commitGeneration,
  generationName,
  loadNewestGeneration,
  probeHardLinks,
  readMirror,
  writeMirrorMax,
  type CommitOptions,
  type CommitPlan,
  type CommitResult,
  type StoreErrorCode,
} from './policyGenerations.js';
import { FakeStoreFs, SimulatedCrash, fakeEnv, type FakeEnv } from './storeFsFake.js';
import { getErrorMessage } from './errors.js';

const DIR = '/cfg';
const MIRROR = '/cfg/policy-state.json';
const OPTS: CommitOptions = { dir: DIR, mirrorFile: MIRROR };
const path = (gen: number): string => `${DIR}/${generationName(gen)}`;

function setup(platform: 'posix' | 'win32' = 'posix') {
  const clock = { ms: 10_000_000 };
  const fs = new FakeStoreFs(() => clock.ms, platform);
  return { fs, clock, env: fakeEnv('a', clock) };
}

/** An idempotent writer: appends `token` to `items` unless it is already there (the contract of `compute`). */
function addItem(fs: FakeStoreFs, env: FakeEnv, token: string, options: CommitOptions = OPTS): CommitResult<string> {
  return commitGeneration(fs, env, options, (cur): CommitPlan<string> => {
    if (cur.state === 'damaged') {
      throw new Error(`damaged: ${cur.message}`);
    }
    const items = cur.state === 'ok' ? (cur.record.items as string[]) : [];
    if (items.includes(token)) {
      return { abort: 'already' };
    }
    const n = items.length + 1;
    return { write: { version: n, highestSeen: n, items: [...items, token] }, result: 'new' };
  });
}
const items = (fs: FakeStoreFs, gen: number): string[] => (JSON.parse(fs.read(path(gen))) as { items: string[] }).items;
const record = (gen: number, its: string[], version = its.length): string => `${JSON.stringify({ schema: 1, gen, version, highestSeen: version, items: its })}\n`;
const thrown = (fn: () => unknown): StoreError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StoreError) {
      return e;
    }
    throw e;
  }
  throw new Error('expected a StoreError, nothing was thrown');
};
const code = (fn: () => unknown): StoreErrorCode => thrown(fn).code;
const highest = (fs: FakeStoreFs): number => Math.max(0, ...fs.names(DIR).map((n) => GENERATION_PATTERN.exec(n)).filter((m) => m !== null).map((m) => Number((m as RegExpExecArray)[1])));

describe('loader', () => {
  it('matches only the exact generation name pattern and takes the highest', () => {
    const { fs, env } = setup();
    fs.seed(path(2), record(2, ['a', 'b']));
    fs.seed(path(10), record(10, ['z']));
    for (const name of ['policy-store.reset.json', 'policy-store.archived-2026-12-24.json', `${TEMP_PREFIX}1.2`, `${PROBE_PREFIX}x.a`, 'policy-store.999999999.json', 'policy-store.00000000011.json', 'policy-store.0000000099.json.bak', 'xpolicy-store.0000000099.json']) {
      fs.seed(`${DIR}/${name}`, 'garbage');
    }
    const loaded = loadNewestGeneration(fs, env, DIR);
    expect(loaded).toMatchObject({ state: 'ok', gen: 10 });
    expect(GENERATION_PATTERN.test(generationName(7))).toBe(true);
  });

  it('is none for an empty or missing directory, never an error', () => {
    const { fs, env } = setup();
    expect(loadNewestGeneration(fs, env, DIR)).toEqual({ state: 'none', highestGen: 0 });
  });

  it('never falls back to a lower generation: an unreadable highest is damaged with the digest of its bytes', () => {
    const { fs, env } = setup();
    fs.seed(path(1), record(1, ['a']));
    fs.seed(path(2), '{ not json');
    const loaded = loadNewestGeneration(fs, env, DIR);
    expect(loaded).toMatchObject({ state: 'damaged', gen: 2, cause: 'unparseable', highestGen: 2 });
    expect((loaded as { fileDigest: string }).fileDigest).toMatch(/^[0-9a-f]{64}$/);
    expect((loaded as { message: string }).message).toContain(path(2));
  });

  it.each([
    ['name and content disagree', JSON.stringify({ schema: 1, gen: 9, version: 1, highestSeen: 1 }), 'bad-shape'],
    ['version missing', JSON.stringify({ schema: 1, gen: 1, highestSeen: 1 }), 'bad-shape'],
    ['not an object', '[1]', 'bad-shape'],
    ['schema 0', JSON.stringify({ schema: 0, gen: 1, version: 1, highestSeen: 1 }), 'bad-shape'],
    ['newer schema', JSON.stringify({ schema: 2, gen: 1, version: 1, highestSeen: 1 }), 'newer-schema'],
  ])('is damaged: %s', (_why, text, cause) => {
    const { fs, env } = setup();
    fs.seed(path(1), text);
    const loaded = loadNewestGeneration(fs, env, DIR);
    expect(loaded).toMatchObject({ state: 'damaged', cause });
    if (cause === 'newer-schema') {
      expect((loaded as { message: string }).message).toContain('update this build');
    }
  });

  it('GC RACING A LOADER: the file vanishes between the listing and the open, the loader lists again and finds the new top (never store-missing)', () => {
    const { fs, env, clock } = setup();
    for (const t of ['a', 'b', 'c']) addItem(fs, env, t);
    const other = fakeEnv('b', clock);
    fs.before(
      'readFile',
      () => {
        addItem(fs, other, 'd');
        addItem(fs, other, 'e');
        addItem(fs, other, 'f');
        collectGarbage(fs, other, DIR);
      },
      (p) => p === path(3),
    );
    const loaded = loadNewestGeneration(fs, env, DIR);
    expect(loaded).toMatchObject({ state: 'ok', gen: 6 });
    // The file the loader was about to open is gone: it listed again instead of answering none or damaged.
    expect(fs.exists(path(3))).toBe(false);
  });

  it('a top file that keeps answering ENOENT is store-busy after 5 listings, never none', () => {
    const { fs, env } = setup();
    fs.seed(path(1), record(1, ['a']));
    fs.fail('readFile', 'ENOENT', { times: 50, match: (p) => p === path(1) });
    const e = thrown(() => loadNewestGeneration(fs, env, DIR));
    expect(e.code).toBe('store-busy');
    expect(getErrorMessage(e)).toContain('run the command again');
    expect(fs.calls.filter((c) => c.startsWith('list ')).length).toBe(5);
  });

  it('retries the access-denied family when reading, then names file and code', () => {
    const { fs, env } = setup();
    fs.seed(path(1), record(1, ['a']));
    fs.fail('readFile', 'EBUSY', { times: 2, match: (p) => p === path(1) });
    expect(loadNewestGeneration(fs, env, DIR)).toMatchObject({ state: 'ok' });
    expect(env.sleeps).toEqual([20, 40]);
    fs.fail('readFile', 'EACCES', { times: 50, match: (p) => p === path(1) });
    const e = thrown(() => loadNewestGeneration(fs, env, DIR));
    expect(e).toMatchObject({ code: 'store-transient' });
    expect(getErrorMessage(e)).toContain('EACCES');
    expect(getErrorMessage(e)).toContain(path(1));
  });
});

describe('commitGeneration', () => {
  it('publishes generation 1 by hard link: temp removed, directory synced BEFORE the read-back, mirror written after', () => {
    const { fs, env } = setup();
    const r = addItem(fs, env, 'a');
    expect(r).toMatchObject({ status: 'committed', gen: 1, dirSync: 'synced', attempts: 1, result: 'new' });
    expect(items(fs, 1)).toEqual(['a']);
    expect(fs.names(DIR).filter((n) => n.startsWith(TEMP_PREFIX))).toEqual([]);
    expect(fs.nlink(path(1))).toBe(1);
    expect(JSON.parse(fs.read(MIRROR))).toEqual({ v: 1, version: 1, highestSeen: 1, gen: 1 });
    const order = fs.calls.map((c) => c.split(' ')[0]);
    const link = order.lastIndexOf('link');
    const sync = order.indexOf('syncDir', link);
    const readBack = order.indexOf('readFile', link);
    const mirror = order.indexOf('writeFileAtomic');
    expect(link).toBeLessThan(sync);
    expect(sync).toBeLessThan(readBack);
    expect(readBack).toBeLessThan(mirror);
  });

  it('the temp name carries the unique part of the writer (two processes with one pid never share a temp)', () => {
    const { fs, env, clock } = setup();
    const other = fakeEnv('zz', clock);
    addItem(fs, env, 'a');
    addItem(fs, other, 'b');
    const temps = fs.calls.filter((c) => c.startsWith('createFileSynced') && c.includes(TEMP_PREFIX)).map((c) => c.split(' ')[1]);
    expect(temps.some((t) => t?.includes(`${TEMP_PREFIX}a`))).toBe(true);
    expect(temps.some((t) => t?.includes(`${TEMP_PREFIX}zz`))).toBe(true);
    expect(new Set(temps).size).toBe(temps.length);
  });

  it('is idempotent through compute: a change already contained aborts and writes nothing', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    const r = addItem(fs, env, 'a');
    expect(r).toMatchObject({ status: 'aborted', result: 'already' });
    expect(highest(fs)).toBe(1);
  });

  it('TWO WRITERS RACING THE SAME gen+1: exactly one wins, the loser gets EEXIST, recomputes on the winner, nothing is overwritten', () => {
    const { fs, env, clock } = setup();
    const b = fakeEnv('b', clock);
    addItem(fs, env, 'x');
    fs.before('link', () => void addItem(fs, b, 'from-b'), (p) => p === path(2));
    const r = addItem(fs, env, 'from-a');
    expect(r).toMatchObject({ status: 'committed', gen: 3, attempts: 2 });
    expect(items(fs, 2)).toEqual(['x', 'from-b']);
    expect(items(fs, 3)).toEqual(['x', 'from-b', 'from-a']);
    expect(fs.names(DIR).filter((n) => n.startsWith(TEMP_PREFIX))).toEqual([]);
  });

  it('a second link to a published name fails with EEXIST and leaves the content unchanged', () => {
    const { fs } = setup();
    fs.seed(path(1), record(1, ['a']));
    fs.createFileSynced(`${DIR}/t`, 'other');
    expect(() => fs.link(`${DIR}/t`, path(1))).toThrow(/EEXIST/);
    expect(items(fs, 1)).toEqual(['a']);
  });

  it('CRASH BETWEEN TEMP WRITE AND LINK: no partial generation is visible, the loader still sees the previous one, the retry succeeds', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.before('link', () => {
      throw new SimulatedCrash('before link');
    }, (p) => p === path(2));
    expect(() => addItem(fs, env, 'b')).toThrow(SimulatedCrash);
    expect(fs.names(DIR).some((n) => n.startsWith(TEMP_PREFIX))).toBe(true);
    expect(fs.exists(path(2))).toBe(false);
    fs.crash();
    expect(loadNewestGeneration(fs, env, DIR)).toMatchObject({ state: 'ok', gen: 1 });
    expect(addItem(fs, env, 'b')).toMatchObject({ status: 'committed', gen: 2 });
  });

  it('CRASH BEFORE THE DIRECTORY SYNC (POSIX): the unsynced entry is gone after the power cut, nothing was acknowledged, the retry commits it again', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.before('syncDir', () => {
      throw new SimulatedCrash('before syncDir');
    });
    expect(() => addItem(fs, env, 'b')).toThrow(SimulatedCrash);
    expect(fs.exists(path(2))).toBe(true);
    fs.crash();
    expect(fs.exists(path(2))).toBe(false);
    expect(loadNewestGeneration(fs, env, DIR)).toMatchObject({ gen: 1 });
    expect(assessStore(loadNewestGeneration(fs, env, DIR), readMirror(fs, MIRROR))).toEqual({ status: 'ok' });
    expect(addItem(fs, env, 'b')).toMatchObject({ status: 'committed', gen: 2 });
  });

  it('after the directory sync a power cut keeps the acknowledged commit (POSIX)', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    addItem(fs, env, 'b');
    fs.crash();
    expect(loadNewestGeneration(fs, env, DIR)).toMatchObject({ state: 'ok', gen: 2 });
  });

  it('WINDOWS RESIDUAL: the directory sync is skipped (reported), a power cut loses the last commit, and the mirror ahead of the store makes it LOUD (store-rolled-back)', () => {
    const { fs, env } = setup('win32');
    fs.seed(path(1), record(1, ['a']));
    const r = addItem(fs, env, 'b');
    expect(r).toMatchObject({ status: 'committed', gen: 2, dirSync: 'skipped' });
    fs.crash();
    const loaded = loadNewestGeneration(fs, env, DIR);
    expect(loaded).toMatchObject({ gen: 1 });
    const health = assessStore(loaded, readMirror(fs, MIRROR));
    expect(health).toMatchObject({ status: 'rolled-back', reason: 'generation' });
    expect((health as { message: string }).message).toContain('NOT in force');
  });

  it('ENOENT AT LINK (the temp was swept): restarts from step 1 with a new temp, never store-unsupported', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.before('link', () => {
      for (const n of fs.names(DIR).filter((x) => x.startsWith(TEMP_PREFIX))) fs.remove(`${DIR}/${n}`);
    }, (p) => p === path(2));
    expect(addItem(fs, env, 'b')).toMatchObject({ status: 'committed', gen: 2, attempts: 2 });
    expect(items(fs, 2)).toEqual(['a', 'b']);
  });

  it('FROZEN WRITER ON A GC\'D NAME: its link succeeds below the top, the digest-and-highest read-back detects the orphan, it is never acknowledged, the op lands on the real top', () => {
    const { fs, env, clock } = setup();
    const b = fakeEnv('b', clock);
    addItem(fs, env, 'x');
    fs.before('link', () => {
      for (const t of ['b1', 'b2', 'b3', 'b4', 'b5', 'b6']) {
        addItem(fs, b, t);
        collectGarbage(fs, b, DIR);
      }
    }, (p) => p === path(2));
    const r = addItem(fs, env, 'late');
    expect(fs.names(DIR).filter((n) => GENERATION_PATTERN.test(n)).length).toBeGreaterThan(3);
    expect(r).toMatchObject({ status: 'committed', gen: 8, attempts: 2 });
    expect(items(fs, 8)).toEqual(['x', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'late']);
    // The orphan (generation 2, written by the frozen writer) is below the top and is collected later.
    expect(fs.exists(path(2))).toBe(true);
    expect(items(fs, 2)).toEqual(['x', 'late']);
    collectGarbage(fs, env, DIR);
    expect(fs.exists(path(2))).toBe(false);
    expect(loadNewestGeneration(fs, env, DIR)).toMatchObject({ gen: 8 });
  });

  it('a read-back that does not hold MY digest is loud and nothing is acknowledged', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.before('readFile', () => {
      fs.remove(path(2));
      fs.seed(path(2), 'someone else');
    }, (p) => p === path(2));
    const e = thrown(() => addItem(fs, env, 'b'));
    expect(e.code).toBe('store-io');
    expect(getErrorMessage(e)).toContain(path(2));
  });

  it('a generation that disappears right after the link is retried, not acknowledged', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.before('readFile', () => fs.remove(path(2)), (p) => p === path(2));
    expect(addItem(fs, env, 'b')).toMatchObject({ status: 'committed', gen: 2, attempts: 2 });
  });

  it('gives up with store-busy after 5 lost races in a row, naming the fix', () => {
    const { fs, env, clock } = setup();
    const b = fakeEnv('b', clock);
    addItem(fs, env, 'x');
    let n = 0;
    for (let i = 2; i <= 6; i++) fs.before('link', () => void addItem(fs, b, `b${++n}`), (p) => p === path(i));
    const e = thrown(() => addItem(fs, env, 'mine'));
    expect(e.code).toBe('store-busy');
    expect(getErrorMessage(e)).toContain('run the command again');
  });

  it('numbers above the highest name even when it is damaged (a reset commit never reuses a name)', () => {
    const { fs, env } = setup();
    fs.seed(path(4), 'garbage');
    const r = commitGeneration(fs, env, OPTS, (cur) => {
      expect(cur.state).toBe('damaged');
      return { write: { version: 9, highestSeen: 9, items: [] }, result: 'reset' };
    });
    expect(r).toMatchObject({ status: 'committed', gen: 5 });
    expect(fs.read(path(4))).toBe('garbage');
  });
});

describe('error code table', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('%s at the link is a TRANSIENT failure on a file system that links: retried with back-off, then committed', (c) => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.fail('link', c, { times: 2, match: (p) => p === path(2) });
    expect(addItem(fs, env, 'b')).toMatchObject({ status: 'committed', gen: 2 });
    expect(env.sleeps).toEqual([20, 40]);
  });

  it('a persistent EPERM on a file system that links is store-transient naming the file and the code, never store-unsupported', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.fail('link', 'EPERM', { times: 1000, match: (p) => p === path(2) });
    const e = thrown(() => addItem(fs, env, 'b'));
    expect(e.code).toBe('store-transient');
    expect(getErrorMessage(e)).toContain('EPERM');
    expect(getErrorMessage(e)).toContain(path(2));
    expect(getErrorMessage(e)).toContain('virus scanner');
    expect(env.sleeps).toEqual([20, 40, 80, 160, 200, 200, 200, 200, 200]);
    expect(fs.names(DIR).filter((n) => n.startsWith(TEMP_PREFIX))).toEqual([]);
  });

  it.each(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV'])('%s at the link is store-unsupported with the fix', (c) => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.fail('link', c, { times: 1, match: (p) => p === path(2) });
    const e = thrown(() => addItem(fs, env, 'b'));
    expect(e.code).toBe('store-unsupported');
    expect(getErrorMessage(e)).toContain(c);
    expect(getErrorMessage(e)).toContain('whole policies');
    expect(fs.names(DIR).filter((n) => n.startsWith(TEMP_PREFIX))).toEqual([]);
  });

  it('EPERM that comes from a file system WITHOUT hard links is store-unsupported (the probe tells them apart), and it is NOT sticky', () => {
    const { fs, env } = setup();
    fs.hardLinks = false;
    fs.unsupportedCode = 'EPERM';
    const e = thrown(() => addItem(fs, env, 'a'));
    expect(e.code).toBe('store-unsupported');
    expect(env.sleeps).toEqual([1000]);
    expect(highest(fs)).toBe(0);
    fs.hardLinks = true;
    expect(addItem(fs, env, 'a')).toMatchObject({ status: 'committed', gen: 1 });
  });

  it('an unknown code is store-io naming the code (loud, not retried)', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    fs.fail('link', 'EIO', { times: 1, match: (p) => p === path(2) });
    const e = thrown(() => addItem(fs, env, 'b'));
    expect(e.code).toBe('store-io');
    expect(getErrorMessage(e)).toContain('EIO');
    expect(env.sleeps).toEqual([]);
  });

  it('the temp write is retried on EBUSY, other codes are store-io', () => {
    const { fs, env } = setup();
    fs.fail('createFileSynced', 'EBUSY', { times: 1, match: (p) => p.includes(TEMP_PREFIX) });
    expect(addItem(fs, env, 'a')).toMatchObject({ gen: 1 });
    fs.fail('createFileSynced', 'ENOSPC', { times: 1, match: (p) => p.includes(TEMP_PREFIX) });
    const e = thrown(() => addItem(fs, env, 'b'));
    expect(e.code).toBe('store-io');
    expect(getErrorMessage(e)).toContain('free space');
  });
});

describe('probe', () => {
  it('reports supported and leaves nothing behind', () => {
    const { fs, env } = setup();
    expect(probeHardLinks(fs, env, DIR)).toEqual({ state: 'supported' });
    expect(fs.names(DIR)).toEqual([]);
  });

  it('is unsupported only when the answer is consistent twice, 1 s apart', () => {
    const { fs, env } = setup();
    fs.hardLinks = false;
    expect(probeHardLinks(fs, env, DIR)).toMatchObject({ state: 'unsupported', code: 'ENOSYS' });
    expect(env.sleeps).toEqual([1000]);
    expect(fs.names(DIR)).toEqual([]);
  });

  it('a flaky EPERM (a scanner) that clears on the second try is supported', () => {
    const { fs, env } = setup();
    fs.fail('link', 'EPERM', { times: 1, match: (p) => p.includes(PROBE_PREFIX) });
    expect(probeHardLinks(fs, env, DIR)).toEqual({ state: 'supported' });
  });

  it('access denied is inconclusive, never unsupported', () => {
    const { fs, env } = setup();
    fs.fail('createFileSynced', 'EACCES', { times: 1, match: (p) => p.includes(PROBE_PREFIX) });
    expect(probeHardLinks(fs, env, DIR)).toMatchObject({ state: 'inconclusive', code: 'EACCES' });
    const e = thrown(() => {
      fs.fail('createFileSynced', 'EACCES', { times: 1, match: (p) => p.includes(PROBE_PREFIX) });
      return addItem(fs, env, 'a');
    });
    expect(e.code).toBe('store-transient');
  });

  it('runs when entering store mode only, not at every commit', () => {
    const { fs, env } = setup();
    addItem(fs, env, 'a');
    const probes = (): number => fs.calls.filter((c) => c.startsWith('createFileSynced') && c.includes(PROBE_PREFIX)).length;
    expect(probes()).toBe(1);
    addItem(fs, env, 'b');
    expect(probes()).toBe(1);
  });
});

describe('mirror', () => {
  it('is written AFTER the commit, as the max of each field, with gen tolerated absent', () => {
    const { fs, env } = setup();
    fs.seed(MIRROR, `${JSON.stringify({ v: 1, version: 5, highestSeen: 8 })}\n`);
    expect(readMirror(fs, MIRROR)).toEqual({ v: 1, version: 5, highestSeen: 8 });
    addItem(fs, env, 'a');
    expect(JSON.parse(fs.read(MIRROR))).toEqual({ v: 1, version: 5, highestSeen: 8, gen: 1 });
  });

  it('MIRROR REGRESS UNDER A RESUMING WRITER: the max keeps the higher values', () => {
    const { fs, env } = setup();
    fs.seed(MIRROR, `${JSON.stringify({ v: 1, version: 9, highestSeen: 12, gen: 7 })}\n`);
    expect(writeMirrorMax(fs, env, MIRROR, { version: 5, highestSeen: 6, gen: 4 })).toEqual({ v: 1, version: 9, highestSeen: 12, gen: 7 });
    expect(writeMirrorMax(fs, env, MIRROR, { version: 10, highestSeen: 3, gen: 8 })).toEqual({ v: 1, version: 10, highestSeen: 12, gen: 8 });
    expect(JSON.parse(fs.read(MIRROR))).toEqual({ v: 1, version: 10, highestSeen: 12, gen: 8 });
  });

  it('a frozen committer that resumes before its mirror write cannot lower what the others wrote', () => {
    const { fs, env, clock } = setup();
    const b = fakeEnv('b', clock);
    addItem(fs, env, 'x');
    fs.before('readFile', () => {
      addItem(fs, b, 'b1');
      addItem(fs, b, 'b2');
    }, (p) => p === MIRROR);
    addItem(fs, env, 'mine');
    const m = JSON.parse(fs.read(MIRROR)) as { gen: number; version: number };
    expect(m.gen).toBe(4);
    expect(m.version).toBe(4);
  });

  it('is not written when nothing is higher (no churn)', () => {
    const { fs, env } = setup();
    fs.seed(MIRROR, `${JSON.stringify({ v: 1, version: 3, highestSeen: 3, gen: 3 })}\n`);
    writeMirrorMax(fs, env, MIRROR, { version: 1, highestSeen: 1, gen: 1 });
    expect(fs.calls.filter((c) => c.startsWith('writeFileAtomic'))).toEqual([]);
  });

  it('a corrupt mirror is never overwritten: the commit stands, the failure is loud with the fix', () => {
    const { fs, env } = setup();
    fs.seed(MIRROR, 'oops');
    const r = addItem(fs, env, 'a');
    expect(r).toMatchObject({ status: 'committed', gen: 1 });
    const mirror = (r as { mirror: { ok: boolean; message?: string } }).mirror;
    expect(mirror.ok).toBe(false);
    expect(mirror.message).toContain(MIRROR);
    expect(mirror.message).toContain('older policy');
    expect(fs.read(MIRROR)).toBe('oops');
    expect(code(() => readMirror(fs, MIRROR))).toBe('store-mirror');
  });

  it('retries the Windows access-denied family on the atomic write, then reports it without failing the commit', () => {
    const { fs, env } = setup();
    fs.fail('writeFileAtomic', 'EBUSY', { times: 2, match: (p) => p === MIRROR });
    expect(addItem(fs, env, 'a')).toMatchObject({ status: 'committed', mirror: { ok: true } });
    fs.fail('writeFileAtomic', 'EPERM', { times: 100, match: (p) => p === MIRROR });
    const r = addItem(fs, env, 'b') as { mirror: { ok: boolean; message?: string } };
    expect(r.mirror.ok).toBe(false);
    expect(r.mirror.message).toContain('EPERM');
  });
});

describe('assessStore', () => {
  const mirror = (version: number, gen?: number) => ({ v: 1 as const, version, highestSeen: version, ...(gen === undefined ? {} : { gen }) });
  const load = (fs: FakeStoreFs, env: FakeEnv) => loadNewestGeneration(fs, env, DIR);

  it('DELETE THE TOP GENERATION: the mirror gen is ahead, store-rolled-back with the floor and the fix, never a silent fall back to the predecessor', () => {
    const { fs, env } = setup();
    for (const t of ['a', 'b', 'c', 'd']) addItem(fs, env, t);
    fs.remove(path(4));
    const health = assessStore(load(fs, env), readMirror(fs, MIRROR));
    expect(health).toMatchObject({ status: 'rolled-back', reason: 'generation', floor: 4 });
    expect((health as { message: string }).message).toMatch(/NOT in force.*reset/);
  });

  it('a mirror rewritten by an old build (no gen) skips the generation check but still catches a lower version', () => {
    const { fs, env } = setup();
    fs.seed(path(3), record(3, ['a', 'b', 'c'], 3));
    expect(assessStore(load(fs, env), mirror(3))).toEqual({ status: 'ok' });
    expect(assessStore(load(fs, env), mirror(2))).toEqual({ status: 'ok' });
    expect(assessStore(load(fs, env), mirror(7))).toMatchObject({ status: 'rolled-back', reason: 'version' });
  });

  it('uses the effective version (a newer old-name base) for the version check', () => {
    const { fs, env } = setup();
    fs.seed(path(3), record(3, ['a'], 3));
    expect(assessStore(load(fs, env), mirror(5), { effectiveVersion: 5 })).toEqual({ status: 'ok' });
  });

  it('no generation: fresh when the mirror says 0 or is absent, legacy with an old-name policy, store-missing when the mirror says more', () => {
    const { fs, env } = setup();
    expect(assessStore(load(fs, env), null)).toEqual({ status: 'fresh' });
    expect(assessStore(load(fs, env), mirror(0))).toEqual({ status: 'fresh' });
    expect(assessStore(load(fs, env), mirror(4), { legacyPresent: true })).toEqual({ status: 'legacy' });
    const missing = assessStore(load(fs, env), mirror(4));
    expect(missing).toMatchObject({ status: 'missing', floor: 4 });
    expect((missing as { message: string }).message).toContain('version 4');
  });

  it('a damaged top is reported as damaged', () => {
    const { fs, env } = setup();
    fs.seed(path(1), 'x');
    expect(assessStore(load(fs, env), null)).toMatchObject({ status: 'damaged' });
  });

  it('a lagging mirror (power cut before the mirror write) can only miss, never invent a loss', () => {
    const { fs, env } = setup();
    fs.seed(path(5), record(5, ['a'], 5));
    expect(assessStore(load(fs, env), mirror(3, 3))).toEqual({ status: 'ok' });
  });
});

describe('collectGarbage', () => {
  it('keeps the three newest generations, never the highest deleted, and touches only exact names', () => {
    const { fs, env } = setup();
    for (const t of ['a', 'b', 'c', 'd', 'e']) addItem(fs, env, t);
    for (const n of ['policy-store.reset.json', 'policy-store.archived-1.json', 'policy-state.json.keep']) fs.seed(`${DIR}/${n}`, 'x');
    const r = collectGarbage(fs, env, DIR);
    expect(r.deletedGenerations).toEqual([generationName(1), generationName(2)]);
    expect(fs.names(DIR).filter((n) => GENERATION_PATTERN.test(n))).toEqual([generationName(3), generationName(4), generationName(5)]);
    expect(fs.exists(`${DIR}/policy-store.reset.json`)).toBe(true);
    expect(fs.exists(`${DIR}/policy-store.archived-1.json`)).toBe(true);
    expect(collectGarbage(fs, env, DIR, 0).deletedGenerations).toEqual([generationName(3), generationName(4)]);
    expect(loadNewestGeneration(fs, env, DIR)).toMatchObject({ gen: 5 });
  });

  it('STALE-TEMP SWEEP is safe for a live temp: a young temp stays, an old one goes, ENOENT is not an error', () => {
    const { fs, env, clock } = setup();
    fs.seed(`${DIR}/${TEMP_PREFIX}old`, 'x');
    fs.seed(`${DIR}/${TEMP_PREFIX}young`, 'x');
    fs.seed(`${DIR}/${PROBE_PREFIX}old.a`, 'x');
    fs.setMtime(`${DIR}/${TEMP_PREFIX}old`, clock.ms - TEMP_MAX_AGE_MS - 1);
    fs.setMtime(`${DIR}/${PROBE_PREFIX}old.a`, clock.ms - TEMP_MAX_AGE_MS - 1);
    fs.setMtime(`${DIR}/${TEMP_PREFIX}young`, clock.ms - 60_000);
    fs.before('unlink', () => fs.remove(`${DIR}/${PROBE_PREFIX}old.a`), (p) => p.includes(`${PROBE_PREFIX}old`));
    const r = collectGarbage(fs, env, DIR);
    expect(r.sweptTemps).toEqual([`${TEMP_PREFIX}old`]);
    expect(r.failed).toEqual([]);
    expect(fs.exists(`${DIR}/${TEMP_PREFIX}young`)).toBe(true);
  });

  it('a file that cannot be removed is reported, never thrown', () => {
    const { fs, env } = setup();
    for (const t of ['a', 'b', 'c', 'd']) addItem(fs, env, t);
    fs.fail('unlink', 'EBUSY', { match: (p) => p === path(1) });
    const r = collectGarbage(fs, env, DIR);
    expect(r.failed).toEqual([{ name: generationName(1), code: 'EBUSY' }]);
  });

  it('a writer whose temp was swept after its write restarts and commits', () => {
    const { fs, env, clock } = setup();
    addItem(fs, env, 'a');
    fs.before('link', () => {
      clock.ms += TEMP_MAX_AGE_MS + 1000;
      const sweeper = fakeEnv('s', clock);
      collectGarbage(fs, sweeper, DIR);
    }, (p) => p === path(2));
    expect(addItem(fs, env, 'b')).toMatchObject({ status: 'committed', gen: 2, attempts: 2 });
  });
});
