import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CounterStore, DecidedEntry, DecidedStore, SlotValue, SlotVoterState, VoterStore } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from '../fsutil.js';

// File-backed stores of the ordered log under <configDir>/log/ (implementations of the machine-core store interfaces). Every write is writeFileAtomic under withFileLock
// (flushed before the rename: a voter that loses a promise can contradict itself). A file that cannot be read or has an unexpected shape STOPS the caller, naming the
// file: it is never replaced by an empty one (pattern appMessageDedupe.ts). The interfaces are async, the I/O is synchronous and short.
// Layout: voter/<slot>.json, counter.json, decided/<index>.json, applied.json, pending.json, files-done.json. v1 keeps everything forever (no compaction).

export const logDir = (configDir: string): string => join(configDir, 'log');

function readStrict<T>(file: string, what: string, check: (raw: unknown) => T): T | undefined {
  if (!existsSync(file)) {
    return undefined;
  }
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
      if (!isObject(raw) || raw['v'] !== 1 || !isObject(raw['state'])) {
        throw new Error('unexpected shape');
      }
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
        if (!isObject(raw) || raw['v'] !== 1 || !Number.isSafeInteger(raw['counter']) || (raw['counter'] as number) < 0) {
          throw new Error('unexpected shape');
        }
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
        if (index !== i + 1) {
          throw new Error(`${this.dir} has a hole: slot ${i + 1} is missing but slot ${index} is present. The decided log is contiguous; restore the missing file from a backup or from another machine's folder, or move the folder aside to fetch the log again`);
        }
      });
      for (const index of indexes) {
        const entry = this.read(index);
        const id = entry?.value.command.proposalId;
        if (id !== undefined && !this.proposals.has(id)) {
          this.proposals.set(id, index);
        }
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
      if (!isObject(raw) || raw['v'] !== 1 || !isObject(raw['entry']) || !isObject(raw['entry']['value']) || !isObject(raw['entry']['certificate'])) {
        throw new Error('unexpected shape');
      }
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
    if (!this.proposals.has(id)) {
      this.proposals.set(id, index);
    }
    if (index > this.cursor) {
      this.cursor = index;
    }
  }
  async last(): Promise<number> {
    return this.cursor;
  }
  async findProposal(proposalId: string): Promise<number | undefined> {
    return this.proposals.get(proposalId);
  }
}

// ---- the applied cursor and the outcome of each command on this machine ----

export type AppliedOutcome = { index: number; /** queued and blocked: a message to an actor, not finished yet (actorHost.ts settles it later). */ state: 'done' | 'failed' | 'duplicate' | 'queued' | 'blocked'; /** refused: done by the tool's own rule (not a failure); unsupported: failed, the tool is too old for the command; ignored: done, the actor (or the operator, by skip) dropped the message. */ kind?: 'refused' | 'unsupported' | 'ignored'; reason?: string; fix?: string; /** done: a warning the tool printed on stderr while succeeding. */ note?: string;
  /** Short stable code of the outcome (awaited-call.md section 2.3), absent when the applier reported none. */ code?: string; /** Exit code of the child when it ran. */ exit?: number; /** Active time of the child (a suspend is not counted). */ durationMs?: number; /** ISO spawn time of the child. */ startedAt?: string;
  /** blocked: the id at the head of the actor queue, and whether the actor answered `unavailable`. */ blockedOn?: string; unavailable?: boolean;
  /** Set once the outcome was sent to the origin (W3): a non-reported one is sent again at start. */ reported?: true };
export type DivergentSince = { index: number; cause: string; fix: string };
export interface AppliedState {
  /** Highest index whose applier returned (persisted AFTER it returned). */
  applied: number;
  /** By proposalId: how the command ended HERE (bounded by log.resultHistory, oldest index first out). */
  results: Record<string, AppliedOutcome>;
  /** Written BEFORE the applier of `index` is called, removed with the cursor advance: found at start-up it means the effect may have happened without the cursor (a crash). */
  started?: { index: number; topic: string };
  /** Set by the FIRST failed or unsupported apply, never moved: this machine's replicated state then differs from the others for good (no replay, no snapshot). Cleared only by `machine distribute status --acknowledge`. */
  divergentSince?: DivergentSince;
  /** Set by the acknowledge: the failed results up to this index no longer make this machine divergent (the marker is also derived from the failed results, so a state written before the marker existed is divergent too). */
  acknowledgedThrough?: number;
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
        if (!isObject(raw) || raw['v'] !== 1 || !Number.isSafeInteger(raw['applied']) || !isObject(raw['results'])) {
          throw new Error('unexpected shape');
        }
        const started = raw['started'];
        if (started !== undefined && (!isObject(started) || !Number.isSafeInteger(started['index']) || typeof started['topic'] !== 'string')) {
          throw new Error('unexpected shape of "started"');
        }
        const divergent = raw['divergentSince'];
        if (divergent !== undefined && (!isObject(divergent) || !Number.isSafeInteger(divergent['index']) || typeof divergent['cause'] !== 'string' || typeof divergent['fix'] !== 'string')) {
          throw new Error('unexpected shape of "divergentSince"');
        }
        const through = raw['acknowledgedThrough'];
        if (through !== undefined && !Number.isSafeInteger(through)) {
          throw new Error('unexpected shape of "acknowledgedThrough"');
        }
        return { applied: raw['applied'] as number, results: raw['results'] as Record<string, AppliedOutcome>, ...(started !== undefined ? { started: started as { index: number; topic: string } } : {}), ...(divergent !== undefined ? { divergentSince: divergent as DivergentSince } : {}), ...(through !== undefined ? { acknowledgedThrough: through as number } : {}) };
      }) ?? { applied: 0, results: {} }
    );
  }
  write(state: AppliedState): void {
    writeJson(this.file, { v: 1, ...state });
  }
}

