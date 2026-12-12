import { describe, expect, it } from 'vitest';
import { TemplateError } from './typedParams.js';
import { canonicalEntry, matchTemplate, MAX_TEXT, parseEntryText, parseTemplate, templateExamples } from './template.js';

type Shell = 'cmd' | 'ps' | 'bash' | 'sh';
const tpl = (text: string, shell: Shell = 'sh') => parseTemplate(text, shell);
const matches = (template: string, command: string, platform: 'windows' | 'posix' = 'posix', shell: Shell = 'sh'): boolean => matchTemplate(tpl(template, shell), command, platform).ok;

const TAIL = 'tail -n <n:int(0,99)> /home/wadeck/.config/flow/logs/<d:date>.ndjson';
const LS = 'ls -l /home/wadeck/pool/<r:name(dot,max=64)>';

describe('compound tokens: accepted', () => {
  it.each([TAIL, LS, 'cat <p:name(slash,depth=2)>', 'ls /var/log/app/<n:enum(a|b)>', 'cat /home/x/logs/<u:uuid>.json', 'cat /home/x/logs/<h:hexid(8)>', 'cat /home/x/logs/<p:port>.pid', 'cat /home/x/logs/<n:int(1,9)>.log'])('%s', (text) => {
    expect(tpl(text).text).toBe(text);
    expect(tpl(text, 'bash').placeholders).toBeGreaterThan(0);
  });

  it('keeps prefix and suffix on the token', () => {
    const t = tpl(TAIL);
    expect(t.tokens[3]).toMatchObject({ kind: 'placeholder', label: 'd', prefix: '/home/wadeck/.config/flow/logs/', suffix: '.ndjson' });
  });

  it('the flag form still works and has no suffix', () => {
    expect(tpl('x --tail=<n:int(1,5)>').tokens[1]).toMatchObject({ prefix: '--tail=' });
    expect(() => tpl('x --tail=<n:int(1,5)>k')).toThrow(/not a complete placeholder/);
  });

  it('parseEntryText reads it as typed', () => {
    expect(parseEntryText(TAIL, 'sh').kind).toBe('typed');
  });

  it('the canonical form holds the prefix and the suffix', () => {
    expect(canonicalEntry('sh', parseEntryText(TAIL, 'sh'))).toContain('/home/wadeck/.config/flow/logs/<:date>.ndjson');
    expect(canonicalEntry('sh', parseEntryText(TAIL, 'sh'))).not.toBe(canonicalEntry('sh', parseEntryText(TAIL.replace('.ndjson', '.log'), 'sh')));
  });
});

describe('compound tokens: refused, naming the fix', () => {
  it.each([
    ['cat /home/x/logs/<a:int(1,2)>-<b:int(1,2)>', 'one placeholder'],
    ['cat /home/x/logs/<a:int(1,2)><b:int(1,2)>', 'one placeholder'],
    ['cat home/x/logs/<a:int(1,2)>', 'start with /'],
    ['cat x<a:int(1,2)>', 'start with /'],
    ['cat /home/x/logs/../<a:int(1,2)>', 'segment'],
    ['cat /home/x/./logs/<a:int(1,2)>', 'segment'],
    ['cat /home/x/logs/<a:int(1,2)>/..', 'segment'],
    ['cat /home/x/logs/<a:int(1,2)>/./y', 'segment'],
    ['cat /home/<a:int(1,2)>', '3 segments'],
    ['cat /home/x/<a:int(1,2)>', '3 segments'],
    ['cat /<a:int(1,2)>', '3 segments'],
    ['cat /home/x/lo;gs/<a:int(1,2)>', 'fixed'],
    ['cat /home/x/logs/<a:int(1,2)>*', 'fixed'],
    ['cat /home/x/logs/<a:int(1,2)>$x', 'fixed'],
  ])('%s', (text, word) => {
    expect(() => tpl(text)).toThrow(TemplateError);
    expect(() => tpl(text)).toThrow(new RegExp(word));
  });

  it.each(['cmd', 'ps'] as const)('refused for the %s shell, naming the shell to use', (shell) => {
    expect(() => tpl(TAIL, shell)).toThrow(/sh or bash/);
  });

  it('allowed for sh and bash', () => {
    expect(() => tpl(TAIL, 'sh')).not.toThrow();
    expect(() => tpl(TAIL, 'bash')).not.toThrow();
  });

  it.each(['path', 'host', 'ref'])('type %s stays refused (phase 2 guard)', (type) => {
    expect(() => tpl(`cat /home/x/logs/<a:${type}>`)).toThrow(/phase 2/);
    expect(() => tpl(`cat <a:${type}>`)).toThrow(/phase 2/);
  });

  it('duration is not allowed in a compound token', () => {
    expect(() => tpl('cat /home/x/logs/<a:duration(1,9)>')).toThrow(/duration.*inside a path/);
  });

  it.each(['..', '.', '...', '....'])('an enum member %s is refused in a compound token', (m) => {
    expect(() => tpl(`cat /home/x/logs/<a:enum(ok|${m})>`)).toThrow(/dots/);
  });

  it('an enum member of dots is not refused by itself in a whole-token placeholder (unchanged)', () => {
    expect(() => tpl('x <a:enum(ok|..)>')).not.toThrow();
  });

  it('finalLength counts prefix and suffix', () => {
    const long = `/${'a'.repeat(200)}/${'b'.repeat(200)}/${'c'.repeat(200)}/`;
    const parts = Array.from({ length: 8 }, (_, i) => `${long}<v${i}:int(1,9)>${'.x'.repeat(10)}`);
    expect(() => tpl(`cat ${parts.join(' ')}`)).toThrow(new RegExp(`${MAX_TEXT}`));
  });
});

