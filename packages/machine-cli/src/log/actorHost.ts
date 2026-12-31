import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { homedir } from 'node:os';
import {
  emptyActorQueue,
  getErrorMessage,
  parseActorLine,
  reduceActorQueue,
  type ActorDeliverGate,
  type ActorDeliveryLine,
  type ActorMessage,
  type ActorQueueEvent,
  type ActorQueueState,
  type ActorQueueStep,
} from '@wadeck-app/machine-core';
import { scrubEnv } from '@wadeck-app/machine-exec/src/launch.js';
import { killTree } from '@wadeck-app/machine-exec/src/run.js';
import { listActors, readActorState, writeActorState } from './actorStore.js';

// The daemon side of actor delivery: the I/O around the queue of machine-core (actorQueue.ts). One serial queue and at most one child per actor.
// The state is persisted BEFORE the delivery line is written. Nothing is retried on a timer: delivery happens on an event (enqueue, start, wake, retry, skip),
// and again at once after an interrupted delivery, up to maxAttempts. The only timers bound a child (deadline, exit, keep-alive).

export interface ActorSettings {
  /** Deliveries of one message that may end without "done" before the queue blocks. */
  maxAttempts: number;
  /** Longest time from the delivery line to "done", and from the close of stdin to the exit of the child. */
  deadlineMs: number;
  /** Longest line read from the child: a longer stdout line ends the child, a longer stderr line is cut. */
  maxLineBytes: number;
  /** After the exit of the child, how long to wait for its pipes (a grandchild may hold them). */
  exitGraceMs: number;
  /** How long an idle child keeps its stdin open. Absent: 0. */
  keepAliveMs?: number;
}

export interface ActorHostDeps {
  configDir: string;
  /** The start command of the actor (program then arguments, run without a shell); undefined when it has no definition. */
  definition: (actor: string) => readonly string[] | undefined;
  /** Whether this message may be delivered now (actor defined, command allowed, files here). `attempts`: deliveries already made. `wait`: nothing is told, a wake follows. */
  gate: (actor: string, message: ActorMessage, attempts: number) => ActorDeliverGate | { ok: 'wait' };
  /** Records the acceptance (audit, call counter) before the FIRST delivery; a throw keeps the message undelivered. */
  accept?: (actor: string, message: ActorMessage) => void;
  settings: (actor: string) => ActorSettings;
  /** The daemon log. */
  log: (line: string) => void;
  /** Called after each persisted change (outcomes are in `step.removed`, a block in `step.state.head`). */
  onStep?: (actor: string, step: ActorQueueStep) => void;
}

export interface ActorStatus {
  actor: string;
  running: boolean;
  /** Messages waiting or in delivery, the head included. */
  queued: number;
  head?: { id: string; attempts: number };
  phase?: ActorQueueState['head']['phase'];
  block?: ActorQueueState['head']['block'];
  unavailableReason?: string;
  /** The queue file cannot be used: nothing else is known. */
  error?: string;
}

interface Runner {
  child: ChildProcessWithoutNullStreams;
  argv: string;
  settings: ActorSettings;
  /** stdin was ended: nothing more can be written, the next delivery needs a new child. */
  closing: boolean;
  /** Set when the host kills the child: its later output is ignored. */
  killed?: 'deadline' | 'exit';
  /** Deadline of the delivery, or of the exit after the close of stdin. */
  deadline?: NodeJS.Timeout;
  keepAlive?: NodeJS.Timeout;
  grace?: NodeJS.Timeout;
  /** A wake event arrived while the child was closing. */
  wake: boolean;
  closed: Promise<void>;
}

const MAX_TIMER_MS = 2_147_483_647;

/** Calls `onLine` for each line of the stream; a line above `max` bytes goes to `onTooLong`, cut. */
function readLines(stream: NodeJS.ReadableStream, max: number, onLine: (line: string) => void, onTooLong: (start: string) => void): void {
  let pending = Buffer.alloc(0);
  let discarding = false;
  const emit = (line: Buffer): void => {
    if (line.length > max) {
      onTooLong(line.subarray(0, max).toString('utf8'));
    } else {
      onLine(line.toString('utf8').replace(/\r$/, ''));
    }
  };
  stream.on('data', (chunk: Buffer) => {
    let rest = chunk;
    for (let end = rest.indexOf(10); end !== -1; end = rest.indexOf(10)) {
      if (!discarding) {
        emit(Buffer.concat([pending, rest.subarray(0, end)]));
      }
      discarding = false;
      pending = Buffer.alloc(0);
      rest = rest.subarray(end + 1);
    }
    if (discarding) {
      return;
    }
    pending = Buffer.concat([pending, rest]);
    if (pending.length > max) {
      emit(pending);
      pending = Buffer.alloc(0);
      discarding = true;
    }
  });
  stream.on('end', () => {
    if (pending.length > 0) {
      emit(pending);
    }
  });
}

