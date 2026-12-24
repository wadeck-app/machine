import { describe, expect, it } from 'vitest';
import type { AllowResult } from './allowFlow.js';
import { initialProgress, reduceProgress, type ProgressRecord } from './allowProgress.js';
import { isTechnical } from './loadFailure.js';
import { deliveryFailureSentence } from '@wadeck-app/machine-core';
import { failureBannerText, rowProgressOf, toastText } from './rowProgress.js';

// What the row of the Requests page says of an Allow in progress or ended (#334): a word in the State cell, ONE plain line only when something needs the person, the rest in Details.

const T0 = 1_000_000;
const target = { uuid: 'u', name: 'thinkcentre' };
const direct: AllowResult = { ok: true, delivery: 'direct', target, version: 2 };
const offline: AllowResult = { ok: true, delivery: 'offline', target, version: 2, fallback: { code: 'unreachable', cause: 'connect ETIMEDOUT 10.0.0.5:7000' } };
const start = (held = true): ProgressRecord => initialProgress({ machineName: 'thinkcentre', held, now: T0 });
const signed = (held = true): ProgressRecord => reduceProgress(start(held), { type: 'signed' }, T0);
const withResult = (result: AllowResult, held = true): ProgressRecord => reduceProgress(signed(held), { type: 'result', result }, T0 + 500);

describe('rowProgressOf: while it runs, a word in the State cell', () => {
  it('Signing before the signature, Delivering after it, Installing when the target installs, Releasing when the caller is waited for', () => {
    expect(rowProgressOf(start(), T0)).toMatchObject({ kind: 'running', label: 'Signing' });
    expect(rowProgressOf(signed(), T0)).toMatchObject({ kind: 'running', label: 'Delivering' });
    const inbox: AllowResult = { ok: true, delivery: 'inbox', target, version: 2 };
    expect(rowProgressOf(withResult(inbox), T0)).toMatchObject({ kind: 'running', label: 'Installing' });
    expect(rowProgressOf(withResult(direct), T0)).toMatchObject({ kind: 'running', label: 'Releasing' });
  });

  it('has no line and no details: nothing to read while it runs', () => {
    const p = rowProgressOf(signed(), T0);
    expect(p.line).toBeUndefined();
    expect(p.details).toEqual([]);
  });
});