describe('compound tokens: matching', () => {
  it('prefix plus value plus suffix, the middle through the type check', () => {
    expect(matches(TAIL, 'tail -n 5 /home/wadeck/.config/flow/logs/2026-12-12.ndjson')).toBe(true);
    expect(matches(TAIL, 'tail -n 5 /home/wadeck/.config/flow/logs/2026-02-29.ndjson')).toBe(false);
    expect(matches(TAIL, 'tail -n 5 /home/wadeck/.config/flow/logs/2026-12-12.log')).toBe(false);
    expect(matches(TAIL, 'tail -n 5 /home/wadeck/.config/flow/logs/2026-12-12')).toBe(false);
    expect(matches(TAIL, 'tail -n 5 /home/wadeck/.config/flow/2026-12-12.ndjson')).toBe(false);
    expect(matches(TAIL, 'tail -n 5 /home/other/.config/flow/logs/2026-12-12.ndjson')).toBe(false);
    expect(matches(TAIL, 'tail -n 5 /home/wadeck/.config/flow/logs/.ndjson')).toBe(false);
  });

  it('a value that overlaps prefix and suffix does not match', () => {
    expect(matches('cat /home/x/logs/<a:name>.log', 'cat /home/x/logs/.log')).toBe(false);
    expect(matches('cat /home/x/logs/<a:name>aaa', 'cat /home/x/logs/aa')).toBe(false);
  });

  it.each(['..', 'a/b', '-x', '.hidden', 'a..b', 'a%2e', 'a//b', '/a', 'a/', '.', '...', 'a b', ''])('plain name refuses %j', (v) => {
    expect(matches(LS, `ls -l /home/wadeck/pool/${v}`), v).toBe(false);
  });

  it('plain name accepts a real name', () => {
    expect(matches(LS, 'ls -l /home/wadeck/pool/job-1.v2')).toBe(true);
  });

  it('slash name: depth and hostile values', () => {
    const t = 'cat /home/x/pool/<p:name(slash,depth=2)>';
    expect(matches(t, 'cat /home/x/pool/a/b')).toBe(true);
    for (const v of ['a/b/c', 'a/../b', '../a', 'a//b', '/a', 'a/', '.hidden/a', 'a/.hidden', 'a/-x']) expect(matches(t, `cat /home/x/pool/${v}`), v).toBe(false);
  });

  it('the logs example', () => {
    const t = 'cat /home/x/logs/<d:date>.ndjson';
    expect(matches(t, 'cat /home/x/logs/2026-12-12.ndjson')).toBe(true);
    expect(matches(t, 'cat /home/x/logs/../etc.ndjson')).toBe(false);
  });

  it('enum, int, hexid, uuid, port in the middle', () => {
    expect(matches('cat /home/x/logs/<e:enum(a|b.c)>.log', 'cat /home/x/logs/b.c.log')).toBe(true);
    expect(matches('cat /home/x/logs/<e:enum(a|b.c)>.log', 'cat /home/x/logs/c.log')).toBe(false);
    expect(matches('cat /home/x/logs/<n:int(1,99)>.log', 'cat /home/x/logs/07.log')).toBe(false);
    expect(matches('cat /home/x/logs/<h:hexid(4)>.log', 'cat /home/x/logs/ab12.log')).toBe(true);
    expect(matches('cat /home/x/logs/<p:port>.pid', 'cat /home/x/logs/70000.pid')).toBe(false);
  });

  it('examples are confirmed by the matcher', () => {
    const ex = templateExamples(tpl(TAIL), 'posix');
    expect(ex.accepted.length).toBeGreaterThan(0);
    for (const line of ex.accepted) expect(matches(TAIL, line)).toBe(true);
    for (const line of ex.refused) expect(matches(TAIL, line)).toBe(false);
  });
});
