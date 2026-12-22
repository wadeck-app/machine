import type { AllowSetAck } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { batchWaitEnd, batchWaitProgress, batchWaitStart } from './batchAllow.js';
import { createOut } from './out.js';

// The words of `machine batch-allow --wait`: one line when the wait starts, one every 30 s, and at the end a cause and ONE fix (the exit code is the exit code, it is not in the text).

const ack = (entries: string[], reason?: string) => ({ state: 'x', ...(reason !== undefined ? { reason } : {}), entries: entries.map((state, i) => ({ index: i + 1, state })) }) as unknown as AllowSetAck;

describe('batch-allow --wait: the feedback while waiting', () => {
  it('says at once how long it waits and for whom', () => {
    expect(batchWaitStart('laptop', 1800, 3)).toBe('waiting up to 30m for the owner of laptop to decide on 3 commands');
    expect(batchWaitStart('laptop', 90, 1)).toBe('waiting up to 90s for the owner of laptop to decide on 1 command');
  });

  it('the progress line is short: how many are allowed and how long is left (no set id)', () => {
    expect(batchWaitProgress('laptop', 1, 3, 1740)).toBe('still waiting for the owner of laptop: 1 of 3 allowed (29m left)');
    expect(batchWaitProgress('laptop', 0, 3, 45)).toBe('still waiting for the owner of laptop: 0 of 3 allowed (45s left)');
  });
});

describe('batch-allow --wait: how it ends', () => {
  it('partly allowed, the others still wait', () => {
    expect(batchWaitEnd('partial', 'laptop', ack(['allowed', 'waiting', 'waiting']))).toEqual({
      cause: '1 of 3 commands are allowed on laptop, the others still wait for its owner',
      fix: 'read the state again: machine batch-allow laptop --manifest <file|-> --status',
    });
  });

  it('partly allowed, the owner decided', () => {
    expect(batchWaitEnd('partial', 'laptop', ack(['allowed', 'refused', 'expired']))).toEqual({
      cause: 'the owner of laptop decided: 1 of 3 commands are allowed, the others were declined or can never be allowed',
      fix: 'the states and notes are above; change what you ask for the others, then send the manifest again',
    });
  });

  it('denied, with and without a reason', () => {
    expect(batchWaitEnd('denied', 'laptop', ack(['refused'], 'not today'))).toEqual({ cause: 'the owner of laptop denied the set: not today', fix: 'change what you ask, then send the manifest again' });
    expect(batchWaitEnd('denied', 'laptop', ack(['refused'])).cause).toBe('the owner of laptop denied the set without a reason');
  });

  it('withdrawn, expired, still waiting', () => {
    expect(batchWaitEnd('withdrawn', 'laptop', ack(['waiting']))).toEqual({ cause: 'the set was withdrawn while waiting', fix: 'send the manifest again to ask again' });
    expect(batchWaitEnd('expired', 'laptop', ack(['waiting']))).toEqual({ cause: 'the set expired on laptop without a decision', fix: 'send the manifest again, with a longer --ttl if the owner needs more time' });
    expect(batchWaitEnd('waiting', 'laptop', ack(['waiting']))).toEqual({
      cause: 'still waiting: no command is allowed on laptop yet and the --wait is over (the set stays there until it expires)',
      fix: 'read it again: machine batch-allow laptop --manifest <file|-> --status',
    });
  });

  it('line budget: an ending is at most 3 lines on the terminal', () => {
    let stderr = '';
    const out = createOut({ stdout: () => undefined, stderr: (t) => void (stderr += t), detail: () => undefined, logPath: '/cfg/logs/day.ndjson', verbose: false, json: false });
    const end = batchWaitEnd('denied', 'laptop', ack(['refused'], 'not today'));
    out.fail(end.cause, end.fix, 5);
    expect(stderr.split('\n').filter((l) => l !== '')).toHaveLength(3);
  });
});
