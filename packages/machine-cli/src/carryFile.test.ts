import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOCUMENT_DOMAIN_V2, documentId, generateSigningKeyPair, signDocument, type Json, type SignedDocument } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it } from 'vitest';
import { CARRY_FILE_VERSION, nodeCarryFs, openCarryStore, type CarryFileFs, type CarryFileOptions } from './carryFile.js';

// carriers.md WP-6 (D-C2, D-C19): carry.json holds the sealed, signed documents this machine keeps for others. A fake file system and a fake timer: no disk, no wait.

const NOW = 1_800_000_000;
const D1 = '11111111-1111-4111-8111-111111111111';
const FILE = join('/cfg', 'carry.json');
const admin = generateSigningKeyPair();

function doc(n: number, over: { kind?: string; expiresAt?: number; key?: { privateKeyPkcs8: Uint8Array } } = {}): SignedDocument {
  const body = { v: 2, kind: over.kind ?? 'policy', to: D1, id: documentId(`file:${n}`), issuedAt: (over.expiresAt ?? NOW + 1000) < NOW ? NOW - 5000 : NOW - 10, expiresAt: over.expiresAt ?? NOW + 1000, payload: { sealed: 'c2VhbGVk' } };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, (over.key ?? admin).privateKeyPkcs8) } as unknown as SignedDocument;
}

interface Fake extends CarryFileFs {
  files: Map<string, string>;
  writes: Array<{ path: string; mode: number }>;
  renames: Array<[string, string]>;
  failWrites: string | undefined;
}
function fakeFs(initial: Record<string, string> = {}): Fake {
  const files = new Map(Object.entries(initial));
  const fake: Fake = {
    files,
    writes: [],
    renames: [],
    failWrites: undefined,
    exists: (p) => files.has(p),
    read: (p) => {
      const v = files.get(p);
      if (v === undefined) {
        throw new Error(`ENOENT ${p}`);
      }
      return v;
    },
    writeAtomic: (p, content, mode) => {
      if (fake.failWrites) {
        throw new Error(fake.failWrites);
      }
      files.set(p, content);
      fake.writes.push({ path: p, mode });
    },
    rename: (from, to) => {
      const v = files.get(from);
      if (v === undefined) {
        throw new Error(`ENOENT ${from}`);
      }
      files.delete(from);
      files.set(to, v);
      fake.renames.push([from, to]);
    },
  };
  return fake;
}

function fakeTimer() {
  const pending = new Map<number, () => void>();
  let next = 0;
  return {
    set: (fn: () => void, _ms: number) => {
      pending.set(++next, fn);
      return next;
    },
    clear: (h: unknown) => void pending.delete(h as number),
    pending: () => pending.size,
    fire: () => {
      const all = [...pending.values()];
      pending.clear();
      for (const fn of all) fn();
    },
  };
}

const id1 = generateSigningKeyPair();
function opts(fs: Fake, over: Partial<CarryFileOptions> = {}) {
  const logs: string[] = [];
  const timer = fakeTimer();
  const options: CarryFileOptions = {
    configDir: '/cfg',
    fs,
    now: () => NOW,
    adminPublicKey: () => admin.publicKey,
    identityKeyOf: (u) => (u === D1 ? id1.publicKey : undefined),
    isKnownAddressee: () => true,
    isRevokedAddressee: () => false,
    log: (l) => logs.push(l),
    timer,
    ...over,
  };
  return { options, logs, timer };
}

const snapshotOf = (docs: SignedDocument[], v: number = CARRY_FILE_VERSION): string => `${JSON.stringify({ v, documents: docs, acks: [], evicted: [] })}\n`;
const ctx = { adminPublicKey: admin.publicKey, now: NOW };

