import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DecidedEntry } from '@wadeck-app/machine-core';
import { DEFAULT_LOG_SETTINGS, LogSettingsError, logSettingsFile, readLogSettings } from './logSettings.js';
import { FileAppliedStore, FileCounterStore, FileDecidedStore, FilePendingStore, FileVoterStore, logDir } from './logStores.js';

const base = resolve(__dirname, '../../../../.claude/tmp/log-daemon');
let dir: string;
beforeEach(() => {
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'stores-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const entry = (index: number, proposalId: string): DecidedEntry =>
  ({ value: { index, prev: 'p', at: 5, command: { proposalId, topic: 't', args: null, origin: 'o' } }, certificate: { slot: index, ballot: { counter: 1, proposer: 'a' }, valueHash: 'h', signatures: [], reached: ['a'] } }) as unknown as DecidedEntry;

describe('file stores of the ordered log', () => {
  it('voter, counter, decided and applied survive a reopen', async () => {
    await new FileVoterStore(dir).save(3, { promised: { counter: 2, proposer: 'a' } });
    await new FileCounterStore(dir).save(7);
    const d = new FileDecidedStore(dir);
    await d.put(1, entry(1, 'p1'));
    await d.put(2, entry(2, 'p2'));
    new FileAppliedStore(dir).write({ applied: 2, results: { p1: { index: 1, state: 'done' } } });

    expect(await new FileVoterStore(dir).load(3)).toEqual({ promised: { counter: 2, proposer: 'a' } });
    expect(await new FileVoterStore(dir).load(4)).toBeUndefined();
    expect(await new FileCounterStore(dir).load()).toBe(7);
    const again = new FileDecidedStore(dir);
    expect(await again.last()).toBe(2);
    expect(await again.findProposal('p2')).toBe(2);
    expect((await again.get(1))?.value.command.proposalId).toBe('p1');
    expect(new FileAppliedStore(dir).read()).toEqual({ applied: 2, results: { p1: { index: 1, state: 'done' } } });
  });

  it('a corrupt file stops the caller and names the file, it is never replaced by an empty one', async () => {
    mkdirSync(join(logDir(dir), 'voter'), { recursive: true });
    const file = join(logDir(dir), 'voter', '1.json');
    writeFileSync(file, '{not json');
    await expect(new FileVoterStore(dir).load(1)).rejects.toThrow(new RegExp(`${file.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} is corrupt`));
    writeFileSync(join(logDir(dir), 'counter.json'), '{"v":2}');
    await expect(new FileCounterStore(dir).load()).rejects.toThrow(/counter\.json is corrupt/);
    writeFileSync(join(logDir(dir), 'applied.json'), '[]');
    expect(() => new FileAppliedStore(dir).read()).toThrow(/applied\.json is corrupt/);
  });

  it('a hole in the decided folder stops the open and says how to fix it', async () => {
    const d = new FileDecidedStore(dir);
    await d.put(1, entry(1, 'p1'));
    await d.put(3, entry(3, 'p3'));
    expect(() => new FileDecidedStore(dir)).toThrow(/slot 2 is missing/);
  });
});

describe('pending proposals and the apply start record', () => {
  const rec = (id: string) => ({ proposalId: id, command: { proposalId: id, topic: 't', args: null, origin: 'o' }, state: 'pending' as const, attempts: 2 });

  it('pending.json survives a reopen and an absent file is an empty list', () => {
    expect(new FilePendingStore(dir).read()).toEqual([]);
    new FilePendingStore(dir).write([rec('a'), { ...rec('b'), state: 'failed', failed: { cause: 'c', fix: 'f' } }]);
    expect(new FilePendingStore(dir).read()).toEqual([rec('a'), { ...rec('b'), state: 'failed', failed: { cause: 'c', fix: 'f' } }]);
  });

  it('a corrupt pending.json stops the caller and names the file, it is never replaced by an empty one', () => {
    mkdirSync(logDir(dir), { recursive: true });
    writeFileSync(join(logDir(dir), 'pending.json'), '{"v":1,"records":[{"proposalId":1}]}');
    expect(() => new FilePendingStore(dir).read()).toThrow(/pending\.json is corrupt/);
    writeFileSync(join(logDir(dir), 'pending.json'), '{nope');
    expect(() => new FilePendingStore(dir).read()).toThrow(/pending\.json is corrupt/);
  });

  it('the applied store keeps the started record across a reopen and refuses a malformed one', () => {
    new FileAppliedStore(dir).write({ applied: 1, results: {}, started: { index: 2, topic: 'note' } });
    expect(new FileAppliedStore(dir).read()).toEqual({ applied: 1, results: {}, started: { index: 2, topic: 'note' } });
    writeFileSync(join(logDir(dir), 'applied.json'), '{"v":1,"applied":1,"results":{},"started":{"index":"x"}}');
    expect(() => new FileAppliedStore(dir).read()).toThrow(/applied\.json is corrupt/);
  });

  it('log-settings.json: resultHistory has a default and must be at least 1', () => {
    expect(DEFAULT_LOG_SETTINGS.resultHistory).toBeGreaterThanOrEqual(1);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, resultHistory: 0 }));
    expect(() => readLogSettings(dir)).toThrow(/resultHistory must be >= 1/);
  });
});