export class ActorHost {
  private readonly states = new Map<string, ActorQueueState>();
  private readonly runners = new Map<string, Runner>();
  private stopped = false;

  constructor(private readonly deps: ActorHostDeps) {}

  /** Daemon start: resumes every persisted queue. A queue that cannot be resumed does not stop the others; they are all named in the error. */
  start(): void {
    const problems: string[] = [];
    for (const actor of listActors(this.deps.configDir)) {
      try {
        this.pump(actor, true);
      } catch (e) {
        problems.push(getErrorMessage(e));
        this.deps.log(`actor "${actor}": ${getErrorMessage(e)}`);
      }
    }
    if (problems.length > 0) {
      throw new Error(problems.join('\n'));
    }
  }

  enqueue(actor: string, message: ActorMessage): void {
    this.assertRunning();
    const before = this.state(actor);
    // a replayed message changes nothing and wakes nothing
    // once persisted, a failure of the delivery is not a failure of the enqueue
    if (this.apply(actor, { kind: 'enqueue', message }).state !== before) {
      this.guard(actor, () => this.pump(actor, true));
    }
  }

  /** An outside event (definition or allow change): tries the queue of this actor, or of all, again. */
  wake(actor?: string): void {
    this.assertRunning();
    for (const name of actor === undefined ? listActors(this.deps.configDir) : [actor]) this.pump(name, true);
  }

  retry(actor: string, id: string): void {
    this.assertRunning();
    this.apply(actor, { kind: 'retry', id });
    this.pump(actor, true);
  }

  skip(actor: string, id: string): void {
    this.assertRunning();
    this.apply(actor, { kind: 'skip', id });
    this.pump(actor, true);
  }

  /** No machine holds a file of this head any more: it leaves the queue. */
  lost(actor: string, id: string, reason: string): void {
    this.assertRunning();
    this.apply(actor, { kind: 'lost', id, reason });
    this.pump(actor, true);
  }

  status(actor?: string): ActorStatus[] {
    return (actor === undefined ? listActors(this.deps.configDir) : [actor]).map((name) => {
      const running = this.runners.has(name);
      try {
        const { items, head } = this.state(name);
        const first = items[0];
        return {
          actor: name,
          running,
          queued: items.length,
          ...(first === undefined ? {} : { head: { id: first.id, attempts: head.attempts }, phase: head.phase }),
          ...(head.block === undefined ? {} : { block: head.block }),
          ...(head.unavailableReason === undefined ? {} : { unavailableReason: head.unavailableReason }),
        };
      } catch (e) {
        return { actor: name, running, queued: 0, error: getErrorMessage(e) };
      }
    });
  }

