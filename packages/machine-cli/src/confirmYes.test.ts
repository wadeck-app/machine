import { describe, expect, it } from 'vitest';
import { confirmYes, ConfirmRefusedError } from './confirmYes.js';

const script = (answers: string[]) => {
  const asked: string[] = [];
  const ask = async (q: string): Promise<string> => {
    asked.push(q);
    const a = answers.shift();
    if (a === undefined) {
      throw new Error('asked more often than scripted');
    }
    return a;
  };
  return { asked, ask };
};
const HINT = 'Type y then Enter to sign, n then Enter to cancel.';

describe('confirmYes: nothing is signed without an explicit y/yes', () => {
  it('y, yes, Y and " yes " confirm at the first question, which is asked as is', async () => {
    for (const a of ['y', 'yes', 'Y', ' yes ']) {
      const s = script([a]);
      expect(await confirmYes(s.ask, 'Sign? [y/N] ')).toBe(true);
      expect(s.asked).toEqual(['Sign? [y/N] ']);
    }
  });

  it('n and no answer false, without a second question', async () => {
    for (const a of ['n', 'No', ' N ']) {
      const s = script([a]);
      expect(await confirmYes(s.ask, 'Sign? [y/N] ')).toBe(false);
      expect(s.asked).toHaveLength(1);
    }
  });

  it('an empty answer re-asks the same question with the hint, then y confirms', async () => {
    const s = script(['', 'y']);
    expect(await confirmYes(s.ask, 'Sign? [y/N] ')).toBe(true);
    expect(s.asked).toEqual(['Sign? [y/N] ', `${HINT}\nSign? [y/N] `]);
  });

  it('two empty answers then n cancels', async () => {
    const s = script(['', '  ', 'n']);
    expect(await confirmYes(s.ask, 'Sign? [y/N] ')).toBe(false);
    expect(s.asked).toHaveLength(3);
  });

  it('three empty answers fail, saying what was received and the command to run again', async () => {
    const s = script(['', '', '']);
    const e = await confirmYes(s.ask, 'Sign? [y/N] ').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConfirmRefusedError);
    expect((e as Error).message).toMatch(/3 empty answers/);
    expect((e as Error).message).toMatch(/run the same command again in a terminal window and answer the question that appears with y then Enter/);
    expect(s.asked).toHaveLength(3);
  });

  it('an unknown text is re-asked once with the hint; a second unknown text fails showing it (cut at 20 characters)', async () => {
    const s = script(['maybe', 'perhaps-and-then-some-more']);
    const e = await confirmYes(s.ask, 'Sign? [y/N] ').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConfirmRefusedError);
    expect((e as Error).message).toMatch(/"perhaps-and-then-som\.\.\."/);
    expect((e as Error).message).toMatch(/run the same command again/);
    expect(s.asked).toEqual(['Sign? [y/N] ', `${HINT}\nSign? [y/N] `]);
  });

  it('an unknown text then y confirms', async () => {
    const s = script(['ok?', 'yes']);
    expect(await confirmYes(s.ask, 'Sign? [y/N] ')).toBe(true);
  });

  it('an error of ask is not caught here', async () => {
    await expect(confirmYes(async () => { throw new Error('no tty'); }, 'Sign? ')).rejects.toThrow('no tty');
  });
});
