import { once } from 'node:events';
import * as http from 'node:http';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentError, AbortedError,CommandTooLargeError, DaemonLostError, DaemonNotRunningError, DaemonTooOldError, DistributeRefusedError, InvalidCommandError, MachineDistributeError, NotAllowedError, NotDecidedError, SdkTooOldError, StartingError, actorQueues, distribute, result,type Progress } from './index.js';
import { startFakeDaemon, type FakeDaemon, type Handler } from './fakeDaemon.js';
import { getErrorMessage } from './errors.js';

// The SDK against a fake daemon that speaks the protocol of docs/distribute-protocol.md over the real daemon-kit HTTP shape.

const daemonInfo = { protocol: '1.0.0', accepts: '>=1.0.0 <2.0.0' };
const m = (name: string, state: string, extra: Record<string, unknown> = {}) => ({ machine: name, uuid: `u-${name}`, state, code: state === 'applied' ? 'ok' : state, divergent: false, ...extra });
const watchAnswer = (revision: number, over: Record<string, unknown> = {}) => ({ ok: true, protocol: '1.0.0', id: 'p1', revision, phase: 'applying', final: false, complete: false, index: 4, machines: [m('alpha', 'applied'), m('beta', 'awaiting')], ...over });
const finalAnswer = (revision: number, over: Record<string, unknown> = {}) => watchAnswer(revision, { phase: 'final', final: true, complete: true, machines: [m('alpha', 'applied'), m('beta', 'refused', { exit: 10, reason: 'not here' })], ...over });
const submitOk = { ok: true, id: 'p1', daemon: daemonInfo };
const refusal = (code: string, fix = `fix for ${code}`) => ({ ok: false, code, message: `message of ${code}`, fix });

/** A daemon whose watch answers come from a script, one per request. */
const scripted = (answers: unknown[], submit: Handler = () => submitOk): Record<string, Handler> => {
  let i = 0;
  return { distributeSubmit: submit, distributeWatch: () => answers[Math.min(i++, answers.length - 1)] };
};

let daemon: FakeDaemon | undefined;
afterEach(async () => {
  await daemon?.dispose();
  daemon = undefined;
});
const start = async (handlers: Record<string, Handler>) => (daemon = await startFakeDaemon(handlers));
type Timing = { reconnectGraceMs?: number; reconnectPauseMs?: number };
// binds the config dir and timing of the fake daemon; the SDK itself keeps nothing between calls
const machine = (d: FakeDaemon, o: Timing = {}) => ({
  distribute: (text: string, x: Parameters<typeof distribute>[1] = {}) => distribute(text, { configDir: d.configDir, reconnectPauseMs: 10, ...o, ...x }),
  result: (id: string) => result(id, { configDir: d.configDir, reconnectPauseMs: 10, ...o }),
});
/** Resolves once the daemon has received a watch request (the call is held there). Fails loudly instead of hanging. */
async function untilWatching(d: FakeDaemon): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (d.requests.some((q) => q.command === 'distributeWatch')) {
      return;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the SDK never sent a distributeWatch request');
}
const failure = async (p: Promise<unknown>): Promise<MachineDistributeError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(MachineDistributeError);
    return e as MachineDistributeError;
  }
  throw new Error('expected the call to reject');
};

