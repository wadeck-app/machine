import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CounterStore, DecidedEntry, DecidedStore, SlotVoterState, VoterStore } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from '../fsutil.js';

// File-backed stores of the ordered log under <configDir>/log/ (implementations of the machine-core store interfaces). Every write is writeFileAtomic under withFileLock
// (flushed before the rename: a voter that loses a promise can contradict itself). A file that cannot be read or has an unexpected shape STOPS the caller, naming the
// file: it is never replaced by an empty one (pattern appMessageDedupe.ts). The interfaces are async, the I/O is synchronous and short.
// Layout: voter/<slot>.json, counter.json, decided/<index>.json, applied.json. v1 keeps everything forever (no compaction).

export const logDir = (configDir: string): string => join(configDir, 'log');

function readStrict<T>(file: string, what: string, check: (raw: unknown) => T): T | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return check(JSON.parse(readFileSync(file, 'utf8')));
  } catch (e) {
    throw new Error(`${file} is corrupt or invalid (${(e as Error).message}): it holds ${what}. It is NOT replaced by an empty one (that could break a promise this machine made or replay applied commands). Restore it from a backup, or move it aside once you accept to lose that state`);
  }
}

function writeJson(file: string, value: unknown): void {
  withFileLock(file, () => writeFileAtomic(file, `${JSON.stringify(value)}\n`, 0o600));
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export class FileVoterStore implements VoterStore {
  private readonly dir: string;
  constructor(configDir: string) {
    this.dir = join(logDir(configDir), 'voter');
  }
  private file(slot: number): string {
    return join(this.dir, `${slot}.json`);
  }
  async load(slot: number): Promise<SlotVoterState | undefined> {
    return readStrict(this.file(slot), `the promise and accept of slot ${slot}`, (raw) => {
      if (!isObject(raw) || raw['v'] !== 1 || !isObject(raw['state'])) throw new Error('unexpected shape');
      return raw['state'] as SlotVoterState;
    });
  }
  async save(slot: number, state: SlotVoterState): Promise<void> {
    writeJson(this.file(slot), { v: 1, state });
  }
}

export class FileCounterStore implements CounterStore {
  private readonly file: string;
  constructor(configDir: string) {
    this.file = join(logDir(configDir), 'counter.json');
  }
  async load(): Promise<number> {
    return (
      readStrict(this.file, 'the ballot counter', (raw) => {
        if (!isObject(raw) || raw['v'] !== 1 || !Number.isSafeInteger(raw['counter']) || (raw['counter'] as number) < 0) throw new Error('unexpected shape');
        return raw['counter'] as number;
      }) ?? 0
    );
  }
  async save(counter: number): Promise<void> {
    writeJson(this.file, { v: 1, counter });
  }
}

export class FileDecidedStore implements DecidedStore {
  private readonly dir: string;
  private cursor: number;
  /** proposalId -> lowest index where it was decided (rebuilt at open). */
  private readonly proposals = new Map<string, number>();

  constructor(configDir: string) {
    this.dir = join(logDir(configDir), 'decided');
    let max = 0;
    if (existsSync(this.dir)) {
      const indexes = readdirSync(this.dir)
        .map((n) => /^(\d+)\.json$/.exec(n)?.[1])
        .filter((n): n is string => n !== undefined)
        .map(Number)
        .sort((a, b) => a - b);
      indexes.forEach((index, i) => {
        if (index !== i + 1) throw new Error(`${this.dir} has a hole: slot ${i + 1} is missing but slot ${index} is present. The decided log is contiguous; restore the missing file from a backup or from another machine's folder, or move the folder aside to fetch the log again`);
      });
      for (const index of indexes) {
        const entry = this.read(index);
        const id = entry?.value.command.proposalId;
        if (id !== undefined && !this.proposals.has(id)) this.proposals.set(id, index);
        max = index;
      }
    }
    this.cursor = max;
  }

  private file(index: number): string {
    return join(this.dir, `${index}.json`);
  }

  private read(index: number): DecidedEntry | undefined {
    return readStrict(this.file(index), `the decided slot ${index} (value and certificate)`, (raw) => {
      if (!isObject(raw) || raw['v'] !== 1 || !isObject(raw['entry']) || !isObject(raw['entry']['value']) || !isObject(raw['entry']['certificate'])) throw new Error('unexpected shape');
      return raw['entry'] as unknown as DecidedEntry;
    });
  }

  async get(index: number): Promise<DecidedEntry | undefined> {
    return this.read(index);
  }
  async put(index: number, entry: DecidedEntry): Promise<void> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeJson(this.file(index), { v: 1, entry });
    const id = entry.value.command.proposalId;
    if (!this.proposals.has(id)) this.proposals.set(id, index);
    if (index > this.cursor) this.cursor = index;
  }
  async last(): Promise<number> {
    return this.cursor;
  }
  async findProposal(proposalId: string): Promise<number | undefined> {
    return this.proposals.get(proposalId);
  }
}

// ---- the applied cursor and the outcome of each command on this machine ----

export type AppliedOutcome = { index: number; state: 'done' | 'failed' | 'duplicate'; reason?: string; fix?: string };
export interface AppliedState {
  /** Highest index handed to its applier (persisted AFTER the applier returned: a crash between the two calls the applier again, accepted in v1). */
  applied: number;
  /** By proposalId: how the command ended HERE. */
  results: Record<string, AppliedOutcome>;
}
export interface AppliedStore {
  read(): AppliedState;
  write(state: AppliedState): void;
}

export class MemoryAppliedStore implements AppliedStore {
  state: AppliedState = { applied: 0, results: {} };
  read(): AppliedState {
    return structuredClone(this.state);
  }
  write(state: AppliedState): void {
    this.state = structuredClone(state);
  }
}

export class FileAppliedStore implements AppliedStore {
  private readonly file: string;
  constructor(configDir: string) {
    this.file = join(logDir(configDir), 'applied.json');
  }
  read(): AppliedState {
    return (
      readStrict(this.file, 'the applied cursor and the outcome of each command', (raw) => {
        if (!isObject(raw) || raw['v'] !== 1 || !Number.isSafeInteger(raw['applied']) || !isObject(raw['results'])) throw new Error('unexpected shape');
        return { applied: raw['applied'] as number, results: raw['results'] as Record<string, AppliedOutcome> };
      }) ?? { applied: 0, results: {} }
    );
  }
  write(state: AppliedState): void {
    writeJson(this.file, { v: 1, ...state });
  }
}
