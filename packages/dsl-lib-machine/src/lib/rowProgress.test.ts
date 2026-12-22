import { describe, expect, it } from 'vitest';
import type { AllowResult } from './allowFlow.js';
import { initialProgress, reduceProgress, type ProgressRecord } from './allowProgress.js';
import { isTechnical } from './loadFailure.js';
import { rowProgressOf, toastText } from './rowProgress.js';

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
  });

  it('a failed signature: danger, the plain cause in the line, retryable, the audit note in details', () => {
    const failed = reduceProgress(start(), { type: 'failed', message: 'wrong passphrase: nothing was signed', auditNote: { recorded: true, text: 'Recorded in the audit log.' } }, T0 + 300);
    const p = rowProgressOf(failed, T0 + 300);
    expect(p).toMatchObject({ kind: 'failed', label: 'Not signed', variant: 'danger', retryable: true, line: 'Not signed: wrong passphrase: nothing was signed' });
    expect(p.details).toContain('Recorded in the audit log.');
  });

  it('a failure whose cause is technical keeps it out of the line', () => {
    const failed = reduceProgress(signed(), { type: 'failed', message: 'POST http://127.0.0.1:7777/allow answered 500' }, T0 + 300);
    const p = rowProgressOf(failed, T0 + 300);
    expect(p.kind).toBe('failed');
    expect(isTechnical(p.line ?? '')).toBe(false);
    expect(p.details).toContain('POST http://127.0.0.1:7777/allow answered 500');
  });

  it('the target refused it after all: danger, not retryable, the reason in the line', () => {
    const denied = reduceProgress(withResult(direct), { type: 'hold', answer: { state: 'ended', outcome: 'denied' } }, T0 + 3000);
    expect(rowProgressOf(denied, T0 + 3000)).toMatchObject({ kind: 'failed', label: 'Not released', variant: 'danger', retryable: false, line: 'Not released: denied: nothing ran' });
  });

  it('no confirmation after the wait: danger, the machine is named, the advice in details', () => {
    const late = reduceProgress(withResult(direct), { type: 'timeout' }, T0 + 200_000);
    const p = rowProgressOf(late, T0 + 200_000);
    expect(p).toMatchObject({ kind: 'failed', label: 'Not confirmed', line: 'thinkcentre did not confirm the release.' });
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
