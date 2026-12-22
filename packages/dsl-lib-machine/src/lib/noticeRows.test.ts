import { describe, expect, it } from 'vitest';
import { machinesToHold, mergeExpired, mergeNotices, noticeNote, noticeNoteShort, type NoticeData } from './noticeRows.js';
import type { InputDeclaration } from '@wadeck-app/machine-core';

const SELF = '22222222-2222-4222-8222-222222222222';
const LAPTOP = '33333333-3333-4333-8333-333333333333';
const THINK = '11111111-1111-4111-8111-111111111111';
const RECEIVED = Math.floor(new Date(2026, 10, 21, 14, 2, 30).getTime() / 1000);

const notice = (over: Partial<NoticeData> = {}): NoticeData => ({
  id: 'aaaa1111-0000-4000-8000-000000000000',
  machine: LAPTOP,
  machineName: 'laptop',
  peerText: 'thinkcentre',
  peer: THINK,
  shell: 'sh',
  command: 'ls -l',
  commandTruncated: false,
  state: 'held',
  secondsLeft: 300,
  receivedAt: RECEIVED,
  ...over,
});

const merge = (notices: NoticeData[], over: Partial<Parameters<typeof mergeNotices>[0]> = {}) => mergeNotices({ notices, selfUuid: SELF, loadedMachines: new Set(), holdMachines: new Set(), machines: [], allowAvailable: true, ...over });

describe('machinesToHold', () => {
  const base = { peers: [{ uuid: LAPTOP }, { uuid: THINK }], enabled: true, pinNeeded: false, readOnce: false, error: null, answered: [] as string[] };
  it('while the first read is expected or running, every peer that has not answered is held', () => {
    expect([...machinesToHold(base)]).toEqual([LAPTOP, THINK]);
    expect([...machinesToHold({ ...base, answered: [THINK] })]).toEqual([LAPTOP]);
  });
  it('nothing is held once a read went through, when no read can happen (not enabled, PIN needed) or when the whole read failed', () => {
    expect(machinesToHold({ ...base, readOnce: true }).size).toBe(0);
    expect(machinesToHold({ ...base, enabled: false }).size).toBe(0);
    expect(machinesToHold({ ...base, pinNeeded: true }).size).toBe(0);
    expect(machinesToHold({ ...base, error: 'boom' }).size).toBe(0);
  });
});