describe('distribute', () => {
  it('submits, then asks again with the last revision until final, and resolves with the result', async () => {
    const d = await start(scripted([watchAnswer(1, { phase: 'deciding', index: undefined, machines: [], reason: 'waiting for a quorum' }), watchAnswer(2), finalAnswer(3)]));
    const progress: Progress[] = [];
    const r = await machine(d).distribute('<@queue> push build.done', { stdin: 'body', onProgress: (p) => progress.push(p) });

    expect(d.requests.map((q) => q.command)).toEqual(['distributeSubmit', 'distributeWatch', 'distributeWatch', 'distributeWatch']);
    expect(d.requests[0]?.payload).toEqual({ protocol: '1.1.0', text:'<@queue> push build.done', stdin: 'body' });
    expect(d.requests.slice(1).map((q) => q.payload)).toEqual([
      { protocol: '1.1.0', id: 'p1', revision:0, watcher: expect.any(String) },
      { protocol: '1.1.0', id: 'p1', revision:1, watcher: expect.any(String) },
      { protocol: '1.1.0', id: 'p1', revision:2, watcher: expect.any(String) },
    ]);
    // one identity per call, not per request
    expect(new Set(d.requests.slice(1).map((q) => (q.payload as { watcher: string }).watcher)).size).toBe(1);
    expect(r).toMatchObject({ id: 'p1', index: 4, complete: true });
    expect(r.machines.map((x) => [x.machine, x.state])).toEqual([['alpha', 'applied'], ['beta', 'refused']]);
    expect(r.machines[1]).toMatchObject({ exit: 10, reason: 'not here', code: 'refused', divergent: false });
    expect(progress).toEqual([
      { phase: 'deciding', awaiting: [], reason: 'waiting for a quorum' },
      { phase: 'applying', awaiting: ['beta'] },
      { phase: 'final', awaiting: [] },
    ]);
  });

  it('tells the id once, as soon as the daemon accepted the command and before it waits (onSubmitted)', async () => {
    const d = await start(scripted([watchAnswer(1, { phase: 'deciding', index: undefined, machines: [], reason: 'waiting for a quorum' }), finalAnswer(2)]));
    const seen: string[] = [];
    const order: string[] = [];
    const r = await machine(d).distribute('<@queue> push x', {
      onSubmitted: (id) => {
        seen.push(id);
        order.push(`submitted after ${d.requests.length} request(s)`);
      },
    });
    expect(seen).toEqual([r.id]);
    expect(order).toEqual(['submitted after 1 request(s)']);
  });

  it('does not repeat onProgress for an answer whose revision did not move (the daemon is stopping)', async () => {
    const d = await start(scripted([watchAnswer(1), watchAnswer(1), finalAnswer(2)]));
    const progress: Progress[] = [];
    await machine(d).distribute('<@queue> push x', { onProgress: (p) => progress.push(p) });
    expect(progress.map((p) => p.phase)).toEqual(['applying', 'final']);
  });

  it('omits stdin from the request when none is given', async () => {
    const d = await start(scripted([finalAnswer(1)]));
    await machine(d).distribute('<@queue> push x');
    expect(d.requests[0]?.payload).toEqual({ protocol: '1.1.0', text:'<@queue> push x' });
  });

  it('keeps an unknown machine state failed-like, never applied, and an unknown code opaque', async () => {
    const d = await start(scripted([finalAnswer(1, { machines: [m('alpha', 'teleported', { code: 'brand-new' })] })]));
    const r = await machine(d).distribute('<@queue> push x');
    expect(r.machines[0]).toMatchObject({ state: 'failed', code: 'brand-new' });
  });

  it('holds the watch request with no timeout', async () => {
    const armed = vi.spyOn(http.ClientRequest.prototype, 'setTimeout');
    let watching: number[] = [];
    const d = await start({
      distributeSubmit: () => {
        armed.mockClear();
        return submitOk;
      },
      distributeWatch: () => {
        watching = armed.mock.calls.map((c) => c[0]);
        return finalAnswer(1);
      },
    });
    await machine(d).distribute('<@queue> push x');
    armed.mockRestore();
    expect(watching).toEqual([]);
  });

  it('accepts a held answer longer than the default 5 s request timeout of the daemon-kit client', async () => {
    const d = await start({
      distributeSubmit: () => submitOk,
      distributeWatch: () => new Promise((resolve) => setTimeout(() => resolve(finalAnswer(1)), 5500)),
    });
    await expect(machine(d).distribute('<@queue> push x')).resolves.toMatchObject({ complete: true });
  }, 20_000);

  it('ignores unknown fields of the answers (protocol MINOR)', async () => {
    const d = await start(scripted([finalAnswer(1, { shiny: 1, machines: [m('alpha', 'applied', { extra: true })] })], () => ({ ...submitOk, daemon: { ...daemonInfo, more: 1 } })));
    await expect(machine(d).distribute('<@queue> push x')).resolves.toMatchObject({ complete: true });
  });
});