describe('log-settings.json', () => {
  it('defaults without a file, overrides with one, refuses unknown or invalid fields naming the file', () => {
    expect(readLogSettings(dir)).toEqual(DEFAULT_LOG_SETTINGS);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, probeTimeoutMs: 300, backoffMinMs: 5, backoffMaxMs: 9 }));
    expect(readLogSettings(dir)).toMatchObject({ probeTimeoutMs: 300, backoffMinMs: 5, backoffMaxMs: 9, replyTimeoutMs: DEFAULT_LOG_SETTINGS.replyTimeoutMs });
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, probeTimeout: 1 }));
    expect(() => readLogSettings(dir)).toThrow(LogSettingsError);
    expect(() => readLogSettings(dir)).toThrow(/log-settings\.json cannot be used \(unknown field "probeTimeout"\)/);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, backoffMinMs: 50, backoffMaxMs: 10 }));
    expect(() => readLogSettings(dir)).toThrow(/backoffMaxMs must be >= backoffMinMs/);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, replyTimeoutMs: -1 }));
    expect(() => readLogSettings(dir)).toThrow(/replyTimeoutMs/);
  });
});

describe('log-settings.json leftAside', () => {
  it('lists machine names; anything else is refused naming the field', () => {
    expect(readLogSettings(dir).leftAside).toEqual([]);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, leftAside: ['laptop'] }));
    expect(readLogSettings(dir).leftAside).toEqual(['laptop']);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, leftAside: 'laptop' }));
    expect(() => readLogSettings(dir)).toThrow(/"leftAside" must be a list of machine names/);
  });
});

describe('divergent marker in applied.json (MACH-283)', () => {
  it('is kept across a reopen and a malformed one is refused', () => {
    const divergentSince = { index: 2, cause: 'disk full', fix: 'repair it' };
    new FileAppliedStore(dir).write({ applied: 2, results: {}, divergentSince });
    expect(new FileAppliedStore(dir).read()).toEqual({ applied: 2, results: {}, divergentSince });
    writeFileSync(join(logDir(dir), 'applied.json'), '{"v":1,"applied":2,"results":{},"divergentSince":{"index":2}}');
    expect(() => new FileAppliedStore(dir).read()).toThrow(/applied\.json is corrupt.*divergentSince/);
  });
});

describe('applied store: acknowledgedThrough (MACH-320)', () => {
  it('survives a reopen and a malformed one is refused', () => {
    new FileAppliedStore(dir).write({ applied: 4, results: {}, acknowledgedThrough: 4 });
    expect(new FileAppliedStore(dir).read()).toEqual({ applied: 4, results: {}, acknowledgedThrough: 4 });
    writeFileSync(join(logDir(dir), 'applied.json'), '{"v":1,"applied":1,"results":{},"acknowledgedThrough":"x"}');
    expect(() => new FileAppliedStore(dir).read()).toThrow(/applied\.json is corrupt/);
  });
});
