import { describe, expect, it } from 'vitest';
import { grantEntries, grantSections, grantSummary, hintedLifetime, setAllowTitle, WIDENING_LINE } from './grantBlock.js';

// MACH-211 (T4): what an Allow signs, named the same way for a single request and for the entries of a set. Pure text, no React.

const STDIN = { format: 'json', chars: ['alnum'], maxBytes: 65536 } as never;

describe('a message to an actor (MACH-331)', () => {
  const LINE = 'message to actor "task" (not run in a shell), starts ["x"]';

  it('keeps the actor line, is never counted as read-only and is never folded', () => {
    const rows = [...['ls', 'pwd', 'uptime', 'whoami', 'date'].map((command) => ({ shell: 'sh', command })), { shell: 'sh', command: 'df -h', actor: 'task', actorLine: LINE }];
    const entries = grantEntries(rows);
    expect(entries[5]).toMatchObject({ actorLine: LINE });
    expect(grantSections(entries).listed.map((e) => e.text)).toEqual(['df -h']);
    expect(grantSummary('m', entries)).toContain('1 message to an actor, 5 recognised read-only.');
  });

  it('the same text as a command and as a message are two entries', () => {
    expect(grantEntries([{ shell: 'sh', command: 'x' }, { shell: 'sh', command: 'x', actor: 'task', actorLine: LINE }])).toHaveLength(2);
  });
});

describe('grantEntries', () => {
  it('names the shell and the exact text of each entry; an exact command is not widened', () => {
    expect(grantEntries([{ shell: 'sh', command: 'systemctl status nginx' }])).toEqual([{ shell: 'sh', text: 'systemctl status nginx', widened: false }]);
  });

  it('a typed template is widened: the entry also matches other commands of the same form', () => {
    const [e] = grantEntries([{ shell: 'sh', command: 'systemctl status <unit:name(dot)>', typed: true }]);
    expect(e?.widened).toBe(true);
    expect(WIDENING_LINE).toMatch(/Also matches other commands of the same form/);
  });

  it('keeps the stdin rule and the expansion of an alias, and lists a repeated entry once', () => {
    const rows = [
      { shell: 'sh', command: '<@logs>', expanded: 'journalctl -n 5', input: STDIN },
      { shell: 'sh', command: '<@logs>', expanded: 'journalctl -n 5', input: STDIN },
      { shell: 'cmd', command: '<@logs>' },
    ];
    const out = grantEntries(rows);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ shell: 'sh', expanded: 'journalctl -n 5', stdin: STDIN });
  });
});

describe('setAllowTitle', () => {
  it('says n of m entries of the set and the machine', () => {
    expect(setAllowTitle({ picked: 2, total: 5, setName: 'flow remote', machines: 'thinkcentre' })).toBe('Allow 2 of 5 entries of "flow remote" on thinkcentre?');
    expect(setAllowTitle({ picked: 1, total: 1, setName: 'x', machines: 'm' })).toBe('Allow 1 of 1 entry of "x" on m?');
  });
});

describe('hintedLifetime: what the callers asked, applied or an explicit choice', () => {
  it('no ask with a lifetime: nothing to say, nothing applied', () => {
    expect(hintedLifetime([undefined, { why: 'rerun' }], false)).toEqual({});
  });

  it('every caller asks the same lifetime: it is pre-filled and the line says so', () => {
    const r = hintedLifetime([{ for: '1h' }, { for: '1h', why: 'x' }], false);
    expect(r.choice).toEqual({ kind: '1h', customKind: 'duration', customText: '' });
    expect(r.line).toBe('The caller asked for 1h: it is pre-filled below. You can change it.');
  });

  it('different asks: none is applied, the line lists them and says to pick one', () => {
    const r = hintedLifetime([{ times: 20 }, { for: '7d' }], false);
    expect(r.choice).toBeUndefined();
    expect(r.line).toBe('The callers asked different lifetimes (20 calls, 7d): none is applied. Pick one below.');
  });

  it('an ask the dialog cannot pre-fill is not applied and is said', () => {
    const r = hintedLifetime([{ for: 'weird' }], false);
    expect(r.choice).toBeUndefined();
    expect(r.line).toBe('The caller asked for weird, which cannot be pre-filled: pick a lifetime below.');
  });

  it('when the owner already chose the lifetime (bar, header), the ask is only reported', () => {
    const r = hintedLifetime([{ times: 20 }], true);
    expect(r.choice).toBeUndefined();
    expect(r.line).toBe('The caller asked for 20 calls. The lifetime below is the one you chose.');
  });
});

// MACH-255: a confirmation proportional to what changes.
describe('grantSections and grantSummary (MACH-255)', () => {
  const exact = (text: string, shell = 'sh') => ({ shell, text, widened: false });
  const typed = (text: string, shell = 'sh') => ({ shell, text, widened: true });

  it('a small set is listed whole, nothing folded', () => {
    const s = grantSections([exact('uname -a'), exact('df -h'), typed('flow show <f:name(dot)>')]);
    expect(s.folded).toHaveLength(0);
    expect(s.listed).toHaveLength(3);
  });

  it('a large set lists the wildcard, stdin and unrecognised entries and folds the recognised read-only exact ones', () => {
    const entries = [exact('uname -a'), exact('df -h'), exact('uptime'), exact('flow run x'), typed('flow show <f:name(dot)>'), { ...exact('jq .'), stdin: { format: 'json', chars: ['alnum'], maxBytes: 1 } as never }];
    const s = grantSections(entries);
    expect(s.folded.map((e) => e.text)).toEqual(['uname -a', 'df -h', 'uptime']);
    expect(s.listed.map((e) => e.text)).toEqual(['flow run x', 'flow show <f:name(dot)>', 'jq .']);
  });

  it('a single recognised read-only entry among many is not folded (one entry behind a fold is noise)', () => {
    const s = grantSections([exact('uname -a'), typed('a <x:int(1,2)>'), typed('b <x:int(1,2)>'), typed('c <x:int(1,2)>'), typed('d <x:int(1,2)>'), typed('e <x:int(1,2)>')]);
    expect(s.folded).toHaveLength(0);
  });

  it('the shell is one value when every entry has it, absent when they differ', () => {
    expect(grantSections([exact('a'), exact('b')]).shell).toBe('sh');
    expect(grantSections([exact('a'), exact('b', 'cmd')]).shell).toBeUndefined();
  });

  it('the summary counts the entries by what they allow', () => {
    const entries = [exact('uname -a'), exact('df -h'), typed('flow show <f:name(dot)>'), typed('flow v <f:name(dot)>'), exact('flow status')];
    expect(grantSummary('mac-m2', entries)).toBe('5 commands on mac-m2, shell sh: 2 recognised read-only, 2 with parameters that accept any value, 1 exact command not recognised as read-only.');
  });

  it('the summary of one entry and of mixed shells', () => {
    expect(grantSummary('m', [exact('uname -a')])).toBe('1 command on m, shell sh: 1 recognised read-only.');
    expect(grantSummary('m', [exact('uname -a'), exact('dir', 'cmd')])).toBe('2 commands on m, shells cmd and sh: 1 recognised read-only, 1 exact command not recognised as read-only.');
  });
});