describe('result(id)', () => {
  it('reads the current state with one watch from revision 0, final or not', async () => {
    const d = await start(scripted([watchAnswer(5)]));
    const r = await machine(d).result('p1');
    expect(d.requests.map((q) => q.command)).toEqual(['distributeWatch']);
    expect(r).toMatchObject({ id: 'p1', complete: false });
    expect(r.machines.map((x) => x.state)).toEqual(['applied', 'awaiting']);
  });

  it('rejects NotDecidedError for an undecided call', async () => {
    const d = await start(scripted([{ ok: true, protocol: '1.0.0', id: 'p1', revision: 2, phase: 'not-decided', final: true, complete: false, machines: [], error: { code: 'not-decided', message: 'no quorum', fix: 'wait' } }]));
    expect(await failure(machine(d).result('p1'))).toBeInstanceOf(NotDecidedError);
  });
});

describe('typed errors', () => {
  it('no daemon: DaemonNotRunningError names how to start it', async () => {
    const e = await failure(distribute('<@queue> push x', { configDir: 'C:/definitely/not/a/config/dir' }));
    expect(e).toBeInstanceOf(DaemonNotRunningError);
    expect(e.fix).toMatch(/machine startup enable/);
    expect(e.fix).toMatch(/orch restart-job machine/);
  });

  it('a daemon that does not know distributeSubmit: DaemonTooOldError says machine cli update', async () => {
    const d = await start({});
    const e = await failure(machine(d).distribute('<@queue> push x'));
    expect(e).toBeInstanceOf(DaemonTooOldError);
    expect(e.fix).toMatch(/machine cli update/);
    expect(d.requests.map((q) => q.command)).toEqual(['distributeSubmit']);
  });

  it('a daemon whose protocol major is below the SDK: DaemonTooOldError, nothing is watched', async () => {
    const d = await start(scripted([finalAnswer(1)], () => ({ ...submitOk, daemon: { ...daemonInfo, protocol: '0.9.0' } })));
    const e = await failure(machine(d).distribute('<@queue> push x'));
    expect(e).toBeInstanceOf(DaemonTooOldError);
    expect(e.fix).toMatch(/machine cli update/);
  });

  it('a daemon whose accepts excludes the SDK: SdkTooOldError names the package', async () => {
    const d = await start(scripted([finalAnswer(1)], () => ({ ...submitOk, daemon: { ...daemonInfo, protocol: '2.0.0', accepts: '>=2.0.0 <3.0.0' } })));
    const e = await failure(machine(d).distribute('<@queue> push x'));
    expect(e).toBeInstanceOf(SdkTooOldError);
    expect(e.fix).toMatch(/@wadeck-app\/machine-distribute-client/);
  });

  it.each([
    ['not-allowed', NotAllowedError],
    ['command-too-large', CommandTooLargeError],
    ['invalid-command', InvalidCommandError],
    ['sdk-too-old', SdkTooOldError],
    ['daemon-too-old', DaemonTooOldError],
    ['starting', StartingError],
    ['precheck-failed', DistributeRefusedError],
    ['submit-failed', DistributeRefusedError],
    ['invalid-request', DistributeRefusedError],
    ['too-many-watchers', DistributeRefusedError],
    ['brand-new-code', DistributeRefusedError],
  ])('submit refused with %s rejects with its class and the daemon cause and fix', async (code, cls) => {
    const d = await start({ distributeSubmit: () => refusal(code) });
    const e = await failure(machine(d).distribute('<@queue> push x'));
    expect(e).toBeInstanceOf(cls);
    expect(e.code).toBe(code);
    expect(getErrorMessage(e)).toContain(`message of ${code}`);
    expect(e.fix).toContain(`fix for ${code}`);
  });

  it('a refused watch names the id (unknown-await)', async () => {
    const d = await start({ distributeSubmit: () => submitOk, distributeWatch: () => refusal('unknown-await') });
    const e = await failure(machine(d).distribute('<@queue> push x'));
    expect(e).toBeInstanceOf(DistributeRefusedError);
    expect(e.id).toBe('p1');
  });

  it.each(['not-decided', 'failed'])('phase %s rejects NotDecidedError with the id: the outcome is unknown, do not resubmit blindly', async (phase) => {
    const d = await start(scripted([{ ok: true, protocol: '1.0.0', id: 'p1', revision: 2, phase, final: true, complete: false, machines: [], error: { code: phase === 'failed' ? 'not-decided-after-attempts' : 'not-decided', message: 'no quorum reached', fix: 'check the other machines' } }]));
    const e = await failure(machine(d).distribute('<@queue> push x'));
    expect(e).toBeInstanceOf(NotDecidedError);
    expect(e.id).toBe('p1');
    expect(getErrorMessage(e)).toContain('no quorum reached');
    expect(e.fix).toMatch(/result\(.p1.\)/);
    expect(e.fix).toMatch(/not resubmit|do not resubmit/i);
  });

  it('a malformed answer is a loud BadAnswer error', async () => {
    const d = await start({ distributeSubmit: () => ({ nope: true }) });
    const e = await failure(machine(d).distribute('<@queue> push x'));
    expect(e.code).toBe('bad-answer');
    expect(getErrorMessage(e)).toMatch(/distributeSubmit/);
  });
});

