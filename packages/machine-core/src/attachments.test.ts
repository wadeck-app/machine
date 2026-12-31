import { describe, expect, it } from 'vitest';
import { attachmentNameProblem, filesDone, lostVerdict, MAX_ATTACHMENT_BYTES, parseAttachments, type PurgeInput, purgePlan, type StoredFile } from './attachments.js';

const hash = (c: string): string => c.repeat(64);
const att = (name: string, extra: object = {}) => ({ name, size: 1, sha256: hash('a'), ...extra });

const reasonOf = (value: unknown): string => {
  const r = parseAttachments(value);
  return r.ok ? 'accepted' : r.reason;
};

describe('attachment descriptors', () => {
  it('accepts valid descriptors, non-ASCII names, 0 bytes and the limits', () => {
    const list = [att('a.txt', { size: 0 }), att('\u00e9t\u00e9 \u65e5.png', { size: MAX_ATTACHMENT_BYTES }), att('x'.repeat(255))];
    expect(parseAttachments(list)).toEqual({ ok: true, attachments: list });
  });

  it.each(['', '.', '..', 'a/b', 'a\\b', 'a\nb', 'a\u0000', 'a\u007f', 'x'.repeat(256), '\u00e9'.repeat(128)])('refuses the name %j', (name) => {
    expect(attachmentNameProblem(name)).toBeDefined();
    expect(reasonOf([att(name)])).toContain('name');
  });

  it('refuses two names that differ only in case', () => {
    expect(reasonOf([att('A.txt'), att('a.TXT')])).toContain('more than once');
  });

  it.each([hash('A'), hash('a').slice(1), `${hash('a')}0`, `../${hash('a').slice(3)}`, 5])('refuses the hash %j', (sha256) => {
    expect(reasonOf([att('a', { sha256 })])).toContain('sha256');
  });

  it('refuses 11 files', () => {
    expect(reasonOf(Array.from({ length: 11 }, (_, i) => att(`f${i}`)))).toContain('at most 10');
  });

  it.each([MAX_ATTACHMENT_BYTES + 1, -1, 1.5, '1'])('refuses the size %j', (size) => {
    expect(reasonOf([att('a', { size })])).toContain('size');
  });

  it('refuses what is not a list of { name, size, sha256 }', () => {
    expect(reasonOf({})).toContain('list');
    expect(reasonOf([null])).toContain('object');
    expect(reasonOf([att('a', { path: '/etc/passwd' })])).toContain('unknown field "path"');
  });
});

describe('filesDone', () => {
  const files = [att('a')];
  it('is the applied cursor with nothing queued', () => {
    expect(filesDone(12, [])).toBe(12);
  });
  it('stops before the lowest queued attachment message, blocked or not', () => {
    expect(filesDone(12, [{ index: 9, attachments: files }, { index: 5, attachments: files }])).toBe(4);
  });
  it('ignores queued messages without attachments', () => {
    expect(filesDone(12, [{ index: 3 }, { index: 4, attachments: [] }, { index: 8, attachments: files }])).toBe(7);
  });
  it('never exceeds the applied cursor', () => {
    expect(filesDone(6, [{ index: 9, attachments: files }])).toBe(6);
  });
});

const DAY = 86_400;
const NOW = 1_000 * DAY;
const file = (c: string, extra: Partial<StoredFile> = {}): StoredFile => ({ sha256: hash(c), size: 10, refs: [{ index: 5, at: NOW - 60 }], addedAt: NOW - 60, ...extra });
const plan = (files: StoredFile[], extra: Partial<PurgeInput> = {}) =>
  purgePlan({ files, pinned: new Set(), ownDone: 0, peerDone: [], keepDays: 30, maxBytes: 100, incomingBytes: 0, now: NOW, ...extra });
const removed = (p: ReturnType<typeof plan>) => p.remove.map((r) => [r.sha256[0], r.reason]);

