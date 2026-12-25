import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppliedCommand, LogApplier, LogResult, LogService } from './distributeTypes.js';
import { NotesStateError, noteIdOf, notesFile, readNotes, registerNotes, validateNoteText } from './notesApplier.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-notes-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const cmd = (index: number, proposalId: string, text: unknown = 'hello', over: Partial<AppliedCommand> = {}): AppliedCommand => ({
  index,
  proposalId,
  origin: 'uuid-a',
  proposer: 'uuid-a',
  catchup: false,
  self: 'uuid-b',
  at: 1000 + index,
  topic: 'note',
  args: { op: 'add', text },
  ...over,
});

const applier = (): LogApplier => {
  let registered: LogApplier | undefined;
  const service: LogService = {
    submit: async () => ({ id: 'x' }),
    result: (): LogResult => ({ state: 'pending' }),
    registerApplier: (topic, a) => {
      expect(topic).toBe('note');
      registered = a;
    },
  };
  registerNotes(service, dir);
  return registered as LogApplier;
};

describe('validateNoteText', () => {
  it('accepts 1..500 printable characters', () => {
    expect(validateNoteText('a')).toBeUndefined();
    expect(validateNoteText('x'.repeat(500))).toBeUndefined();
    expect(validateNoteText('caf\u00e9 note')).toBeUndefined();
  });
  it('refuses empty, too long, control characters and non strings', () => {
    expect(validateNoteText('')).toMatch(/1 to 500/);
    expect(validateNoteText('x'.repeat(501))).toMatch(/1 to 500/);
    expect(validateNoteText('a\nb')).toMatch(/printable/);
    expect(validateNoteText('a\u0000b')).toMatch(/printable/);
    expect(validateNoteText(42)).toMatch(/text/);
  });
});

describe('notes applier', () => {
  it('numbers notes from the state counter and derives the id from the proposalId', async () => {
    const a = applier();
    await a.apply(cmd(1, 'p1', 'first'));
    await a.apply(cmd(2, 'p2', 'second'));
    const s = readNotes(dir);
    expect(s.appliedUpTo).toBe(2);
    expect(s.notes.map((n) => [n.n, n.text, n.origin, n.at])).toEqual([[1, 'first', 'uuid-a', 1001], [2, 'second', 'uuid-a', 1002]]);
    expect(s.notes[0]?.id).toBe(noteIdOf('p1'));
    expect(noteIdOf('p1')).not.toBe(noteIdOf('p2'));
  });

  it('skips a command at or below appliedUpTo (replay after a restart)', async () => {
    const a = applier();
    await a.apply(cmd(1, 'p1'));
    await a.apply(cmd(1, 'p1'));
    await a.apply(cmd(2, 'p2'));
    await a.apply(cmd(1, 'other'));
    expect(readNotes(dir).notes).toHaveLength(2);
  });

  it('skips a duplicate proposalId at a later index, and still advances', async () => {
    const a = applier();
    await a.apply(cmd(1, 'p1', 'one'));
    await a.apply(cmd(2, 'p1', 'again'));
    const s = readNotes(dir);
    expect(s.notes.map((n) => n.text)).toEqual(['one']);
    expect(s.appliedUpTo).toBe(2);
  });

  it('skips an invalid command deterministically and advances', async () => {
    const a = applier();
    await a.apply(cmd(1, 'p1', ''));
    await a.apply(cmd(2, 'p2', 'ok'));
    await a.apply(cmd(3, 'p3', 'x', { args: { op: 'delete' } }));
    await a.apply(cmd(4, 'p4', 'x', { args: null }));
    const s = readNotes(dir);
    expect(s.notes.map((n) => [n.n, n.text])).toEqual([[1, 'ok']]);
    expect(s.appliedUpTo).toBe(4);
  });

  it('ignores another topic without touching the state', async () => {
    const a = applier();
    await a.apply(cmd(1, 'p1', 'x', { topic: 'other' }));
    expect(() => readFileSync(notesFile(dir), 'utf8')).toThrow();
  });

  it('two nodes applying the same commands end with the same file content', async () => {
    const other = mkdtempSync(join(tmpdir(), 'machine-notes-'));
    try {
      const a = applier();
      let b: LogApplier | undefined;
      registerNotes({ submit: async () => ({ id: 'x' }), result: () => ({ state: 'pending' }), registerApplier: (_t, x) => void (b = x) }, other);
      for (const c of [cmd(1, 'p1', 'one'), cmd(2, 'p2', 'two')]) {
        await a.apply(c);
        await (b as LogApplier).apply({ ...c, self: 'uuid-c' });
      }
      expect(readFileSync(notesFile(dir), 'utf8')).toBe(readFileSync(notesFile(other), 'utf8'));
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe('readNotes', () => {
  it('is empty when no file exists', () => {
    expect(readNotes(dir)).toEqual({ appliedUpTo: 0, notes: [] });
  });
  it('names the file and the fix when it is damaged', async () => {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'log'), { recursive: true });
    writeFileSync(notesFile(dir), '{nope');
    expect(() => readNotes(dir)).toThrow(NotesStateError);
    expect(() => readNotes(dir)).toThrow(/notes\.json.*(delete|restore)/s);
  });
});
