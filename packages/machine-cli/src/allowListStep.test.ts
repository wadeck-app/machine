import { describe, expect, it } from 'vitest';
import { allowListQuestion, chooseAllowList, parseAllowListAnswer } from './allowListStep.js';
import { PromptTimeoutError } from './prompt.js';

function io(answers: Array<string | Error>) {
  const said: string[] = [];
  const warned: string[] = [];
  const asked: string[] = [];
  return {
    said,
    warned,
    asked,
    ask: async (label: string) => {
      asked.push(label);
      const next = answers.shift();
      if (next === undefined) {
        throw new Error('no more answers');
      }
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
    say: (t: string) => void said.push(t),
    warn: (t: string) => void warned.push(t),
  };
}

describe('parseAllowListAnswer', () => {
  it.each([['', 'admin'], ['1', 'admin'], [' Admin ', 'admin'], ['2', 'local'], ['LOCAL', 'local']])('%j -> %s', (answer, mode) => {
    expect(parseAllowListAnswer(answer)).toBe(mode);
  });
  it('anything else is undefined', () => {
    expect(parseAllowListAnswer('3')).toBeUndefined();
    expect(parseAllowListAnswer('yes')).toBeUndefined();
  });
});

describe('the question', () => {
  it('one line with both choices, the default marked, the prompt right under it (exact text)', () => {
    expect(allowListQuestion()).toBe('The allow list is managed by:   1 the network (default)   2 this machine\n');
  });
});

describe('chooseAllowList', () => {
  it('Enter: the network (default)', async () => {
    const t = io(['']);
    expect(await chooseAllowList({ ...t })).toEqual({ mode: 'admin', how: 'answer' });
    expect(t.said.join('')).toBe('\nThe allow list is managed by:   1 the network (default)   2 this machine\n');
    expect(t.asked).toEqual(['Choice [1]: ']);
  });

  it('2: this machine', async () => {
    const t = io(['2']);
    expect(await chooseAllowList({ ...t })).toEqual({ mode: 'local', how: 'answer' });
  });

  it('the flag skips the question and says nothing (the person typed it)', async () => {
    const t = io([]);
    expect(await chooseAllowList({ flag: 'local', ...t })).toEqual({ mode: 'local', how: 'flag' });
    expect(t.asked).toEqual([]);
    expect(t.said.join('')).toBe('');
  });

  it('no terminal: the default is admin and it is said (a warning with the way to local)', async () => {
    const t = io([new Error('no terminal')]);
    expect(await chooseAllowList({ ...t })).toEqual({ mode: 'admin', how: 'default-no-terminal' });
    expect(t.warned.join('')).toBe('[warn] no terminal to ask who manages the allow list: the network manages it\nFix: pass --policy local to manage it on this machine, or run `machine policy local enable` later\n');
  });

  it('an unclear answer is asked again; three in a row fall back to admin with a warning', async () => {
    const again = io(['x', '2']);
    expect(await chooseAllowList({ ...again })).toEqual({ mode: 'local', how: 'answer' });
    expect(again.warned.join('')).toBe('[warn] "x" is not a choice\nFix: type 1 (the network), 2 (this machine) or press Enter for 1 (attempt 1 of 3)\n');
    const never = io(['x', 'y', 'z']);
    expect(await chooseAllowList({ ...never })).toEqual({ mode: 'admin', how: 'default-unclear' });
    expect(never.warned.join('')).toContain('[warn] no valid choice after 3 attempts: the network manages the allow list\nFix: run `machine policy local enable` to manage it on this machine\n');
  });

  it('a prompt timeout is never turned into an answer', async () => {
    const t = io([new PromptTimeoutError('Choice [1]: ', 120)]);
    await expect(chooseAllowList({ ...t })).rejects.toBeInstanceOf(PromptTimeoutError);
  });
});
