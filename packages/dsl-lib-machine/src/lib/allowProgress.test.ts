import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_POLL_MS, HOLD_TIMEOUT_MS, elapsedText, initialProgress, noConfirmationMessage, percentOf, reduceProgress, startHoldPolling, signedHeadline, stepsOf, summaryOf, type HoldPollAnswer, type ProgressRecord } from './allowProgress.js';

// The progress after "Sign and allow" (decision 86): every step is driven by a REAL event (the signature, the answer of the daemon about the delivery, the
// end of the hold that the target reported). A success is never shown without the end of the hold.

const T0 = 1_000_000;
const held = (over: Partial<ProgressRecord> = {}): ProgressRecord => ({ ...initialProgress({ machineName: 'thinkcentre', held: true, now: T0 }), ...over });
const labels = (r: ProgressRecord, now = T0) => stepsOf(r, now).map((s) => `${s.state}:${s.label}`);
const direct = { ok: true as const, delivery: 'direct' as const, target: { uuid: 'u', name: 'thinkcentre' }, version: 1, direct: { outcome: 'installed' as const, ms: 412 }, deliveryText: { tone: 'success' as const, text: 'Delivered directly to thinkcentre (installed, 0.4 s)' } };
const inbox = { ok: true as const, delivery: 'inbox' as const, target: { uuid: 'u', name: 'thinkcentre' }, version: 1, deliveryText: { tone: 'warning' as const, text: 'thinkcentre is not reachable directly: stored in the relay inbox, ...' } };

