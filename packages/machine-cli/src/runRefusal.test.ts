import { describe, expect, it } from 'vitest';
import { runRefusalText } from './runRefusal.js';

describe('run: the refusal screen', () => {
  it('not-listed: reason in the header, the fix as a block of commands (admin machine first, then the local-mode variant)', () => {
    expect(runRefusalText({ peerName: 'laptop', why: 'not-listed: x', allow: { shell: 'sh', quoted: '"echo x"', reason: 'not-listed', message: '"echo x" (shell sh) is not allowed for this peer; the admin must add this exact string to the default list' }, notes: [] })).toBe(
      [
        'refused by laptop (not-listed)',
        '  "echo x" (shell sh) is not allowed for this peer; the admin must add this exact string to the default list',
        '',
        '  To allow it, on the admin machine:',
        '    machine admin allow laptop --shell sh -- "echo x"',
        '',
        '  If laptop manages its own allow list, on laptop instead:',
        '    machine policy allow --shell sh -- "echo x"',
      ].join('\n'),
    );
  });

  it('the notes (hold limits, warnings, pending policy, list line) follow, each on its own line after a blank line', () => {
    expect(runRefusalText({ peerName: 'laptop', why: 'x', allow: { shell: 'sh', quoted: 'ls', reason: 'not-listed', message: 'm' }, notes: ['[warn] a', 'b'] })).toBe(
      ['refused by laptop (not-listed)', '  m', '', '  To allow it, on the admin machine:', '    machine admin allow laptop --shell sh -- ls', '', '  If laptop manages its own allow list, on laptop instead:', '    machine policy allow --shell sh -- ls', '', '[warn] a', 'b'].join('\n'),
    );
  });

  it('any other refusal keeps one line: refused by X: reason: message', () => {
    expect(runRefusalText({ peerName: 'laptop', why: 'denied: not now', notes: ['c'] })).toBe('refused by laptop: denied: not now\n\nc');
    expect(runRefusalText({ peerName: 'laptop', why: 'malformed: m', notes: [] })).toBe('refused by laptop: malformed: m');
  });
});