describe('rowProgressOf: the end', () => {
  it('released: done (the row leaves, a toast says it)', () => {
    const ended = reduceProgress(withResult(direct), { type: 'hold', answer: { state: 'ended', outcome: 'allowed' } }, T0 + 3000);
    expect(rowProgressOf(ended, T0 + 3000)).toMatchObject({ kind: 'done', label: 'Allowed', variant: 'success' });
  });

  it('nobody waits and the target installed: done at once', () => {
    expect(rowProgressOf(withResult(direct, false), T0).kind).toBe('done');
  });

  it('offline: Not delivered (warning), ONE plain line, the technical detail only in details', () => {
    const p = rowProgressOf(withResult(offline), T0);
    expect(p).toMatchObject({ kind: 'not-delivered', label: 'Not delivered', variant: 'warning', line: 'thinkcentre is offline: signed, not delivered' });
    expect(isTechnical(p.line ?? '')).toBe(false);
    expect(p.details.join('\n')).toContain('ETIMEDOUT');
    expect(p.details.join('\n')).toContain('`machine allowed thinkcentre` lists it');
    expect(p.delivery).toMatchObject({ kind: 'offline', action: { kind: 'retry', label: 'Retry delivery' } });
  });

  it('offline with a wake sentence as cause: asleep, the line says it did not wake and still offers Retry delivery (the daemon kept the policy)', () => {
    const asleep: AllowResult = { ...offline, fallback: { code: 'no-answer', cause: 'no answer from "thinkcentre" after 60 s and 3 magic packets. Wake-on-LAN gives no acknowledgement' } };
    const p = rowProgressOf(withResult(asleep), T0);
    expect(p).toMatchObject({ kind: 'not-delivered', label: 'Not delivered', line: 'thinkcentre did not wake: signed, not delivered' });
    expect(p.delivery?.action.kind).toBe('retry');
    expect(p.next).toMatch(/wake/i);
  });

  describe('a delivery that FAILED after the signature (the answer of the daemon is an error): Not delivered with the cause and the next step in the row, never "See Details"', () => {
    const failedWith = (facts: Parameters<typeof deliveryFailureSentence>[0]): ProgressRecord => reduceProgress(signed(), { type: 'failed', message: deliveryFailureSentence(facts) }, T0 + 300);
    const base = { machine: 'thinkcentre', version: 6, cause: 'x' };

    it('stale-base: the policy moved, Reload and allow again, no Retry', () => {
      const p = rowProgressOf(failedWith({ ...base, kind: 'stale-base', remoteVersion: 50, baseVersion: 0 }), T0 + 300);
      expect(p).toMatchObject({ kind: 'not-delivered', label: 'Not delivered', variant: 'warning', line: 'thinkcentre changed after it was read (it is at version 50): nothing is in force', retryable: true });
      expect(p.delivery?.action).toEqual({ kind: 'allow-again', label: 'Reload and allow again' });
      expect(p.line).not.toMatch(/See Details/);
      expect(p.next).toMatch(/Allow it again/);
      expect(p.details.join('\n')).toContain('the refused policy was dropped from the pending list');
    });

    it('refused by the target: the reason in the line, the command that reads its state', () => {
      const p = rowProgressOf(failedWith({ ...base, kind: 'refused', reason: 'unverified', cause: 'cannot verify', command: 'machine admin policy refresh thinkcentre' }), T0 + 300);
      expect(p).toMatchObject({ kind: 'not-delivered', line: 'thinkcentre refused the policy (unverified): nothing is in force' });
      expect(p.delivery?.action).toMatchObject({ kind: 'copy-command', command: 'machine admin policy refresh thinkcentre' });
      expect(p.details.join('\n')).toContain('cannot verify');
      expect(p.details.join('\n')).toContain('Pending: version 6 is signed here and not yet confirmed by thinkcentre.');
    });

    it('the relay refused, or no route: Copy command with the exact command', () => {
      const relay = rowProgressOf(failedWith({ ...base, kind: 'relay-refused', cause: 'HTTP 503', command: 'machine admin distribute --policy /p.json' }), T0 + 300);
      expect(relay.delivery?.action).toMatchObject({ kind: 'copy-command', command: 'machine admin distribute --policy /p.json' });
      const route = rowProgressOf(failedWith({ ...base, kind: 'no-route', cause: 'unknown peer', command: 'machine admin distribute --policy /p.json' }), T0 + 300);
      expect(route.line).toBe('thinkcentre could not be reached and no relay keeps the policy: signed, not delivered');
    });

    it('a failure that is not a delivery one keeps the generic failed row (and its words)', () => {
      const p = rowProgressOf(reduceProgress(signed(), { type: 'failed', message: 'the daemon is down' }, T0 + 300), T0 + 300);
      expect(p.kind).toBe('failed');
      expect(p.delivery).toBeUndefined();
    });
  });

  it('a failed signature: danger, the plain cause in the line, retryable, the audit note in details', () => {
    const failed = reduceProgress(start(), { type: 'failed', message: 'wrong passphrase: nothing was signed', auditNote: { recorded: true, text: 'Recorded in the audit log.' } }, T0 + 300);
    const p = rowProgressOf(failed, T0 + 300);
    expect(p).toMatchObject({ kind: 'failed', label: 'Failed', variant: 'danger', retryable: true, line: 'Failed: wrong passphrase: nothing was signed' });
    expect(p.details).toContain('Recorded in the audit log.');
  });

  it('a failure whose cause is technical: the line stays plain, the cause is shown in place under it (not behind a fold)', () => {
    const failed = reduceProgress(signed(), { type: 'failed', message: 'POST http://127.0.0.1:7777/allow answered 500' }, T0 + 300);
    const p = rowProgressOf(failed, T0 + 300);
    expect(p.kind).toBe('failed');
    expect(isTechnical(p.line ?? '')).toBe(false);
    expect(p.line).toBe('Failed while delivering.');
    expect(p.cause).toBe('POST http://127.0.0.1:7777/allow answered 500');
    expect(p.details).toContain('POST http://127.0.0.1:7777/allow answered 500');
  });

  it('the target refused it after all: danger, not retryable, the reason in the line', () => {
    const denied = reduceProgress(withResult(direct), { type: 'hold', answer: { state: 'ended', outcome: 'denied' } }, T0 + 3000);
    expect(rowProgressOf(denied, T0 + 3000)).toMatchObject({ kind: 'failed', label: 'Denied', retryable: false, line: 'Denied: nothing ran' });
    const deadline = reduceProgress(withResult(direct), { type: 'hold', answer: { state: 'ended', outcome: 'deadline' } }, T0 + 3000);
    expect(rowProgressOf(deadline, T0 + 3000)).toMatchObject({ kind: 'failed', label: 'Failed', variant: 'danger', line: 'Failed: the deadline of the caller passed: nothing ran' });
  });

  it('no confirmation after the wait: danger, the machine is named, the advice in details', () => {
    const late = reduceProgress(withResult(direct), { type: 'timeout' }, T0 + 200_000);
    const p = rowProgressOf(late, T0 + 200_000);
    expect(p).toMatchObject({ kind: 'failed', label: 'Failed', line: 'Failed: thinkcentre did not confirm the release.' });
    expect(p.details.join(' ')).toContain('check machine requests thinkcentre');
  });
});