describe('steps of the progress', () => {
  it('before anything: signing is the active step, nothing else is done', () => {
    expect(labels(held())).toEqual(['active:Signing', 'pending:Delivering', 'pending:thinkcentre installs the policy', 'pending:The held command is released']);
    expect(percentOf(held())).toBe(0);
  });

  it('the signing summary (what was signed, short and full) is kept on the record, absent when the event has none', () => {
    const summary = { short: 'allowed once', full: 'sh "ls" on desktop, allowed once' };
    expect(reduceProgress(held(), { type: 'signed', summary }, T0 + 1000).signedSummary).toEqual(summary);
    expect(reduceProgress(held(), { type: 'signed' }, T0).signedSummary).toBeUndefined();
  });

  it('signed, delivery not answered yet: the delivery is the active step', () => {
    const r = reduceProgress(held(), { type: 'signed' }, T0 + 1000);
    expect(labels(r, T0 + 1000)).toEqual(['done:Signed', 'active:Delivering', 'pending:thinkcentre installs the policy', 'pending:The held command is released']);
    expect(percentOf(r)).toBe(25);
  });

  it('delivered directly and installed: steps 2 and 3 are done at once (the target said installed), the release is awaited', () => {
    const r = reduceProgress(reduceProgress(held(), { type: 'signed' }, T0 + 1000), { type: 'result', result: direct }, T0 + 1400);
    expect(labels(r, T0 + 1400)).toEqual(['done:Signed', 'done:Delivered directly to thinkcentre', 'done:thinkcentre installed the policy', 'active:Waiting for the held command to be released']);
    expect(percentOf(r)).toBe(75);
  });

  it('stored in the relay: step 3 is waiting, and says how long it can take', () => {
    const r = reduceProgress(reduceProgress(held(), { type: 'signed' }, T0 + 1000), { type: 'result', result: inbox }, T0 + 1400);
    const steps = stepsOf(r, T0 + 1400);
    expect(steps.map((s) => `${s.state}:${s.label}`)).toEqual(['done:Signed', 'done:Stored on the relay', 'active:thinkcentre installs the policy', 'pending:The held command is released']);
    expect(steps[2]?.detail).toMatch(/next inbox poll.*60 s.*5 s while it holds a request/);
    expect(percentOf(r)).toBe(50);
  });

  it('the end of the hold reported as allowed completes every step: this is the only success', () => {
    let r = reduceProgress(held(), { type: 'signed' }, T0 + 1000);
    r = reduceProgress(r, { type: 'result', result: inbox }, T0 + 1400);
    r = reduceProgress(r, { type: 'hold', answer: { state: 'ended', outcome: 'allowed' } }, T0 + 7000);
    expect(labels(r, T0 + 7000)).toEqual(['done:Signed', 'done:Stored on the relay', 'done:thinkcentre installed the policy', 'done:The held command was released']);
    expect(percentOf(r)).toBe(100);
    expect(r.finishedAt).toBe(T0 + 7000);
  });

  it('a delivery that said installed is NOT a success by itself: without the end notice the last step is still active', () => {
    const r = reduceProgress(reduceProgress(held(), { type: 'signed' }, T0), { type: 'result', result: direct }, T0);
    expect(stepsOf(r, T0)[3]?.state).toBe('active');
    expect(percentOf(r)).toBeLessThan(100);
  });

  it.each([
    ['denied', /denied/],
    ['deadline', /wait ended|deadline/],
    ['disconnected', /caller disconnected/],
    ['refused', /refused/],
    ['revoked', /revoked/],
  ] as const)('an end with the outcome %s is a failure of the last step, with the cause', (outcome, text) => {
    let r = reduceProgress(held(), { type: 'signed' }, T0);
    r = reduceProgress(r, { type: 'result', result: direct }, T0);
    r = reduceProgress(r, { type: 'hold', answer: { state: 'ended', outcome } }, T0 + 2000);
    const last = stepsOf(r, T0 + 2000)[3];
    expect(last?.state).toBe('failed');
    expect(`${last?.label} ${last?.detail}`).toMatch(text);
    expect(percentOf(r)).toBeLessThan(100);
    expect(r.finishedAt).toBe(T0 + 2000);
  });

  it('after 3 minutes without the end: the honest message, never a success', () => {
    let r = reduceProgress(held(), { type: 'signed' }, T0);
    r = reduceProgress(r, { type: 'result', result: inbox }, T0);
    r = reduceProgress(r, { type: 'timeout' }, T0 + HOLD_TIMEOUT_MS);
    const steps = stepsOf(r, T0 + HOLD_TIMEOUT_MS);
    expect(steps[3]?.state).toBe('failed');
    expect(steps[3]?.detail).toBe('no confirmation from thinkcentre: it may be offline, or it runs an older build: check machine requests thinkcentre');
    expect(noConfirmationMessage('thinkcentre')).toBe(steps[3]?.detail);
    expect(percentOf(r)).toBeLessThan(100);
  });

  it('a request nobody waits for (not held) has three steps and never claims a release', () => {
    let r = reduceProgress(initialProgress({ machineName: 'thinkcentre', held: false, now: T0 }), { type: 'signed' }, T0);
    r = reduceProgress(r, { type: 'result', result: direct }, T0);
    expect(labels(r)).toEqual(['done:Signed', 'done:Delivered directly to thinkcentre', 'done:thinkcentre installed the policy']);
    expect(percentOf(r)).toBe(100);
  });

  it('a request held on THIS machine: the target is this machine, installed here, and the local hold gives the end', () => {
    let r = reduceProgress(initialProgress({ machineName: 'desktop', held: true, now: T0 }), { type: 'signed' }, T0);
    r = reduceProgress(r, { type: 'result', result: { ok: true, delivery: 'installed', target: { uuid: 'u', name: 'desktop' }, version: 1, deliveryText: { tone: 'success', text: 'Installed on desktop (this machine)' } } }, T0);
    expect(labels(r)).toEqual(['done:Signed', 'done:Installed on desktop (this machine)', 'done:desktop installed the policy', 'active:Waiting for the held command to be released']);
  });

  it('a failure of the post is a failure of the delivery step, with the message', () => {
    let r = reduceProgress(held(), { type: 'signed' }, T0);
    r = reduceProgress(r, { type: 'failed', message: 'the relay did not store it' }, T0 + 500);
    const steps = stepsOf(r, T0 + 500);
    expect(steps[1]).toMatchObject({ state: 'failed', detail: 'the relay did not store it' });
    expect(r.finishedAt).toBe(T0 + 500);
  });
});

describe('elapsed time', () => {
  it('counts from the click and freezes at the end', () => {
    const r = held();
    expect(elapsedText(r, T0 + 4000)).toBe('4 s');
    const done = reduceProgress(reduceProgress(r, { type: 'signed' }, T0), { type: 'hold', answer: { state: 'ended', outcome: 'allowed' } }, T0 + 9000);
    expect(elapsedText(done, T0 + 60_000)).toBe('9 s');
    expect(elapsedText(held(), T0 + 125_000)).toBe('2 min 5 s');
  });
});