describe('abort', () => {
  it('an already aborted signal sends nothing', async () => {
    const d = await start(scripted([finalAnswer(1)]));
    const ac = new AbortController();
    ac.abort();
    const e = await failure(machine(d).distribute('<@queue> push x', { signal: ac.signal }));
    expect(e).toBeInstanceOf(AbortedError);
    expect(getErrorMessage(e)).toMatch(/nothing was submitted/);
    expect(d.requests).toHaveLength(0);
  });

  it('aborting during the wait rejects at once with the id and says the command is NOT cancelled', async () => {
    const d = await start({ distributeSubmit: () => submitOk, distributeWatch: () => new Promise(() => undefined) });
    const ac = new AbortController();
    const p = machine(d).distribute('<@queue> push x', { signal: ac.signal });
    await untilWatching(d);
    ac.abort();
    const e = await failure(p);
    expect(e).toBeInstanceOf(AbortedError);
    expect(e.id).toBe('p1');
    expect(getErrorMessage(e)).toMatch(/NOT cancelled/);
    expect(e.fix).toMatch(/result\(.p1.\)/);
  });

  it('an abort releases the held request: its connection closes, nothing keeps the caller process alive', async () => {
    let closed: Promise<unknown> | undefined;
    const end = http.ClientRequest.prototype.end;
    const spy = vi.spyOn(http.ClientRequest.prototype, 'end').mockImplementation(function (this: http.ClientRequest, ...args: unknown[]) {
      if (this.path === '/distributeWatch') {
        closed = once(this, 'close');
      }
      return end.apply(this, args as Parameters<typeof end>);
    });
    let release: () => void = () => undefined;
    const d = await start({
      distributeSubmit: () => submitOk,
      distributeWatch: () => new Promise((resolve) => (release = () => resolve(watchAnswer(1)))),
      distributeRelease: () => {
        release();
        return { ok: true };
      },
    });
    const ac = new AbortController();
    const p = machine(d).distribute('<@queue> push x', { signal: ac.signal });
    await untilWatching(d);
    ac.abort();
    expect(await failure(p)).toBeInstanceOf(AbortedError);
    await closed;
    spy.mockRestore();
    const watcher = (d.requests[1]?.payload as { watcher: string }).watcher;
    expect(d.requests.at(-1)).toEqual({ command: 'distributeRelease', payload: { protocol: '1.1.0', watcher } });
  });

  it('a release the daemon cannot do is a warning with the fix, the call still rejects AbortedError', async () => {
    const warned = once(process, 'warning');
    const d = await start({ distributeSubmit: () => submitOk, distributeWatch: () => new Promise(() => undefined) });
    const ac = new AbortController();
    const p = machine(d).distribute('<@queue> push x', { signal: ac.signal });
    await untilWatching(d);
    ac.abort();
    expect(await failure(p)).toBeInstanceOf(AbortedError);
    expect(String((await warned)[0])).toMatch(/distributeRelease.*machine cli update/s);
  });

  it('an abort between two watches sends no further watch', async () => {
    const ac = new AbortController();
    const d = await start(scripted([finalAnswer(1)]));
    const e = await failure(machine(d).distribute('<@queue> push x', { signal: ac.signal, onSubmitted: () => ac.abort() }));
    expect(e).toBeInstanceOf(AbortedError);
    expect(d.requests.map((q) => q.command)).toEqual(['distributeSubmit']);
  });

  it('aborting while the daemon takes the command says it may have been submitted', async () => {
    const d = await start({ distributeSubmit: () => new Promise(() => undefined) });
    const ac = new AbortController();
    const p = machine(d).distribute('<@queue> push x', { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    const e = await failure(p);
    expect(e).toBeInstanceOf(AbortedError);
    expect(e.id).toBeUndefined();
    expect(getErrorMessage(e)).toMatch(/may have been submitted/);
  });

  it('aborting during the pause of a reconnect rejects at once', async () => {
    const d = await start({ distributeSubmit: () => submitOk, distributeWatch: () => new Promise(() => undefined) });
    const ac = new AbortController();
    const p = distribute('<@queue> push x', { configDir: d.configDir, reconnectPauseMs: 60_000, reconnectGraceMs: 120_000, signal: ac.signal });
    // the first watch is the held request; the daemon dies, the SDK pauses before re-asking
    await untilWatching(d);
    await d.stop();
    setTimeout(() => ac.abort(), 200);
    expect(await failure(p)).toBeInstanceOf(AbortedError);
  });
});

describe('reconnect', () => {
  it('a daemon restart during the wait: the SDK re-asks with the same id and revision and resolves', async () => {
    let entered: () => void = () => undefined;
    const held = new Promise<void>((r) => (entered = r));
    const d = await start({
      distributeSubmit: () => submitOk,
      distributeWatch: (payload) => {
        const p = payload as { revision: number };
        if (p.revision === 0) {
          return watchAnswer(1);
        }
        entered();
        return new Promise(() => undefined);
      },
    });
    const p = machine(d, { reconnectGraceMs: 10_000 }).distribute('<@queue> push x');
    await held;
    await d.restart({ distributeWatch: (payload) => finalAnswer((payload as { revision: number }).revision + 1) });
    await expect(p).resolves.toMatchObject({ id: 'p1', complete: true });
    expect(d.requests.at(-1)?.payload).toEqual({ protocol: '1.1.0', id: 'p1', revision:1, watcher: expect.any(String) });
  });

  it('a daemon that stays away longer than the grace: DaemonLostError with the id and the way to read the result', async () => {
    const d = await start({ distributeSubmit: () => submitOk, distributeWatch: () => new Promise(() => undefined) });
    const p = machine(d, { reconnectGraceMs: 300 }).distribute('<@queue> push x');
    await untilWatching(d);
    await d.stop();
    const e = await failure(p);
    expect(e).toBeInstanceOf(DaemonLostError);
    expect(e.id).toBe('p1');
    expect(e.fix).toMatch(/result\(.p1.\)/);
  });

  it('"starting" during the wait is retried like a lost connection', async () => {
    const d = await start(scripted([refusal('starting'), refusal('starting'), finalAnswer(1)]));
    await expect(machine(d, { reconnectGraceMs: 10_000 }).distribute('<@queue> push x')).resolves.toMatchObject({ complete: true });
  });

  it('the grace restarts after an answer: two short outages do not add up', async () => {
    let calls = 0;
    const d = await start({
      distributeSubmit: () => submitOk,
      distributeWatch: () => {
        calls++;
        if (calls === 1 || calls === 3) {
          return refusal('starting');
        }
        return calls === 2 ? watchAnswer(calls) : finalAnswer(calls);
      },
    });
    await expect(machine(d, { reconnectGraceMs: 1000 }).distribute('<@queue> push x')).resolves.toMatchObject({ complete: true });
  });
});

describe('a message to an actor', () => {
  const queues = { ok: true, actors: [{ actor: 'task', running: false, queued: 2, head: { id: 'p0', attempts: 1 }, phase: 'blocked', block: { code: 'failed', reason: 'boom' } }] };

  it('asks the daemon for its actor queues BEFORE submitting, then sends actor and stdin', async () => {
    const d = await start({ ...scripted([finalAnswer(1)]), actorStatus: () => queues });
    await expect(machine(d).distribute('task create', { actor: 'task', stdin: '{}' })).resolves.toMatchObject({ id: 'p1' });
    expect(d.requests.map((q) => q.command)).toEqual(['actorStatus', 'distributeSubmit', 'distributeWatch']);
    expect(d.requests[1]?.payload).toEqual({ protocol: '1.1.0', text:'task create', stdin: '{}', actor: 'task' });
  });

  it('passes the warnings of the submit to the caller: with the id at once, and in the result', async () => {
    const warnings = ['beta would not allow it yet'];
    const d = await start({ ...scripted([finalAnswer(1)], () => ({ ...submitOk, warnings })), actorStatus: () => queues });
    const seen: unknown[] = [];
    const r = await machine(d).distribute('task create', { actor: 'task', onSubmitted: (id, w) => seen.push([id, w]) });
    expect(seen).toEqual([['p1', warnings]]);
    expect(r.warnings).toEqual(warnings);
  });

  it('a daemon without actors never gets the message: DaemonTooOldError, nothing submitted', async () => {
    const d = await start(scripted([finalAnswer(1)]));
    const e = await failure(machine(d).distribute('task create', { actor: 'task' }));
    expect(e).toBeInstanceOf(DaemonTooOldError);
    expect(getErrorMessage(e)).toMatch(/nothing was submitted/);
    expect(e.fix).toMatch(/machine cli update/);
    expect(d.requests.map((q) => q.command)).toEqual(['actorStatus']);
  });

  it('a daemon still starting: StartingError, nothing submitted', async () => {
    const d = await start({ ...scripted([finalAnswer(1)]), actorStatus: () => ({ ok: false, message: 'the daemon is still starting: ask again in a moment' }) });
    expect(await failure(machine(d).distribute('task create', { actor: 'task' }))).toBeInstanceOf(StartingError);
    expect(d.requests.map((q) => q.command)).toEqual(['actorStatus']);
  });

  it('aborting during the actor check says nothing was submitted', async () => {
    const d = await start({ actorStatus: () => new Promise(() => undefined) });
    const ac = new AbortController();
    const p = machine(d).distribute('task create', { actor: 'task', signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    expect(getErrorMessage(await failure(p))).toMatch(/nothing was submitted/);
  });

  it('keeps the states blocked, unavailable and ignored, the blocking id, the reason as received, and marks the calling machine', async () => {
    const machines = [
      m('alpha', 'blocked', { blockedOn: 'p0', reason: 'actor "task" is blocked' }),
      m('beta', 'unavailable', { blockedOn: 'p1', reason: 'no session' }),
      m('gamma', 'ignored', { reason: '  not for me  ' }),
    ];
    const d = await start(scripted([finalAnswer(1, { machines, self: 'u-beta' })]));
    const r = await machine(d).distribute('<@queue> push x');
    expect(r.machines.map((x) => [x.state, x.blockedOn, x.reason, x.self])).toEqual([
      ['blocked', 'p0', 'actor "task" is blocked', false],
      ['unavailable', 'p1', 'no session', true],
      ['ignored', undefined, '  not for me  ', false],
    ]);
  });

  it('leaves `self` absent when the daemon does not say which machine it is', async () => {
    const d = await start(scripted([finalAnswer(1)]));
    const r = await machine(d).distribute('<@queue> push x');
    expect(r.machines[0]).not.toHaveProperty('self');
  });

  it('actorQueues returns the queues of this machine', async () => {
    const d = await start({ actorStatus: () => queues });
    await expect(actorQueues({ configDir: d.configDir })).resolves.toEqual(queues.actors);
  });

  it('actorQueues on a daemon without actors: DaemonTooOldError', async () => {
    const d = await start({});
    expect(await failure(actorQueues({ configDir: d.configDir }))).toBeInstanceOf(DaemonTooOldError);
  });
});

describe('a message with attachments', () => {
  const queues = { ok: true, actors: [] };
  const store = { ok: true, files: 0, bytes: 0, maxBytes: 209715200, keepDays: 30, waiting: [], lost: [] };

  it('asks the daemon for its attachment store BEFORE submitting, then sends absolute paths', async () => {
    const d = await start({ ...scripted([finalAnswer(1)]), actorStatus: () => queues, blobStatus: () => store });
    await machine(d).distribute('report', { actor: 'task', attachments: [{ path: 'notes.txt' }, { path: resolve('log.bin'), name: 'run.log' }] });
    expect(d.requests.map((q) => q.command)).toEqual(['actorStatus', 'blobStatus', 'distributeSubmit', 'distributeWatch']);
    expect(d.requests[2]?.payload).toEqual({ protocol: '1.1.0', text: 'report', actor: 'task', attachments: [{ path: resolve('notes.txt') }, { path: resolve('log.bin'), name: 'run.log' }] });
  });

  it('a daemon without attachments never gets the message: DaemonTooOldError, nothing submitted', async () => {
    const d = await start({ ...scripted([finalAnswer(1)]), actorStatus: () => queues });
    const e = await failure(machine(d).distribute('report', { actor: 'task', attachments: [{ path: 'notes.txt' }] }));
    expect(e).toBeInstanceOf(DaemonTooOldError);
    expect(e.message).toContain('nothing was submitted');
    expect(e.fix).toContain('machine cli update');
    expect(d.requests.map((q) => q.command)).toEqual(['actorStatus', 'blobStatus']);
  });

  it.each(['attachments-need-actor', 'attachment-invalid', 'attachments-too-large', 'attachment-store-full', 'attachments-unsupported'])('the refusal %s is an AttachmentError with the cause and the fix', async (code) => {
    const d = await start({ ...scripted([finalAnswer(1)], () => refusal(code)), actorStatus: () => queues, blobStatus: () => store });
    const e = await failure(machine(d).distribute('report', { actor: 'task', attachments: [{ path: 'notes.txt' }] }));
    expect(e).toBeInstanceOf(AttachmentError);
    expect([e.code, e.message, e.fix]).toEqual([code, `message of ${code}`, `fix for ${code}`]);
  });
});

describe('surface', () => {
  it('exports plain functions, no instance factory', async () => {
    const sdk: Record<string, unknown> = { ...(await import('./index.js')) };
    expect(typeof sdk['distribute']).toBe('function');
    expect(typeof sdk['result']).toBe('function');
    expect(sdk['createMachine']).toBeUndefined();
  });
});