describe('command alias on a notice (read time, computed by the daemon)', () => {
  it('a held and a refused notice carry what the alias stands for, or the note why there is none, to the one Command cell', () => {
    const merged = merge([notice({ expanded: 'echo hello world', command: '<@say> world' }), notice({ id: 'bbbb2222-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null, command: '<@gone> x', expansionNote: '<@gone> is not defined in the last policy signed for laptop (v3): see machine requests laptop' }), notice({ id: 'cccc3333-0000-4000-8000-000000000000', command: 'ls' })]);
    expect(merged.held.find((h) => h.command === '<@say> world')?.expanded).toBe('echo hello world');
    expect(merged.held.find((h) => h.command === 'ls')).not.toHaveProperty('expanded');
    expect(merged.refused[0]?.rows[0]?.expansionNote).toMatch(/^<@gone> is not defined in the last policy signed for laptop/);
  });
  it('an expired notice keeps it too', () => {
    const rows = mergeExpired({ expired: [notice({ expanded: 'echo hello world', command: '<@say> world' })], machines: [] });
    expect(rows[0]?.expanded).toBe('echo hello world');
  });
});

describe('command alias note and renewal expansion on a notice', () => {
  const NOTE = '<@gone> is not defined in the last policy signed for laptop (v3)';
  const renewal = { reason: 'expired' as const, entry: '<@say> world', typed: false, own: false, note: 'expired at noon' };
  it('the note and the renewal expansion reach the held row and the refused row, apart from expanded', () => {
    const merged = merge([notice({ expansionNote: NOTE, renewal, renewalExpanded: 'echo hello world' }), notice({ id: 'bbbb2222-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null, command: '<@gone> x', expansionNote: NOTE, renewal, renewalExpanded: 'echo hello world' })]);
    expect(merged.held[0]?.expansionNote).toBe(NOTE);
    expect(merged.held[0]?.expanded).toBeUndefined();
    expect(merged.held[0]?.renewalExpanded).toBe('echo hello world');
    expect(merged.refused[0]?.rows[0]?.expansionNote).toBe(NOTE);
    expect(merged.refused[0]?.rows[0]?.renewalExpanded).toBe('echo hello world');
  });
  it('an expired notice keeps the note', () => {
    expect(mergeExpired({ expired: [notice({ expansionNote: NOTE })], machines: [] })[0]?.expansionNote).toBe(NOTE);
  });
});

describe('noticeNote', () => {
  it('names the machine that reported and the time, in ONE line (the tooltip of the Reported badge): the info is from its notice, not read just now', () => {
    expect(noticeNote('laptop', RECEIVED)).toBe('Reported by laptop at 14:02, not read just now.');
    // 12 words at most for a machine name of 3 words.
    expect(noticeNote('my old laptop', RECEIVED).split(' ').length).toBeLessThanOrEqual(12);
  });
});

describe('noticeNoteShort', () => {
  // The label of the badge of a table cell: ONE word, no sentence in the cell; the line that says what it means is `note`, the tooltip of the badge.
  it('is the word Reported', () => {
    expect(noticeNoteShort()).toBe('Reported');
  });

  it('holds no machine name, no time and no instruction: the section heading, First/Last and the full note say them', () => {
    expect(noticeNoteShort()).not.toMatch(/[0-9]|unlock|laptop/i);
  });

  it('a notice row carries both: the short line for the cell and the full sentence', () => {
    const { held, refused } = merge([notice(), notice({ id: 'bbbb2222-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null })]);
    expect(held[0]).toMatchObject({ noteShort: 'Reported', note: noticeNote('laptop', RECEIVED) });
    expect(refused[0]?.rows[0]).toMatchObject({ noteShort: 'Reported', note: noticeNote('laptop', RECEIVED) });
  });
});

describe('mergeNotices', () => {
  it('a notice row carries the time it was reported (epoch seconds): the unified table sorts on it', () => {
    const { held, refused } = merge([notice(), notice({ id: 'bbbb2222-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null })]);
    expect(refused[0]?.rows[0]?.lastSeenAt).toBe(RECEIVED);
    expect(held[0]?.reportedAt).toBe(RECEIVED);
  });

  it('a held notice becomes a held row of the machine that reported it, with Allow for that machine and the Deny hint ON that machine', () => {
    const { held } = merge([notice()]);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({
      id: 'aaaa1111-0000-4000-8000-000000000000',
      peerText: 'thinkcentre',
      shell: 'sh',
      command: 'ls -l',
      secondsLeft: 300,
      machine: { uuid: LAPTOP, name: 'laptop' },
      canAllow: true,
      note: 'Reported by laptop at 14:02, not read just now.',
    });
    // The Deny button is offered like for any row; the machine to tell is the one that holds it (decision 85).
    expect(held[0]).not.toHaveProperty('denyText');
  });

  it('a refused notice becomes a row in a section of the machine that reported it', () => {
    const { refused } = merge([notice({ state: 'refused', secondsLeft: null })]);
    expect(refused).toHaveLength(1);
    expect(refused[0]?.machine).toEqual({ uuid: LAPTOP, name: 'laptop' });
    expect(refused[0]?.rows[0]).toMatchObject({ peerText: 'thinkcentre', shell: 'sh', command: 'ls -l', canAllow: true, note: noticeNote('laptop', RECEIVED) });
  });

  it('keeps the command as it is (escaping is the job of the text node), whatever it contains', () => {
    const nasty = '<img src=x onerror=alert(1)>; echo "$(id)"';
    expect(merge([notice({ command: nasty })]).held[0]?.command).toBe(nasty);
  });

  it('a truncated command is marked and Allow is not offered for it (it would sign another command)', () => {
    const { held } = merge([notice({ commandTruncated: true })]);
    expect(held[0]).toMatchObject({ canAllow: false, commandTruncated: true });
    expect(held[0]?.nextCommand).toMatch(/truncated.*Unlock the admin key/);
    const { refused } = merge([notice({ state: 'refused', secondsLeft: null, commandTruncated: true })]);
    expect(refused[0]?.rows[0]).toMatchObject({ canAllow: false, commandTruncated: true });
  });

  it('where Allow is not available here the row shows the command to run instead', () => {
    const { held } = merge([notice()], { allowAvailable: false });
    expect(held[0]?.canAllow).toBe(false);
    expect(held[0]?.nextCommand).toBe('machine admin allow laptop --shell sh -- "ls -l"');
  });

  it('the live rows win: every notice of a machine that was loaded is dropped (same request id, or a request that is no longer there)', () => {
    const { held, refused } = merge([notice(), notice({ id: 'bbbb2222-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null }), notice({ machine: THINK, machineName: 'thinkcentre', id: 'cccc3333-0000-4000-8000-000000000000' })], { loadedMachines: new Set([LAPTOP]) });
    expect(refused).toEqual([]);
    expect(held.map((h) => h.id)).toEqual(['cccc3333-0000-4000-8000-000000000000']);
  });

  it('a held machine shows none of its notices yet (its live answer is expected), the others stay', () => {
    const { held, refused } = merge([notice(), notice({ id: 'bbbb2222-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null }), notice({ machine: THINK, machineName: 'thinkcentre', id: 'cccc3333-0000-4000-8000-000000000000' })], { holdMachines: new Set([LAPTOP]) });
    expect(refused).toEqual([]);
    expect(held.map((h) => h.id)).toEqual(['cccc3333-0000-4000-8000-000000000000']);
  });

  it('a notice about this machine itself is not shown (its own rows are live)', () => {
    expect(merge([notice({ machine: SELF, machineName: 'midgard2' })])).toEqual({ held: [], refused: [] });
  });

  it('the machine filter keeps only the notices of that machine', () => {
    const list = [notice(), notice({ machine: THINK, machineName: 'thinkcentre', id: 'cccc3333-0000-4000-8000-000000000000' })];
    expect(merge(list, { machines: [THINK] }).held.map((h) => h.machine?.name)).toEqual(['thinkcentre']);
    expect(merge(list, { machines: [SELF] })).toEqual({ held: [], refused: [] });
    expect(merge(list).held).toHaveLength(2);
  });

  it('several machines chosen keep the notices of each of them; an empty choice keeps all of them', () => {
    const list = [notice(), notice({ machine: THINK, machineName: 'thinkcentre', id: 'cccc3333-0000-4000-8000-000000000000' })];
    expect(merge(list, { machines: [THINK, LAPTOP] }).held.map((h) => h.machine?.name).sort()).toEqual(['laptop', 'thinkcentre']);
    expect(merge(list, { machines: [LAPTOP, SELF] }).held.map((h) => h.machine?.name)).toEqual(['laptop']);
    expect(merge(list, { machines: [] }).held).toHaveLength(2);
  });

  it('the expired notices follow the same choice of machines', () => {
    const list = [notice({ id: 'dddd4444-0000-4000-8000-000000000000' }), notice({ machine: THINK, machineName: 'thinkcentre', id: 'eeee5555-0000-4000-8000-000000000000' })];
    expect(mergeExpired({ expired: list, machines: [] }).map((r) => r.machine.name)).toEqual(['laptop', 'thinkcentre']);
    expect(mergeExpired({ expired: list, machines: [THINK] }).map((r) => r.machine.name)).toEqual(['thinkcentre']);
    expect(mergeExpired({ expired: list, machines: [THINK, LAPTOP] }).map((r) => r.machine.name)).toEqual(['laptop', 'thinkcentre']);
  });

  it('a request id reported twice by the same machine appears once (the first, newest)', () => {
    const { held } = merge([notice({ receivedAt: RECEIVED + 5 }), notice({ receivedAt: RECEIVED })]);
    expect(held).toHaveLength(1);
    expect(held[0]?.note).toContain('14:02');
  });

  // The table keys a refused row by machine, peer, shell and command (selection, hide, Allow): two rows with the same four values would be selected together.
  it('a refused command reported twice by the same machine (two request ids) appears once (the newest)', () => {
    const { refused } = merge([notice({ id: 'r2', state: 'refused', receivedAt: RECEIVED + 5 }), notice({ id: 'r1', state: 'refused', receivedAt: RECEIVED })]);
    expect(refused).toHaveLength(1);
    expect(refused[0]?.rows).toHaveLength(1);
    expect(refused[0]?.rows[0]?.notice?.id).toBe('r2');
  });

  it('the label is the machine that REPORTED, never a name found in the notice', () => {
    const { held } = merge([notice({ peerText: 'laptop-fake', machineName: 'laptop' })]);
    expect(held[0]?.machine?.name).toBe('laptop');
    expect(held[0]?.note).toContain('Reported by laptop at');
    expect(held[0]?.note).not.toContain('laptop-fake');
  });

  it('groups the refused rows by machine, in order of arrival', () => {
    const { refused } = merge([
      notice({ state: 'refused', secondsLeft: null, id: 'a0000000-0000-4000-8000-000000000001' }),
      notice({ state: 'refused', secondsLeft: null, machine: THINK, machineName: 'thinkcentre', id: 'a0000000-0000-4000-8000-000000000002' }),
      notice({ state: 'refused', secondsLeft: null, id: 'a0000000-0000-4000-8000-000000000003', command: 'df' }),
    ]);
    expect(refused.map((s) => [s.machine.name, s.rows.length])).toEqual([
      ['laptop', 2],
      ['thinkcentre', 1],
    ]);
  });
});

describe('mergeNotices: a notice that waits for a renewal', () => {
  const renewal = { reason: 'exhausted' as const, entry: 'orch stop', typed: false, own: false, maxCalls: 1, used: 1, note: 'entry used 1 of 1 call(s)' };

  it('the held row carries the renewal and its exact command replaces the entry (--renew, the entry text, the old limit)', () => {
    const { held } = merge([notice({ command: 'orch stop', renewal })]);
    expect(held[0]?.renewal).toEqual(renewal);
    expect(held[0]?.nextCommand).toBe('machine admin allow laptop --renew --shell sh --times 1 -- "orch stop"');
  });

  it('a typed entry is renewed by its template', () => {
    const typed = { ...renewal, entry: 'orch logs <j:name>', typed: true, maxCalls: 3, used: 3, note: 'entry used 3 of 3 call(s)' };
    const { held } = merge([notice({ command: 'orch logs abc', renewal: typed })]);
    expect(held[0]?.nextCommand).toBe('machine admin allow laptop --renew --shell sh --times 3 -- "orch logs <j:name>"');
  });

  it('a notice without a renewal has none', () => {
    expect(merge([notice()]).held[0]).not.toHaveProperty('renewal');
  });
});

describe('mergeNotices: a notice that carries what the caller asked for (decision 96)', () => {
  it('the held row carries the ask and its exact command suggests --times n / --for d (nothing for permanent); the owner edits it', () => {
    const at = (ask: NonNullable<NoticeData['ask']>) => merge([notice({ command: 'orch deploy', ask })]).held[0];
    expect(at({ times: 3, why: 'rerun' })?.ask).toEqual({ times: 3, why: 'rerun' });
    expect(at({ times: 3 })?.nextCommand).toBe('machine admin allow laptop --shell sh --times 3 -- "orch deploy"');
    expect(at({ for: '30m' })?.nextCommand).toBe('machine admin allow laptop --shell sh --for 30m -- "orch deploy"');
    expect(at({ for: 'permanent' })?.nextCommand).toBe('machine admin allow laptop --shell sh -- "orch deploy"');
  });

  it('the held row carries the stdin declaration of the caller, and its exact command suggests the same flags (queue-owner report, 2026-12-05)', () => {
    const inputDecl = { format: 'text' as const, maxBytes: 16384, chars: ['letters', 'digits', 'slash', 'plus', 'equal'] as never };
    const row = merge([notice({ command: 'tar xzf -', inputDecl })]).held[0];
    expect(row?.inputDecl).toEqual(inputDecl);
    expect(row?.nextCommand).toBe('machine admin allow laptop --shell sh --stdin text --stdin-max 16k --stdin-chars letters+digits+slash+plus+equal -- "tar xzf -"');
    expect(merge([notice({ command: 'ls' })]).held[0]).not.toHaveProperty('inputDecl');
  });

  it('a notice without an ask has no ask key', () => {
    expect(merge([notice({ command: 'ls' })]).held[0]).not.toHaveProperty('ask');
  });
});

describe('stdin declaration on a notice (stdin-input.md, MACH-117)', () => {
  const decl: InputDeclaration = { format: 'json', maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'] };
  it('a refused notice keeps the declaration the caller made, to the row the Allow signs and to its allow line', () => {
    const merged = merge([notice({ id: 'bbbb2222-0000-4000-8000-000000000000', state: 'refused', secondsLeft: null, command: 'queue pull', inputDecl: decl })]);
    const row = merged.refused[0]?.rows[0];
    expect(row?.inputDecl).toEqual(decl);
    expect(row?.nextCommand).toContain('--stdin json');
  });
  it('a held notice keeps it (unchanged)', () => {
    expect(merge([notice({ inputDecl: decl })]).held[0]?.inputDecl).toEqual(decl);
  });
});
