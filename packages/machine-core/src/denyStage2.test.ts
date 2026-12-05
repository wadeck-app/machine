import { describe, expect, it } from 'vitest';
import { blockedList } from './allowedList.js';
import type { DenyEntry } from './policy.js';
import { RUN_CODES, refusalDocument } from './runOutcome.js';

// Deny list, stage 2 (deny-list.md): the run code of a block and the list the readers show (`machine allowed`, `admin allow --list`, the daemon answer).

describe('refused:deny-listed (DL-12, section 4d)', () => {
  it('is appended LAST to the released list of codes', () => {
    expect(RUN_CODES.at(-1)).toBe('refused:deny-listed');
    expect(RUN_CODES.at(-2)).toBe('refused:cannot-be-allowed');
  });
  it('a refusal with the reason deny-listed has that code, exit data empty, the text kept', () => {
    const d = refusalDocument({ type: 'refused', reason: 'deny-listed', message: 'sh "reboot" is blocked' }, 'refused by laptop: deny-listed: sh "reboot" is blocked', { sentInput: false });
    expect(d).toMatchObject({ type: 'refused', code: 'refused:deny-listed', reason: 'deny-listed', exitCode: null });
    expect(d.message).toContain('refused by laptop');
  });
});

describe('blockedList: the deny list as data', () => {
  it('numbers from 1 in the signed order, with the text as signed, the typed tag and the reason when there is one', () => {
    const deny: DenyEntry[] = [
      { shell: 'sh', command: 'reboot', reason: 'never on the NAS' },
      { shell: 'bash', template: 'kill <p:int(1,99)>' },
    ];
    expect(blockedList({ deny })).toEqual([
      { index: 1, shell: 'sh', text: 'reboot', typed: false, reason: 'never on the NAS' },
      { index: 2, shell: 'bash', text: 'kill <p:int(1,99)>', typed: true },
    ]);
  });
  it('is empty for a body without deny (the field is omitted when empty)', () => {
    expect(blockedList({})).toEqual([]);
  });
});
