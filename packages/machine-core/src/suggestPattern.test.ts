import { describe, expect, it } from 'vitest';
import { proposeGenericEntry } from './genericReadOnly.js';
import { unallowableCommand } from './policyEdit.js';
import { SHELLS, type Shell } from './policy.js';
import { suggestPattern } from './suggestPattern.js';
import { matchTemplate, parseTemplate } from './template.js';

// allow-set-request.md "Caller-proposed pattern" (decisions 164 to 169), phase P1: ONE pure heuristic that tells a caller which typed template would
// cover the command it just ran. It only PROPOSES (display data, never a right): the owner still signs.

const template = (shell: string, command: string): string | undefined => suggestPattern(shell, command)?.template;

describe('suggestPattern: the screenshot command (task list -p <hex id>)', () => {
  it('proposes a hexid of the exact length, labelled after its flag, with what it accepts and refuses', () => {
    const s = suggestPattern('sh', 'task list -p ab6b11a2');
    expect(s?.source).toBe('volatile');
    expect(s?.template).toBe('task list -p <p:hexid(8)>');
    expect(s?.params).toEqual([{ label: 'p', type: 'hexid(8)', sample: 'ab6b11a2', accepts: '8 lower-case hexadecimal digits' }]);
    expect(s?.unmatched).toEqual([]);
    expect(s?.accepts).toContain('task list -p 00000000');
    expect(s?.refuses.length).toBeGreaterThan(0);
  });

  it('is the same on every shell the grammar knows', () => {
    for (const shell of ['sh', 'bash', 'cmd', 'ps']) {
      expect(template(shell, 'task list -p ab6b11a2'), shell).toBe('task list -p <p:hexid(8)>');
    }
  });
});

describe('suggestPattern: the volatile scan, token by token', () => {
  it.each([
    ['uuid', 'job show 6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', 'job show <id:uuid>'],
    ['hex id with digits and letters', 'job show 0a1b2c3d4e', 'job show <id:hexid(10)>'],
    ['a number', 'job log 42', 'job log <n:int(0,99)>'],
    ['zero', 'job log 0', 'job log <n:int(0,9)>'],
    ['a number after a flag', 'job log --tail 250', 'job log --tail <tail:int(0,999)>'],
    ['a number after --opt=', 'job log --limit=5', 'job log --limit=<limit:int(0,9)>'],
    ['a duration in minutes', 'job wait 30m', 'job wait <d:duration(1,5940)>'],
    ['a duration in seconds', 'job wait 90s', 'job wait <d:duration(1,99)>'],
    ['two values get distinct labels', 'job copy 12 34', 'job copy <n:int(0,99)> <n2:int(0,99)>'],
  ])('%s: %s -> %s', (_name, command, expected) => {
    expect(template('sh', command)).toBe(expected);
  });

  it('keeps a hex-looking word without a digit fixed (deadbeef is a word, not an id)', () => {
    expect(suggestPattern('sh', 'task show deadbeef')).toBeUndefined();
  });

  it('keeps a hex-looking word of only digits an int, not a hexid', () => {
    expect(template('sh', 'task show 12345678')).toBe('task show <n:int(0,99999999)>');
  });

  it('refuses a leading zero, a sign, an upper-case id and a too short or too long hex (they stay fixed)', () => {
    for (const value of ['007', '-5', 'AB6B11A2', 'ab6b1', `ab${'1'.repeat(70)}`]) {
      expect(suggestPattern('sh', `task show ${value}`), value).toBeUndefined();
    }
  });

  it('a number that no int can hold stays fixed and is explained', () => {
    const s = suggestPattern('sh', 'job log 42 99999999999');
    expect(s?.template).toBe('job log <n:int(0,99)> 99999999999');
    expect(s?.unmatched).toEqual([{ token: '99999999999', why: 'digits that match no type (a number has at most 10 digits and at most 2147483647)' }]);
  });

  it('lists a value that no type stands for in unmatched, with the reason, and keeps it fixed', () => {
    const s = suggestPattern('sh', 'report make 2026-12-06 -p ab6b11a2 /var/log/app a@b.c');
    expect(s?.template).toBe('report make 2026-12-06 -p <p:hexid(8)> /var/log/app a@b.c');
    expect(s?.unmatched.map((u) => u.token)).toEqual(['2026-12-06', '/var/log/app', 'a@b.c']);
    expect(s?.unmatched.map((u) => u.why)).toEqual([
      'a date: no type stands for it',
      'a path: the path type is not available yet',
      'an e-mail or an address: no type stands for it',
    ]);
  });

  it('nothing varies: no suggestion', () => {
    for (const command of ['task list', 'git status --short', 'echo hello world', 'task list -p']) {
      expect(suggestPattern('sh', command), command).toBeUndefined();
    }
  });
});

