import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { markWake, outboxWakeFile, pruneWake, readWake } from './outboxWake.js';

// Which queued messages may wake their addressee (`machine send --wake`). Opt-in: absent from the file = never (also every record written before).

const withDir = (fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'machine-outbox-wake-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe('outbox wake preferences', () => {
  it('no file: no message may wake anything, no problem', () => withDir((dir) => expect(readWake(dir)).toEqual({ ids: new Set(), problem: undefined })));

  it('marks, reads and prunes ids that left the outbox', () =>
    withDir((dir) => {
      markWake(dir, 'a');
      markWake(dir, 'b');
      markWake(dir, 'a');
      expect([...readWake(dir).ids].sort()).toEqual(['a', 'b']);
      pruneWake(dir, new Set(['b']));
      expect([...readWake(dir).ids]).toEqual(['b']);
    }));

  it('a damaged file is a problem that names the file and says the safe side was taken: nothing wakes', () =>
    withDir((dir) => {
      writeFileSync(outboxWakeFile(dir), '{nope');
      const r = readWake(dir);
      expect(r.problem).toContain('app-message-wake.json');
      expect(r.problem).toMatch(/no message wakes/);
      expect(r.ids.size).toBe(0);
      expect(() => markWake(dir, 'x')).toThrow(/app-message-wake.json/);
    }));
});
