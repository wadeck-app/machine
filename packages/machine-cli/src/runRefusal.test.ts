import { describe, expect, it } from 'vitest';
import { createOut } from './out.js';
import { runRefusalShort, runRefusalText } from './runRefusal.js';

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
        '  on laptop, `machine requests --full` lists everything that waits, with the allow command of each',
      ].join('\n'),
    );
  });

  it('the notes (hold limits, warnings, pending policy, list line) follow, each on its own line after a blank line', () => {
    expect(runRefusalText({ peerName: 'laptop', why: 'x', allow: { shell: 'sh', quoted: 'ls', reason: 'not-listed', message: 'm' }, notes: ['[warn] a', 'b'] })).toBe(
      ['refused by laptop (not-listed)', '  m', '', '  To allow it, on the admin machine:', '    machine admin allow laptop --shell sh -- ls', '', '  If laptop manages its own allow list, on laptop instead:', '    machine policy allow --shell sh -- ls', '  on laptop, `machine requests --full` lists everything that waits, with the allow command of each', '', '[warn] a', 'b'].join('\n'),
    );
  });

  it('any other refusal keeps one line: refused by X: reason: message', () => {
    expect(runRefusalText({ peerName: 'laptop', why: 'denied: not now', notes: ['c'] })).toBe('refused by laptop: denied: not now\n\nc');
    expect(runRefusalText({ peerName: 'laptop', why: 'malformed: m', notes: [] })).toBe('refused by laptop: malformed: m');
  });
});

// What the person reads on stderr: [fail] cause, ONE Fix line, the log path. The rest is for the log (--verbose). The text above stays the message of the --json document.
const ALLOW = { shell: 'sh', quoted: '"echo x"', reason: 'not-listed', message: '"echo x" (shell sh) is not allowed for this peer; the admin must add this exact string to the default list' };

function printed(short: ReturnType<typeof runRefusalShort>): { stderr: string; details: string[]; code: number } {
  const o = { stderr: '', details: [] as string[] };
  const out = createOut({ stdout: () => undefined, stderr: (t) => void (o.stderr += t), detail: (t) => void o.details.push(t), logPath: '/cfg/logs/day.ndjson', verbose: false, json: false });
  for (const d of short.detail) out.detail(d);
  const code = out.fail(short.cause, short.fix, 255);
  return { ...o, code };
}

describe('run: the short refusal (cause, one fix, details in the log)', () => {
  it('not-listed: the peer words as the cause, the admin command as the fix, the local-mode variant in the log; 3 lines', () => {
    const p = printed(runRefusalShort({ peerName: 'laptop', why: `not-listed: ${ALLOW.message}`, allow: ALLOW, notes: [] }));
    expect(p.stderr).toBe(
      [
        `[fail] refused by laptop: not-listed: ${ALLOW.message}`,
        'Fix: on the admin machine run: machine admin allow laptop --shell sh -- "echo x"',
        'Details: /cfg/logs/day.ndjson',
        '',
      ].join('\n'),
    );
    expect(p.details).toEqual(['if laptop manages its own allow list, run on laptop: machine policy allow --shell sh -- "echo x"; on laptop, `machine requests --full` lists everything that waits, with the allow command of each']);
    expect(p.code).toBe(255);
  });

  it('a pattern that covers every value replaces the exact command in the Fix; the exact one goes to the log', () => {
    const p = printed(runRefusalShort({ peerName: 'laptop', why: 'not-listed: m', allow: { ...ALLOW, message: 'm' }, patternAllow: 'machine admin allow laptop --shell sh -- "task list -p <p:hexid(8)>"', notes: [] }));
    expect(p.stderr).toContain('Fix: on the admin machine run: machine admin allow laptop --shell sh -- "task list -p <p:hexid(8)>"\n');
    expect(p.details[0]).toBe('the exact command only: machine admin allow laptop --shell sh -- "echo x"');
  });

  it('any other refusal: cause, a generic fix, 3 lines', () => {
    const p = printed(runRefusalShort({ peerName: 'laptop', why: 'denied: not today', notes: [] }));
    expect(p.stderr).toBe('[fail] refused by laptop: denied: not today\nFix: nothing was run: ask the owner of laptop, or change the command, then run it again\nDetails: /cfg/logs/day.ndjson\n');
  });

  it('the advice of the refusal (hold limit, old target...) is the Fix, the other notes go to the log', () => {
    const p = printed(runRefusalShort({ peerName: 'laptop', why: 'hold-limit-peer: full', advice: 'wait for the owner', notes: ['what the policy allows here: x'] }));
    expect(p.stderr).toBe('[fail] refused by laptop: hold-limit-peer: full\nFix: wait for the owner\nDetails: /cfg/logs/day.ndjson\n');
    expect(p.details).toEqual(['what the policy allows here: x']);
  });

  it('the command is allowed under another shell: the Fix says to use that shell, not to widen the list', () => {
    const p = printed(runRefusalShort({ peerName: 'laptop', why: 'not-listed: "ls" is allowed with shell bash, not with sh: run machine run laptop --shell bash -- "ls"', otherShell: true, notes: ['commands allowed on laptop: bash "ls"'] }));
    expect(p.stderr).toBe(
      [
        '[fail] refused by laptop: not-listed: "ls" is allowed with shell bash, not with sh: run machine run laptop --shell bash -- "ls"',
        'Fix: run it with --shell <the shell named above>, or make it the default of laptop: machine peer connect laptop --shell <shell>',
        'Details: /cfg/logs/day.ndjson',
        '',
      ].join('\n'),
    );
    expect(p.details).toEqual(['commands allowed on laptop: bash "ls"']);
  });

  it('line budget: a refusal is at most 3 lines on the terminal, whatever the notes', () => {
    const p = printed(runRefusalShort({ peerName: 'laptop', why: `not-listed: ${ALLOW.message}`, allow: ALLOW, advice: 'a', notes: ['n1', 'n2', 'n3'] }));
    expect(p.stderr.split('\n').filter((l) => l !== '').length).toBeLessThanOrEqual(3);
  });
});

describe('run: the refusal names the pending list (MACH-198)', () => {
  const allow = { shell: 'sh', quoted: '"echo x"', reason: 'not-listed', message: 'm' };
  it('the local-mode variant says where the rest of the waiting requests are', () => {
    expect(runRefusalText({ peerName: 'laptop', why: 'x', allow, notes: [] })).toContain('machine requests --full');
    expect(runRefusalShort({ peerName: 'laptop', why: 'x', allow, notes: [] }).detail.join('\n')).toContain('machine requests --full');
  });
});