describe('toastText: at most 8 words', () => {
  const words = (s: string): number => s.split(/\s+/).length;
  it('"Allowed df -h on midgard2"', () => {
    expect(toastText('df -h', 'midgard2')).toBe('Allowed df -h on midgard2');
  });
  it('a long command is cut to keep the toast short, on one line', () => {
    const t = toastText('FOO=bar BAZ=qux docker compose --project-name a very long command line here', 'midgard2');
    expect(words(t)).toBeLessThanOrEqual(8);
    expect(t.endsWith('on midgard2')).toBe(true);
    expect(t).toContain('...');
  });
  it('a multi-line command is one line', () => {
    expect(toastText('echo a\necho b', 'm')).not.toContain('\n');
  });
});

describe('toastText with the lifetime that was signed', () => {
  const words = (s: string): number => s.split(/\s+/).length;
  it('says the lifetime in the words of the Allow for dropdown', () => {
    expect(toastText('df -h', 'midgard2', '15 min')).toBe('Allowed df -h on midgard2 for 15 min');
    expect(toastText('df -h', 'midgard2', 'Once')).toBe('Allowed df -h on midgard2 for Once');
  });
  it('stays at 8 words: the command gives way', () => {
    const t = toastText('docker compose --project-name a very long command line here', 'midgard2', '15 min');
    expect(words(t)).toBeLessThanOrEqual(8);
    expect(t.endsWith('on midgard2 for 15 min')).toBe(true);
  });
});

describe('failureBannerText: the line above the table says what the row says', () => {
  it('a delivery failure: the same line and next step as the row', () => {
    const message = deliveryFailureSentence({ kind: 'stale-base', machine: 'thinkcentre', version: 6, cause: 'x', remoteVersion: 50, baseVersion: 0 });
    expect(failureBannerText('ls', 'thinkcentre', message)).toBe('thinkcentre changed after it was read (it is at version 50): nothing is in force. Allow it again: the page reads its policy first, so the new signature builds on the current one.');
  });
  it('any other failure keeps the generic sentence with the message', () => {
    expect(failureBannerText('ls', 'thinkcentre', 'wrong passphrase')).toBe('Allow of ls on thinkcentre failed: wrong passphrase');
  });
});
