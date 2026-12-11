import { describe, expect, it } from 'vitest';
import { foldRefusal, splitCommandText } from './commandText.js';

// A sentence of the module that holds a command writes it between backticks. A boxed message (Notice) is plain text, so its prose stays in the box and the sentences with a
// command are shown beside it, with the command in monospace: no literal backtick is ever on screen.

describe('splitCommandText', () => {
  it('a text without a command is all prose', () => {
    expect(splitCommandText('Documents delivered to 1 machine.')).toEqual({ prose: 'Documents delivered to 1 machine.', withCommands: [] });
  });

  it('the sentence that holds a command leaves the prose, in order, and the others stay', () => {
    expect(splitCommandText('Documents NOT delivered to 2 machines. Run `machine admin distribute 123`. It is safe to run again.')).toEqual({
      prose: 'Documents NOT delivered to 2 machines. It is safe to run again.',
      withCommands: ['Run `machine admin distribute 123`.'],
    });
  });

  it('a full stop inside a command does not end the sentence', () => {
    expect(splitCommandText('Cannot reach the relay. Run `machine join --relay https://r.example/x. y` now.')).toEqual({
      prose: 'Cannot reach the relay.',
      withCommands: ['Run `machine join --relay https://r.example/x. y` now.'],
    });
  });

  it('a text that is only a command has no prose', () => {
    expect(splitCommandText('Run `machine join`.')).toEqual({ prose: '', withCommands: ['Run `machine join`.'] });
  });

  it('an unpaired backtick is not a command: the text stays whole', () => {
    expect(splitCommandText('A stray ` backtick.')).toEqual({ prose: 'A stray ` backtick.', withCommands: [] });
  });
});

describe('foldRefusal: the cause and the fix stay visible, the rest is folded', () => {
  const LONG =
    '"mac-m2" is no longer connected (its connection ended): nothing was sent. Ask it to run `machine join --via <address>` again with the same PIN, then approve again. The candidate was NOT approved; its registration was already added. Reload the page to see the state of the window.';

  it('the first sentence is the cause, the sentences with a command are the fix, the others are the rest', () => {
    expect(foldRefusal(LONG)).toEqual({
      cause: '"mac-m2" is no longer connected (its connection ended): nothing was sent.',
      fix: ['Ask it to run `machine join --via <address>` again with the same PIN, then approve again.'],
      rest: ['The candidate was NOT approved; its registration was already added.', 'Reload the page to see the state of the window.'],
    });
  });

  it('nothing to fold when no sentence holds a command: the fix could be hidden, so the whole text stays visible', () => {
    expect(foldRefusal('The key is locked. Unlock it first. Then try again.')).toBeUndefined();
  });

  it('nothing to fold when the text is only the cause and the fix', () => {
    expect(foldRefusal('It is gone. Run `machine join`.')).toBeUndefined();
  });

  it('nothing to fold when the cause itself holds the command', () => {
    expect(foldRefusal('Run `machine join` first. It was not done. It is safe.')).toBeUndefined();
  });
});