  /** Kills every child and waits for them. A message in delivery stays "delivering" on disk: the next start sends it again, flagged. */
  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.all(
      [...this.runners.values()].map((runner) => {
        this.kill(runner, 'exit');
        return runner.closed;
      }),
    );
  }

  private assertRunning(): void {
    if (this.stopped) {
      throw new Error('the actor host is stopped (the daemon is shutting down). Fix: send the request again once the daemon is up');
    }
  }

  private settings(actor: string): ActorSettings {
    const s = this.deps.settings(actor);
    const bounds: [keyof ActorSettings, number][] = [['maxAttempts', 1], ['deadlineMs', 1], ['maxLineBytes', 1], ['exitGraceMs', 1], ['keepAliveMs', 0]];
    for (const [key, min] of bounds) {
      const value = key === 'keepAliveMs' ? (s[key] ?? 0) : s[key];
      if (value === undefined || !Number.isInteger(value) || value < min || value > MAX_TIMER_MS) {
        throw new Error(`actor "${actor}": ${key} is ${String(value)}. Fix: set it to a whole number from ${min} to ${MAX_TIMER_MS} in the actor settings`);
      }
    }
    return s;
  }

  /** The queue of the actor, from memory, else from disk: a "delivering" state read from disk has no child any more. */
  private state(actor: string): ActorQueueState {
    const known = this.states.get(actor);
    if (known !== undefined) {
      return known;
    }
    const stored = readActorState(this.deps.configDir, actor) ?? emptyActorQueue(actor);
    this.states.set(actor, stored);
    if (stored.head.phase !== 'delivering') {
      return stored;
    }
    try {
      return this.apply(actor, { kind: 'interrupted', cause: 'restart' }).state;
    } catch (e) {
      this.states.delete(actor);
      throw e;
    }
  }

  /** Reduces and persists. The memory changes only once the disk did. */
  private apply(actor: string, event: ActorQueueEvent): ActorQueueStep {
    const before = this.state(actor);
    const step = reduceActorQueue(before, event, this.settings(actor));
    if (step.state === before) {
      return step;
    }
    writeActorState(this.deps.configDir, step.state);
    this.states.set(actor, step.state);
    try {
      this.deps.onStep?.(actor, step);
    } catch (e) {
      this.deps.log(`actor "${actor}": the step listener failed: ${getErrorMessage(e)}`);
    }
    return step;
  }

  /** Delivers the head if it can be, else lets the idle child go. */
  private pump(actor: string, wake: boolean): void {
    if (this.stopped) {
      return;
    }
    const state = this.state(actor);
    const runner = this.runners.get(actor);
    if (runner?.closing) {
      runner.wake ||= wake;
      return;
    }
    if (state.head.phase === 'delivering') {
      return;
    }
    const message = state.items[0];
    if (message === undefined) {
      return this.idle(actor);
    }
    const answer = this.deps.gate(actor, message, state.head.attempts);
    if (answer.ok === 'wait') {
      return this.idle(actor);
    }
    let gate: ActorDeliverGate = answer;
    // not read when the gate already refuses: it then says why (a damaged actors.json included)
    const argv = gate.ok ? this.deps.definition(actor) : undefined;
    if (gate.ok && !argv?.[0]) {
      gate = { ok: false, code: 'actor-undefined', reason: `actor "${actor}" has no start command on this machine. Fix: machine actor set ${actor} -- <program> <args>` };
    }
    // a child started by an older definition is replaced before anything is persisted as delivered
    if (gate.ok && runner !== undefined && runner.argv !== JSON.stringify(argv)) {
      runner.wake ||= wake;
      return this.close(actor, runner);
    }
    if (gate.ok && state.head.attempts === 0) {
      this.deps.accept?.(actor, message);
    }
    const { deliver } = this.apply(actor, { kind: 'deliver', gate, wake });
    if (deliver === undefined) {
      return this.idle(actor);
    }
    this.send(actor, argv as readonly string[], deliver);
  }

  private send(actor: string, argv: readonly string[], line: ActorDeliveryLine): void {
    let runner = this.runners.get(actor);
    if (runner === undefined) {
      try {
        runner = this.launch(actor, argv);
      } catch (e) {
        // spawn throws at once for some programs (a .cmd or .bat file on Windows)
        this.logStartFailure(actor, argv, e);
        this.apply(actor, { kind: 'interrupted', cause: 'exit' });
        return this.pump(actor, false);
      }
    }
    const current = runner;
    clearTimeout(current.keepAlive);
    clearTimeout(current.deadline);
    current.deadline = setTimeout(() => {
      this.deps.log(`actor "${actor}": no "done" for ${line.id} within the deadline of ${current.settings.deadlineMs} ms, the child is killed`);
      this.kill(current, 'deadline');
    }, current.settings.deadlineMs);
    current.child.stdin.write(`${JSON.stringify(line)}\n`);
  }

  private logStartFailure(actor: string, argv: readonly string[], e: unknown): void {
    this.deps.log(`actor "${actor}": cannot start ${JSON.stringify(argv[0])} (${getErrorMessage(e)}). Fix: in its definition, name a program that exists on this machine and runs without a shell (for a script: the interpreter, then the script)`);
  }

  private launch(actor: string, argv: readonly string[]): Runner {
    const settings = this.settings(actor);
    const child = spawn(argv[0] as string, argv.slice(1), {
      env: scrubEnv(process.env, process.platform),
      cwd: homedir(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // Unix: own process group, so the whole group can be ended (killTree).
      detached: process.platform !== 'win32',
    });
    let resolve = (): void => {};
    const closed = new Promise<void>((r) => (resolve = r));
    const runner: Runner = { child, argv: JSON.stringify(argv), settings, closing: false, wake: false, closed };
    this.runners.set(actor, runner);

    child.on('error', (e) => this.logStartFailure(actor, argv, e));
    // a child that exits without reading makes the write fail: its exit is what is handled
    child.stdin.on('error', (e) => this.deps.log(`actor "${actor}": cannot write to its stdin (${getErrorMessage(e)})`));
    readLines(
      child.stdout,
      settings.maxLineBytes,
      (text) => this.guard(actor, () => this.receive(actor, runner, text)),
      () => this.violation(actor, runner, `a stdout line is longer than maxLineBytes ${settings.maxLineBytes}`),
    );
    const stderr = (text: string): void => this.deps.log(`actor "${actor}" stderr: ${text}`);
    readLines(child.stderr, settings.maxLineBytes, stderr, (start) => stderr(`${start}... (cut)`));
    child.once('exit', () => {
      runner.grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, settings.exitGraceMs);
    });
    child.once('close', (code, signal) => {
      clearTimeout(runner.deadline);
      clearTimeout(runner.keepAlive);
      clearTimeout(runner.grace);
      this.runners.delete(actor);
      this.guard(actor, () => this.ended(actor, runner, code, signal));
      resolve();
    });
    return runner;
  }

  private ended(actor: string, runner: Runner, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.stopped) {
      return;
    }
    if (this.state(actor).head.phase === 'delivering') {
      if (runner.killed === undefined) {
        this.deps.log(`actor "${actor}": the child ended before "done" (exit code ${String(code)}, signal ${String(signal)})`);
      }
      this.apply(actor, { kind: 'interrupted', cause: runner.killed ?? 'exit' });
      return this.pump(actor, runner.wake);
    }
    this.pump(actor, runner.wake);
  }

  private receive(actor: string, runner: Runner, text: string): void {
    if (this.stopped || runner.killed !== undefined) {
      return;
    }
    let step: ActorQueueStep;
    try {
      step = this.apply(actor, { kind: 'line', line: parseActorLine(text) });
    } catch (e) {
      return this.violation(actor, runner, getErrorMessage(e));
    }
    if (step.state.head.phase === 'delivering') {
      return;
    }
    clearTimeout(runner.deadline);
    this.pump(actor, false);
  }

  private violation(actor: string, runner: Runner, why: string): void {
    if (runner.killed !== undefined) {
      return;
    }
    this.deps.log(`actor "${actor}": ${why}. The child is killed`);
    this.kill(runner, 'exit');
  }

  /** Nothing to deliver: close stdin, at once or after keepAliveMs. */
  private idle(actor: string): void {
    const runner = this.runners.get(actor);
    if (runner === undefined || runner.closing) {
      return;
    }
    clearTimeout(runner.keepAlive);
    const keepAliveMs = runner.settings.keepAliveMs ?? 0;
    if (keepAliveMs === 0) {
      return this.close(actor, runner);
    }
    runner.keepAlive = setTimeout(() => this.close(actor, runner), keepAliveMs);
  }

  private close(actor: string, runner: Runner): void {
    runner.closing = true;
    clearTimeout(runner.keepAlive);
    clearTimeout(runner.deadline);
    runner.child.stdin.end();
    runner.deadline = setTimeout(() => {
      this.deps.log(`actor "${actor}": the child did not exit within ${runner.settings.deadlineMs} ms of the close of its stdin, it is killed`);
      this.kill(runner, 'deadline');
    }, runner.settings.deadlineMs);
  }

  private kill(runner: Runner, cause: 'deadline' | 'exit'): void {
    const { child } = runner;
    runner.killed ??= cause;
    runner.closing = true;
    clearTimeout(runner.deadline);
    clearTimeout(runner.keepAlive);
    // a child that already exited must not be killed: its PID may belong to someone else by now
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    killTree(child.pid, process.env, () => child.kill('SIGKILL'));
  }

  /** An event of a child has no caller: a failure (disk, settings, gate) is logged, never thrown into the daemon. */
  private guard(actor: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.deps.log(`actor "${actor}": ${getErrorMessage(e)}`);
    }
  }
}