// ---- the attachment messages each peer reported finished (attachments.md section 6) ----

/** By machine uuid: the last `done` that machine sent. */
export class FileFilesDoneStore {
  private readonly file: string;
  constructor(configDir: string) {
    this.file = join(logDir(configDir), 'files-done.json');
  }
  read(): Record<string, number> {
    return (
      readStrict(this.file, 'how far each machine has finished the messages with attachments', (raw) => {
        if (!isObject(raw) || raw['v'] !== 1 || !isObject(raw['done']) || !Object.values(raw['done']).every((d) => Number.isSafeInteger(d) && (d as number) >= 0)) {
          throw new Error('unexpected shape');
        }
        return raw['done'] as Record<string, number>;
      }) ?? {}
    );
  }
  write(done: Record<string, number>): void {
    writeJson(this.file, { v: 1, done });
  }
}

// ---- the peers that said they support attachments ----

export class FileAttachmentSupportStore {
  private readonly file: string;
  constructor(configDir: string) {
    this.file = join(logDir(configDir), 'attachment-support.json');
  }
  read(): string[] {
    return (
      readStrict(this.file, 'the machines that said they support attachments', (raw) => {
        if (!isObject(raw) || raw['v'] !== 1 || !Array.isArray(raw['peers']) || !raw['peers'].every((p) => typeof p === 'string')) {
          throw new Error('unexpected shape');
        }
        return raw['peers'] as string[];
      }) ?? []
    );
  }
  write(peers: string[]): void {
    writeJson(this.file, { v: 1, peers });
  }
}

// ---- the proposals submitted on this machine and not yet applied here ----

export interface PendingRecord {
  proposalId: string;
  command: SlotValue['command'];
  /** pending: driven again at every start; failed: the rounds ran out, kept (bounded by log.resultHistory) so that `result` still explains why. */
  state: 'pending' | 'failed';
  /** Rounds spent so far (informational: a restart gives the proposal fresh rounds). */
  attempts: number;
  failed?: { cause: string; fix: string };
}
export interface PendingStore {
  read(): PendingRecord[];
  write(records: PendingRecord[]): void;
}

export class MemoryPendingStore implements PendingStore {
  records: PendingRecord[] = [];
  read(): PendingRecord[] {
    return structuredClone(this.records);
  }
  write(records: PendingRecord[]): void {
    this.records = structuredClone(records);
  }
}

export class FilePendingStore implements PendingStore {
  private readonly file: string;
  constructor(configDir: string) {
    this.file = join(logDir(configDir), 'pending.json');
  }
  read(): PendingRecord[] {
    return (
      readStrict(this.file, 'the proposals submitted here and not yet applied (they are driven again at start)', (raw) => {
        if (!isObject(raw) || raw['v'] !== 1 || !Array.isArray(raw['records'])) {
          throw new Error('unexpected shape');
        }
        for (const r of raw['records'] as unknown[]) {
          if (!isObject(r) || typeof r['proposalId'] !== 'string' || !isObject(r['command']) || (r['state'] !== 'pending' && r['state'] !== 'failed') || !Number.isSafeInteger(r['attempts'])) {
            throw new Error('a record is not { proposalId, command, state, attempts }');
          }
          if (r['failed'] !== undefined && (!isObject(r['failed']) || typeof r['failed']['cause'] !== 'string' || typeof r['failed']['fix'] !== 'string')) {
            throw new Error('a "failed" field is not { cause, fix }');
          }
        }
        return raw['records'] as PendingRecord[];
      }) ?? []
    );
  }
  write(records: PendingRecord[]): void {
    writeJson(this.file, { v: 1, records });
  }
}