describe('polling the daemon', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(answers: Array<HoldPollAnswer | Error>) {
    const asked: string[] = [];
    let i = 0;
    const updates: Array<{ type: string; answer?: HoldPollAnswer; message?: string }> = [];
    const stop = startHoldPolling({
      get: async (path) => {
        asked.push(path);
        const a = answers[Math.min(i++, answers.length - 1)];
        if (a instanceof Error) {
          throw a;
        }
        return a;
      },
      machine: 'self',
      id: '3f1c2d3e-4a5b-4c6d-8e7f-000000000001',
      now: () => Date.now(),
      onEvent: (e) => void updates.push(e as never),
    });
    return { asked, updates, stop };
  }

  it('asks at once, then every 2 s, and stops at the end of the hold', async () => {
    const w = setup([{ state: 'held' }, { state: 'held' }, { state: 'ended', outcome: 'allowed' }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.asked).toEqual(['/hold-progress/self/3f1c2d3e-4a5b-4c6d-8e7f-000000000001']);
    await vi.advanceTimersByTimeAsync(HOLD_POLL_MS);
    await vi.advanceTimersByTimeAsync(HOLD_POLL_MS);
    expect(w.asked).toHaveLength(3);
    expect(w.updates.at(-1)).toMatchObject({ type: 'hold', answer: { state: 'ended', outcome: 'allowed' } });
    await vi.advanceTimersByTimeAsync(10 * HOLD_POLL_MS);
    expect(w.asked).toHaveLength(3);
  });

  it('gives up after 3 minutes with a timeout event, and asks no more', async () => {
    const w = setup([{ state: 'unknown' }]);
    await vi.advanceTimersByTimeAsync(HOLD_TIMEOUT_MS + HOLD_POLL_MS);
    expect(w.updates.at(-1)).toEqual({ type: 'timeout' });
    const asked = w.asked.length;
    await vi.advanceTimersByTimeAsync(10 * HOLD_POLL_MS);
    expect(w.asked).toHaveLength(asked);
  });

  it('an error of the daemon is reported once as an event and the polling goes on', async () => {
    const w = setup([new Error('daemon unreachable'), { state: 'ended', outcome: 'allowed' }]);
    await vi.advanceTimersByTimeAsync(HOLD_POLL_MS + 10);
    expect(w.updates.map((u) => u.type)).toEqual(['poll-error', 'hold']);
  });

  it('stop() ends the polling', async () => {
    const w = setup([{ state: 'held' }]);
    await vi.advanceTimersByTimeAsync(0);
    w.stop();
    await vi.advanceTimersByTimeAsync(10 * HOLD_POLL_MS);
    expect(w.asked).toHaveLength(1);
  });
});

describe('the short labels of the stepper', () => {
  it('Signed - Delivered - Installed - Released, and Stored when the relay holds the document', () => {
    expect(stepsOf(held(), T0).map((s) => s.short)).toEqual(['Signed', 'Delivered', 'Installed', 'Released']);
    const r = reduceProgress(reduceProgress(held(), { type: 'signed' }, T0), { type: 'result', result: inbox }, T0);
    expect(stepsOf(r, T0).map((s) => s.short)).toEqual(['Signed', 'Stored', 'Installed', 'Released']);
  });

  it('the details of the steps stay one short sentence: the delivery cause is not copied into the step', () => {
    const r = reduceProgress(reduceProgress(held(), { type: 'signed' }, T0), { type: 'result', result: inbox }, T0);
    expect(stepsOf(r, T0)[1]?.detail).toBeUndefined();
    let ended = reduceProgress(r, { type: 'hold', answer: { state: 'ended', outcome: 'deadline' } }, T0 + 1000);
    expect(stepsOf(ended, T0)[3]?.detail?.length).toBeLessThan(60);
    ended = reduceProgress(r, { type: 'hold', answer: { state: 'ended', outcome: 'denied' } }, T0 + 1000);
    expect(stepsOf(ended, T0)[3]?.detail).toBe('denied: nothing ran');
  });
});

describe('an Allow whose command could not start', () => {
  const failure = { reason: 'cannot-run', message: 'shell "sh" is not supported on Windows: use "cmd" or "ps" in the policy entry' };
  const ended = (): ProgressRecord => {
    let r = reduceProgress(held(), { type: 'signed' }, T0);
    r = reduceProgress(r, { type: 'result', result: direct }, T0);
    return reduceProgress(r, { type: 'hold', answer: { state: 'ended', outcome: 'refused', ...failure } }, T0 + 2000);
  };

  it('ends at once, not released, and the card names the refusal of the daemon with its fix', () => {
    const last = stepsOf(ended(), T0 + 2000)[3];
    expect(last?.state).toBe('failed');
    expect(last?.detail).toMatch(/cannot-run/);
    expect(last?.detail).toMatch(/not supported on Windows.*use "cmd" or "ps"/);
    const s = summaryOf(ended(), T0 + 2000);
    expect(s).toMatchObject({ tone: 'danger', text: 'Not released', finished: true, succeeded: false });
    expect(s.cause).toMatch(/cannot-run: shell "sh" is not supported on Windows/);
  });

  it('is read from the answer of the daemon (the polling passes the cause through)', async () => {
    const answers: unknown[] = [{ state: 'ended', outcome: 'refused', ...failure }];
    const events: unknown[] = [];
    startHoldPolling({ get: async () => answers.shift(), machine: 'self', id: 'aaaa1111', now: () => 0, onEvent: (e) => events.push(e) });
    await new Promise((r) => setTimeout(r, 5));
    expect(events).toEqual([{ type: 'hold', answer: { state: 'ended', outcome: 'refused', ...failure } }]);
  });

  it('a refusal without a cause (an older target, a remote machine) keeps the generic text', () => {
    let r = reduceProgress(held(), { type: 'signed' }, T0);
    r = reduceProgress(r, { type: 'result', result: direct }, T0);
    r = reduceProgress(r, { type: 'hold', answer: { state: 'ended', outcome: 'refused' } }, T0 + 2000);
    expect(stepsOf(r, T0)[3]?.detail).toBe('the target refused it after all: nothing ran');
  });
});