describe('suggestPattern: precedence of the read-only proposal', () => {
  it('a read-only command gets the generic read-only proposal, unchanged', () => {
    const command = 'systemctl status foo';
    const generic = proposeGenericEntry('sh', command);
    const s = suggestPattern('sh', command);
    expect(s?.source).toBe('read-only');
    expect(s?.template).toBe(generic?.template);
    expect(s?.accepts).toEqual(generic?.sampleAccepted);
    expect(s?.refuses).toEqual(generic?.sampleRefused);
    expect(s?.params).toEqual([{ label: 'unit', type: 'name(max=64,dot)', sample: 'foo', accepts: generic?.paramTypes[0]?.accepts }]);
  });

  it('a read-only command keeps the read-only source; one without any value slot has no suggestion', () => {
    const command = 'head -n 5 /etc/hostname';
    expect(proposeGenericEntry('sh', command)?.template).toBe('head -n <n:int(0,99999)> /etc/hostname');
    expect(suggestPattern('sh', command)?.source).toBe('read-only');
    // `ls -la` has no value slot and nothing volatile.
    expect(proposeGenericEntry('sh', 'ls -la')).toBeUndefined();
    expect(suggestPattern('sh', 'ls -la')).toBeUndefined();
  });
});

describe('suggestPattern: safety, in the order of genericReadOnly.ts', () => {
  const CORPUS: Array<[string, string]> = [
    ['sh', 'task list -p ab6b11a2'],
    ['sh', 'job show 6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f'],
    ['sh', 'job wait 30m --tail 12 --id=ab6b11a2'],
    ['sh', 'systemctl status ssh.service'],
    ['bash', 'journalctl -n 50 -u ssh.service'],
    ['cmd', 'task list -p ab6b11a2'],
    ['ps', 'Get-Process -Id 1234'],
    ['sh', 'a 1 2 3 4 5 6 7 8'],
    ['sh', 'report make 2026-12-06 -p ab6b11a2'],
  ];

  it.each(CORPUS)('%s: %s -> the template parses, matches its command and the command can be allowed', (shell, command) => {
    const s = suggestPattern(shell, command);
    expect(s, command).toBeDefined();
    const parsed = parseTemplate(s?.template as string, shell as Shell);
    expect(matchTemplate(parsed, command, shell === 'cmd' || shell === 'ps' ? 'windows' : 'posix').ok).toBe(true);
    expect(unallowableCommand(shell as Shell, command)).toBeUndefined();
    expect(parsed.tokens.filter((t) => t.kind === 'placeholder').length).toBeLessThanOrEqual(8);
    expect(s?.accepts.length).toBeGreaterThan(0);
  });

  it('never a placeholder on the first token or on a flag (property over a generated corpus)', () => {
    const values = ['ab6b11a2', '42', '0', '30m', '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', 'list', 'x1'];
    let checked = 0;
    for (const first of values) {
      for (const flag of ['-p', '--id', '-9', '--n=3']) {
        for (const value of values) {
          const command = `${first} ${flag} ${value} ${first}`;
          const s = suggestPattern('sh', command);
          if (s === undefined) {
            continue;
          }
          checked++;
          const tokens = parseTemplate(s.template, 'sh').tokens;
          expect(tokens[0]?.kind, command).toBe('word');
          const words = command.split(' ');
          tokens.forEach((t, i) => {
            if (t.kind === 'placeholder') {
              // The token the placeholder replaced is not a flag, or is `--opt=value` whose flag part is kept as the prefix.
              const original = words[i] as string;
              expect(original.startsWith('-') ? t.prefix !== undefined : true, command).toBe(true);
              expect(i, command).toBeGreaterThan(0);
            } else {
              expect(t.text, command).toBe(words[i]);
            }
          });
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('more than 8 values: no suggestion', () => {
    expect(suggestPattern('sh', 'a 1 2 3 4 5 6 7 8 9')).toBeUndefined();
  });

  it('a command that no Allow can ever hold: no suggestion', () => {
    expect(unallowableCommand('sh', 'task list -p ab6b11a2 <x:int>')).toBeDefined();
    expect(suggestPattern('sh', 'task list -p ab6b11a2 <x:int>')).toBeUndefined();
  });

  it('a command with a character outside the fixed-word whitelist: no suggestion (the template would not parse)', () => {
    for (const command of ['task list -p ab6b11a2; rm x', 'task "list" -p ab6b11a2', 'task list -p ab6b11a2 | wc', 'task  list -p ab6b11a2']) {
      expect(suggestPattern('sh', command), command).toBeUndefined();
    }
  });

  it('any input of any type is no suggestion, never an exception', () => {
    for (const [shell, command] of [[undefined, 'a 1'], ['sh', undefined], ['sh', 42], [{}, []], ['zsh', 'a 1'], ['sh', ''], ['sh', 'x'.repeat(5000)]] as Array<[unknown, unknown]>) {
      expect(suggestPattern(shell as string, command as string)).toBeUndefined();
    }
  });

  it('knows exactly the shells of the policy', () => {
    for (const shell of SHELLS) {
      expect(suggestPattern(shell, 'task list -p ab6b11a2')).toBeDefined();
    }
  });
});