describe('openCarryStore: first start and persistence', () => {
  it('no file: an empty store, nothing written until something changes', () => {
    const fs = fakeFs();
    const { options, logs } = opts(fs);
    const r = openCarryStore(options);
    expect(r.status).toBe('ready');
    if (r.status !== 'ready') {
      return;
    }
    expect(r.store.count()).toBe(0);
    r.flush();
    expect(fs.writes).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('writes are coalesced: many changes, one write after the delay, mode 0600, versioned, sealed documents only', () => {
    const fs = fakeFs();
    const { options, timer } = opts(fs);
    const r = openCarryStore(options);
    if (r.status !== 'ready') {
      throw new Error('not ready');
    }
    for (let i = 1; i <= 5; i++) {
      r.store.put(doc(i), ctx);
      r.save();
    }
    expect(fs.writes).toEqual([]);
    expect(timer.pending()).toBe(1);
    timer.fire();
    expect(fs.writes).toEqual([{ path: FILE, mode: 0o600 }]);
    const saved = JSON.parse(fs.files.get(FILE) as string) as { v: number; documents: unknown[]; acks: unknown[]; evicted: unknown[] };
    expect([saved.v, saved.documents.length, saved.acks, saved.evicted]).toEqual([1, 5, [], []]);
    // Nothing changed since: another flush writes nothing.
    r.flush();
    expect(fs.writes).toHaveLength(1);
  });

  it('flush writes at once what is pending (daemon stop) and cancels the timer', () => {
    const fs = fakeFs();
    const { options, timer } = opts(fs);
    const r = openCarryStore(options);
    if (r.status !== 'ready') {
      throw new Error('not ready');
    }
    r.store.put(doc(1), ctx);
    r.save();
    r.flush();
    expect(fs.writes).toHaveLength(1);
    expect(timer.pending()).toBe(0);
  });

  it('what was saved is held again after a restart', () => {
    const fs = fakeFs();
    const first = openCarryStore(opts(fs).options);
    if (first.status !== 'ready') {
      throw new Error('not ready');
    }
    first.store.put(doc(1), ctx);
    first.save();
    first.flush();
    const second = openCarryStore(opts(fs).options);
    if (second.status !== 'ready') {
      throw new Error('not ready');
    }
    expect(second.store.has(documentId('file:1'))).toBe(true);
  });

  it('a write that fails is said once with the file, the cause and the fix; it never throws and the next flush retries', () => {
    const fs = fakeFs();
    const { options, logs } = opts(fs);
    const r = openCarryStore(options);
    if (r.status !== 'ready') {
      throw new Error('not ready');
    }
    r.store.put(doc(1), ctx);
    r.save();
    fs.failWrites = 'EACCES: permission denied';
    r.flush();
    r.flush();
    const warns = logs.filter((l) => l.startsWith('[warn]'));
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/carry\.json.*EACCES: permission denied.*(check|fix|permission)/s);
    fs.failWrites = undefined;
    r.flush();
    expect(fs.writes).toHaveLength(1);
    expect(logs.some((l) => /written again|works again/.test(l))).toBe(true);
  });
});

describe('openCarryStore: a file that cannot be trusted', () => {
  it('a newer version is left untouched, named, and the daemon holds nothing for that run (D-C19)', () => {
    const content = snapshotOf([doc(1)], CARRY_FILE_VERSION + 1);
    const fs = fakeFs({ [FILE]: content });
    const { options, logs } = opts(fs);
    const r = openCarryStore(options);
    expect(r).toMatchObject({ status: 'off', reason: 'newer-version' });
    expect(fs.files.get(FILE)).toBe(content);
    expect(fs.writes).toEqual([]);
    expect(fs.renames).toEqual([]);
    const warn = logs.find((l) => l.startsWith('[warn]')) as string;
    expect(warn).toMatch(/carry\.json/);
    expect(warn).toMatch(/version 2/);
    expect(warn).toMatch(/machine cli update/);
    expect(r.status === 'off' && r.message).toBe(warn.replace(/^\[warn\] /, ''));
  });

  it.each([
    ['not JSON', '{ half a file'],
    ['not an object', '[1,2]'],
    ['no version', JSON.stringify({ documents: [], acks: [], evicted: [] })],
    ['a version that is not a positive integer', JSON.stringify({ v: 0, documents: [], acks: [], evicted: [] })],
    ['documents that are not a list', JSON.stringify({ v: 1, documents: 'x', acks: [], evicted: [] })],
  ])('a damaged file (%s) moves to carry.json.bad, is said with the cause and the fix, and the store starts empty', (_name, content) => {
    const fs = fakeFs({ [FILE]: content });
    const { options, logs } = opts(fs);
    const r = openCarryStore(options);
    expect(r.status).toBe('ready');
    expect(fs.renames).toEqual([[FILE, `${FILE}.bad`]]);
    expect(fs.files.get(`${FILE}.bad`)).toBe(content);
    expect(fs.files.has(FILE)).toBe(false);
    const warn = logs.find((l) => l.startsWith('[warn]')) as string;
    expect(warn).toMatch(/carry\.json\.bad/);
    expect(warn).toMatch(/machine admin resend/);
    if (r.status === 'ready') {
      expect(r.store.count()).toBe(0);
    }
  });

  it('a file that cannot even be moved aside is a loud failure naming both paths, never an empty store that would overwrite it', () => {
    const fs = fakeFs({ [FILE]: '{ half' });
    fs.rename = () => {
      throw new Error('EPERM');
    };
    expect(() => openCarryStore(opts(fs).options)).toThrow(/carry\.json.*carry\.json\.bad.*EPERM/s);
  });

  it('a tampered entry is dropped with its count and cause; the others are held', () => {
    const tampered = JSON.parse(JSON.stringify(doc(2))) as SignedDocument;
    (tampered.body as { to: string }).to = '33333333-3333-4333-8333-333333333333';
    const fs = fakeFs({ [FILE]: snapshotOf([doc(1), tampered]) });
    const { options, logs } = opts(fs);
    const r = openCarryStore(options);
    if (r.status !== 'ready') {
      throw new Error('not ready');
    }
    expect(r.store.count()).toBe(1);
    expect(r.report).toMatchObject({ documents: 1, dropped: 1 });
    const warn = logs.find((l) => l.startsWith('[warn]')) as string;
    expect(warn).toMatch(/carry\.json/);
    expect(warn).toMatch(/1 entr/);
    expect(warn).toMatch(/bad-signature \(1\)/);
    // The file is not rewritten by the load itself.
    expect(fs.writes).toEqual([]);
  });

  it('expired entries are dropped without a warning (aging is normal), said as a plain line', () => {
    const fs = fakeFs({ [FILE]: snapshotOf([doc(1), doc(2, { expiresAt: NOW - 1000 })]) });
    const { options, logs } = opts(fs);
    const r = openCarryStore(options);
    if (r.status !== 'ready') {
      throw new Error('not ready');
    }
    expect(r.store.count()).toBe(1);
    expect(logs.filter((l) => l.startsWith('[warn]'))).toEqual([]);
    expect(logs.join('\n')).toMatch(/expired \(1\)/);
  });

  it('without a pinned admin key nothing can be verified: off, file untouched, with the fix', () => {
    const content = snapshotOf([doc(1)]);
    const fs = fakeFs({ [FILE]: content });
    const { options, logs } = opts(fs, { adminPublicKey: () => undefined });
    const r = openCarryStore(options);
    expect(r).toMatchObject({ status: 'off', reason: 'not-enrolled' });
    expect(fs.files.get(FILE)).toBe(content);
    expect(fs.writes).toEqual([]);
    expect(logs.find((l) => l.startsWith('[warn]'))).toMatch(/machine join/);
  });
});

describe('nodeCarryFs (real files)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
  });

  it('writes atomically (no temp file left), reads back, and moves a file aside', () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-carryfile-'));
    dirs.push(dir);
    const file = join(dir, 'carry.json');
    nodeCarryFs.writeAtomic(file, '{"v":1}\n', 0o600);
    expect(nodeCarryFs.exists(file)).toBe(true);
    expect(nodeCarryFs.read(file)).toBe('{"v":1}\n');
    expect(readdirSync(dir)).toEqual(['carry.json']);
    nodeCarryFs.rename(file, `${file}.bad`);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(`${file}.bad`, 'utf8')).toBe('{"v":1}\n');
  });
});