describe('summaryOf: the one line a finished or running request is read from', () => {
  const signed = (r: ProgressRecord) => reduceProgress(r, { type: 'signed' }, T0);
  const withResult = (r: ProgressRecord, result: typeof direct | typeof inbox) => reduceProgress(r, { type: 'result', result }, T0 + 400);

  it.each([
    ['signing', () => held(), 'Signing'],
    ['delivering', () => signed(held()), 'Delivering'],
    ['waiting for the install', () => withResult(signed(held()), inbox), 'Waiting for the install'],
    ['waiting for the release', () => withResult(signed(held()), direct), 'Waiting for the release'],
  ])('while running (%s) the tone is active and nothing is finished', (_name, make, text) => {
    const s = summaryOf(make(), T0);
    expect(s).toMatchObject({ tone: 'active', text, finished: false, succeeded: false, retryable: false });
  });

  it('offline (signed and recorded here, target unreachable): a WARNING "Not delivered yet", finished at once even for a held request, never a success and never a failure', () => {
    const offline = { ok: true as const, delivery: 'offline' as const, target: { uuid: 'u', name: 'thinkcentre' }, version: 1, fallback: { code: 'unreachable', cause: 'connect timed out' }, deliveryText: { tone: 'warning' as const, text: 'Signed and recorded here (version 1), not delivered yet: thinkcentre cannot be reached (connect timed out). It gets the policy when you run `machine admin distribute --policy f` while it is online' } };
    const r = withResult(signed(held()), offline as never);
    expect(r.finishedAt).toBe(T0 + 400);
    expect(labels(r, T0 + 400)).toEqual(['done:Signed', 'skipped:Signed and recorded here, not delivered: thinkcentre is offline', 'skipped:thinkcentre installs the policy when it receives it', 'skipped:The held command is not released']);
    expect(stepsOf(r, T0)[1]?.short).toBe('Not delivered');
    expect(summaryOf(r, T0)).toMatchObject({ tone: 'warning', text: 'Not delivered yet', finished: true, succeeded: false, retryable: false, delivery: { tone: 'warning', text: 'Not delivered yet (thinkcentre is offline)', cause: 'connect timed out' } });
  });

  it('Retry delivery that delivered (#279): the offline result becomes a direct delivery, the target installed it, nobody is awaited: Installed, a success, never "Released"', () => {
    const offline = { ok: true as const, delivery: 'offline' as const, target: { uuid: 'u', name: 'thinkcentre' }, version: 1, fallback: { code: 'unreachable', cause: 'connect timed out' }, deliveryText: { tone: 'warning' as const, text: 'Signed and recorded here, not delivered yet' } };
    const r = reduceProgress(withResult(signed(held()), offline as never), { type: 'redelivered' }, T0 + 9000);
    expect(r.result).toMatchObject({ delivery: 'direct', version: 1, target: { uuid: 'u', name: 'thinkcentre' } });
    expect(r.result?.fallback).toBeUndefined();
    expect(r.result?.deliveryText).toBeUndefined();
    expect(r.held).toBe(false);
    expect(labels(r, T0 + 9000)).toEqual(['done:Signed', 'done:Delivered directly to thinkcentre', 'done:thinkcentre installed the policy']);
    expect(summaryOf(r, T0)).toMatchObject({ tone: 'success', text: 'Installed', succeeded: true, retryable: false });
  });

  it('released: the only success', () => {
    const r = reduceProgress(withResult(signed(held()), direct), { type: 'hold', answer: { state: 'ended', outcome: 'allowed' } }, T0 + 2000);
    expect(summaryOf(r, T0)).toMatchObject({ tone: 'success', text: 'Released', finished: true, succeeded: true, retryable: false });
  });

  it('a request nobody waits for ends with Installed', () => {
    let r = reduceProgress(initialProgress({ machineName: 'thinkcentre', held: false, now: T0 }), { type: 'signed' }, T0);
    r = withResult(r, direct);
    expect(summaryOf(r, T0)).toMatchObject({ tone: 'success', text: 'Installed', succeeded: true });
  });

  it('the delivery fact rides along once the daemon answered (short line, cause on its own line)', () => {
    const skewed = { ...inbox, fallback: { code: 'refused', cause: "thinkcentre's clock is 3 min behind this machine (its time 10:00:00, this machine 10:03:00): fix its time sync (x)" } };
    const s = summaryOf(withResult(signed(held()), skewed), T0);
    expect(s.delivery?.text).toBe('Stored on the relay (direct delivery refused: clock 3 min behind)');
    expect(summaryOf(signed(held()), T0).delivery).toBeUndefined();
  });

  it('a failed signature or post is a danger with the message as the cause, and Allow again is offered', () => {
    const before = reduceProgress(held(), { type: 'failed', message: 'wrong passphrase: nothing was signed' }, T0 + 300);
    expect(summaryOf(before, T0)).toMatchObject({ tone: 'danger', text: 'Signing failed', cause: 'wrong passphrase: nothing was signed', finished: true, succeeded: false, retryable: true });
    const post = reduceProgress(signed(held()), { type: 'failed', message: 'the relay did not store it' }, T0 + 300);
    expect(summaryOf(post, T0)).toMatchObject({ tone: 'danger', text: 'Delivery failed', cause: 'the relay did not store it', retryable: true });
  });

  it('an end that is not allowed says Not released with the cause; no retry: the request is over', () => {
    const r = reduceProgress(withResult(signed(held()), direct), { type: 'hold', answer: { state: 'ended', outcome: 'denied' } }, T0 + 2000);
    expect(summaryOf(r, T0)).toMatchObject({ tone: 'danger', text: 'Not released', cause: 'denied: nothing ran', finished: true, retryable: false });
  });

  it('a timeout is Not confirmed with the actionable message', () => {
    const r = reduceProgress(withResult(signed(held()), inbox), { type: 'timeout' }, T0 + HOLD_TIMEOUT_MS);
    expect(summaryOf(r, T0)).toMatchObject({ tone: 'danger', text: 'Not confirmed', cause: noConfirmationMessage('thinkcentre'), retryable: false });
  });
});