describe('purgePlan', () => {
  it('removes a file every machine is done with', () => {
    expect(removed(plan([file('a')], { ownDone: 5, peerDone: [5, 9] }))).toEqual([['a', 'done']]);
  });
  it('keeps it while one peer is behind or unknown, or this machine is behind', () => {
    expect(removed(plan([file('a')], { ownDone: 5, peerDone: [5, undefined] }))).toEqual([]);
    expect(removed(plan([file('a')], { ownDone: 5, peerDone: [4] }))).toEqual([]);
    expect(removed(plan([file('a')], { ownDone: 4, peerDone: [9] }))).toEqual([]);
  });
  it('waits for the highest referencing message', () => {
    const f = file('a', { refs: [{ index: 5, at: NOW }, { index: 8, at: NOW }] });
    expect(removed(plan([f], { ownDone: 7, peerDone: [9] }))).toEqual([]);
  });
  it('removes by age of the newest reference', () => {
    const old = file('a', { refs: [{ index: 1, at: NOW - 30 * DAY - 1 }] });
    const mixed = file('b', { refs: [{ index: 1, at: NOW - 40 * DAY }, { index: 2, at: NOW - 30 * DAY }] });
    expect(removed(plan([old, mixed], { peerDone: [undefined] }))).toEqual([['a', 'age']]);
  });
  it('removes by size, oldest first, only as much as needed', () => {
    const files = [file('a', { size: 40, refs: [{ index: 1, at: NOW - 10 }] }), file('b', { size: 40, refs: [{ index: 2, at: NOW - 30 }] }), file('c', { size: 40, refs: [{ index: 3, at: NOW - 20 }] })];
    const p = plan(files, { peerDone: [undefined], incomingBytes: 20 });
    expect(removed(p)).toEqual([['b', 'size']]);
    expect(p.noRoom).toBe(false);
  });
  it('never removes a pinned file', () => {
    const f = file('a', { refs: [{ index: 1, at: 0 }], size: 500 });
    expect(removed(plan([f], { pinned: new Set([hash('a')]), ownDone: 9, peerDone: [9] }))).toEqual([]);
  });
  it('removes an unreferenced file after 1 h', () => {
    const young = file('a', { refs: [], addedAt: NOW - 3600 });
    const old = file('b', { refs: [], addedAt: NOW - 3601 });
    expect(removed(plan([young, old]))).toEqual([['b', 'orphan']]);
  });
  it('keeps a soft file against age and done, and evicts it for room only, after the others, latest message first', () => {
    const soft = new Set([hash('a'), hash('b')]);
    const old = [file('a', { refs: [{ index: 1, at: 0 }] }), file('b', { refs: [{ index: 2, at: 0 }] })];
    expect(removed(plan(old, { soft, ownDone: 9, peerDone: [9] }))).toEqual([]);
    const files = [...old, file('c', { refs: [{ index: 3, at: NOW }] })];
    expect(removed(plan(files, { soft, peerDone: [undefined], maxBytes: 30, incomingBytes: 10 }))).toEqual([['c', 'size']]);
    expect(removed(plan(files, { soft, peerDone: [undefined], maxBytes: 30, incomingBytes: 20 }))).toEqual([['c', 'size'], ['b', 'size']]);
  });
  it('never counts a file that takes no room as a size eviction', () => {
    expect(removed(plan([file('a', { size: 0 }), file('b')], { peerDone: [undefined], maxBytes: 5 }))).toEqual([['b', 'size']]);
  });
  it('reports no room when the pinned files leave none, and evicts nothing for nothing', () => {
    const p = plan([file('a', { size: 90 }), file('b')], { pinned: new Set([hash('a')]), peerDone: [undefined], incomingBytes: 20 });
    expect(p).toEqual({ remove: [], noRoom: true });
  });
  it('reports no room when the pinned files are over the cap, and still evicts the others', () => {
    const p = plan([file('a', { size: 150 }), file('b')], { pinned: new Set([hash('a')]), peerDone: [undefined] });
    expect(removed(p)).toEqual([['b', 'size']]);
    expect(p.noRoom).toBe(true);
  });
});

describe('lostVerdict', () => {
  const young = NOW - DAY;
  const old = NOW - 30 * DAY - 1;
  const lost = (answers: Parameters<typeof lostVerdict>[0]['answers'], messageAt: number) => lostVerdict({ answers, messageAt, keepDays: 30, now: NOW });

  it('is lost when every machine answered absent', () => {
    expect(lost(['absent', 'absent'], young)).toBe(true);
  });
  it('waits for an unreachable machine while the message is young', () => {
    expect(lost(['absent', 'unreachable'], young)).toBe(false);
  });
  it('is lost when old and at least one machine answered absent', () => {
    expect(lost(['absent', 'unreachable'], old)).toBe(true);
  });
  it('is not lost when old and no machine answered', () => {
    expect(lost(['unreachable', 'unreachable'], old)).toBe(false);
  });
  it('does not take an older build for an absent', () => {
    expect(lost(['absent', 'unknown-message'], young)).toBe(false);
    expect(lost(['unknown-message'], old)).toBe(false);
  });
  it('is never lost while a machine holds the file', () => {
    expect(lost(['absent', 'held'], old)).toBe(false);
  });
  it('without a peer is lost only once old', () => {
    expect(lost([], young)).toBe(false);
    expect(lost([], old)).toBe(true);
  });
});
