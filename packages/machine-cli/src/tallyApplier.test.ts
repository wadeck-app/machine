import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppliedCommand, LogApplier, LogService } from './distributeTypes.js';
import { TallyStateError, applyTally, readTally, registerTally, tallyFile, validateTallyArgs } from './tallyApplier.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-tally-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const cmd = (index: number, args: unknown, over: Partial<AppliedCommand> = {}): AppliedCommand => ({ index, proposalId: `p${index}`, origin: 'a', proposer: 'a', self: 'b', catchup: false, at: 1000 + index, topic: 'tally', args, ...over });
const applier = (): LogApplier => {
  let got: LogApplier | undefined;
  registerTally({ registerApplier: (t: string, a: LogApplier) => void (t === 'tally' ? (got = a) : undefined) } as unknown as LogService, dir);
  return got as LogApplier;
};

describe('tally', () => {
  it('validates the arguments', () => {
    expect(validateTallyArgs({ op: 'incr', by: 1 })).toBeUndefined();
    expect(validateTallyArgs({ op: 'incr', by: 1000 })).toBeUndefined();
    expect(validateTallyArgs({ op: 'reset' })).toBeUndefined();
    for (const bad of [{ op: 'incr', by: 0 }, { op: 'incr', by: 1001 }, { op: 'incr', by: 1.5 }, { op: 'incr' }, { op: 'reset', by: 1 }, { op: 'x' }, null, 'incr']) expect(validateTallyArgs(bad)).toMatch(/\S/);
  });
  it('applyTally is pure and ignores an index already applied', () => {
    const s0 = { appliedUpTo: 0, total: 0 };
    const s1 = applyTally(s0, cmd(1, { op: 'incr', by: 5 }));
    expect(s1).toEqual({ appliedUpTo: 1, total: 5 });
    expect(s0).toEqual({ appliedUpTo: 0, total: 0 });
    expect(applyTally(s1, cmd(1, { op: 'incr', by: 5 }))).toBe(s1);
    expect(applyTally(s1, cmd(2, { op: 'reset' }))).toEqual({ appliedUpTo: 2, total: 0 });
  });
  it('an invalid command moves the position and changes nothing', () => {
    expect(applyTally({ appliedUpTo: 1, total: 7 }, cmd(2, { op: 'incr', by: 5000 }))).toEqual({ appliedUpTo: 2, total: 7 });
  });
  it('the applier keeps the total and the position in one file, and ignores other topics', async () => {
    const a = applier();
    await a.apply(cmd(1, { op: 'incr', by: 2 }));
    await a.apply(cmd(2, { op: 'incr', by: 3 }));
    await a.apply(cmd(3, { op: 'incr', by: 9 }, { topic: 'other' }));
    expect(JSON.parse(readFileSync(tallyFile(dir), 'utf8'))).toEqual({ appliedUpTo: 2, total: 5 });
    await a.apply(cmd(2, { op: 'incr', by: 3 }));
    expect(readTally(dir).total).toBe(5);
  });
  it('an absent file is an empty tally; a damaged one names the file', () => {
    expect(readTally(dir)).toEqual({ appliedUpTo: 0, total: 0 });
    mkdirSync(join(dir, 'log'), { recursive: true });
    writeFileSync(tallyFile(dir), '{nope');
    expect(() => readTally(dir)).toThrow(TallyStateError);
    expect(() => readTally(dir)).toThrow(/tally\.json.*not valid JSON/);
  });
});