describe('a request the target refused after all (user screenshot 124): the card says why', () => {
  const failure = { reason: 'input-not-allowed', message: 'this command is allowed without an input: its entry declares none' };
  const endedWith = (outcome: string, extra: Record<string, unknown>): ProgressRecord => {
    let r = reduceProgress(held(), { type: 'signed' }, T0);
    r = reduceProgress(r, { type: 'result', result: direct }, T0);
    return reduceProgress(r, { type: 'hold', answer: { state: 'ended', outcome, ...extra } as never }, T0 + 2000);
  };
  it('names the reason and the message, in one sentence', () => {
    const last = stepsOf(endedWith('refused', failure), T0 + 2000)[3];
    expect(last?.detail).toBe('the target refused it after all: input-not-allowed: this command is allowed without an input: its entry declares none');
    expect(summaryOf(endedWith('refused', failure), T0 + 2000).cause).toContain('input-not-allowed: this command is allowed without an input');
  });
  it('says it for every ended outcome that has a reason', () => {
    expect(stepsOf(endedWith('deadline', { reason: 'not-listed', message: 'm' }), T0 + 2000)[3]?.detail).toBe('the deadline of the caller passed: not-listed: m');
    expect(stepsOf(endedWith('revoked', { reason: 'peer-revoked', message: 'm' }), T0 + 2000)[3]?.detail).toBe('the caller was revoked on the target: peer-revoked: m');
  });
  it('without a reason the generic text stays', () => {
    expect(stepsOf(endedWith('refused', {}), T0 + 2000)[3]?.detail).toBe('the target refused it after all: nothing ran');
  });
});

// The collapsed card (user feedback 2026-12-06): the lifetime is a muted secondary phrase, concise.
describe('signedHeadline', () => {
  it('drops the explanation of a permanent lifetime and keeps every other short lifetime as is', () => {
    expect(signedHeadline('permanent, until you remove it')).toBe('permanent');
    expect(signedHeadline('allowed once')).toBe('allowed once');
    expect(signedHeadline('allowed 3 times')).toBe('allowed 3 times');
    expect(signedHeadline('until 12:30 (in 1 h)')).toBe('until 12:30 (in 1 h)');
  });
});
