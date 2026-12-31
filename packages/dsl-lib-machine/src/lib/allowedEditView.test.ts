import { describe, expect, it } from 'vitest';
import type { AllowedEntryData } from '../components/AllowedList.js';
import type { EditPrepared } from './allowedEdit.js';
import { commandLines, editConsequence, editDetails, emptiedWarning } from './allowedEditView.js';

// What the confirmation of a delete or of a change of lifetime says: one line per command, ONE consequence, a warning only when the deletion empties a list.

const row = (text: string, peerName = '', shell = 'bash'): AllowedEntryData => ({ shell, text, index: 0, peerUuid: 'p', peerName }) as unknown as AllowedEntryData;
const prepared = (over: Partial<EditPrepared> = {}): EditPrepared => ({ fromVersion: 2, toVersion: 3, defaultCount: 0, emptiedPeerLists: [], emptiedDefaults: false, entries: [], widening: false, ...over }) as unknown as EditPrepared;

describe('allowedEditView', () => {
  it('one line per command, "<shell> <text>", the machine is in the title (no Machine field, no per-command box)', () => {
    expect(commandLines([row('ipconfig', '', 'cmd'), row('ipconfig', '', 'sh')], 'delete', undefined)).toEqual(['cmd ipconfig', 'sh ipconfig']);
    expect(commandLines([row('pwd', 'box')], 'delete', undefined)).toEqual(['bash pwd (own list of box)']);
  });

  it('a deletion has ONE short consequence sentence; a change of lifetime has none', () => {
    expect(editConsequence(2, 'delete')).toBe('Peers that run them are refused, or held for your answer.');
    expect(editConsequence(1, 'delete')).toBe('Peers that run it are refused, or held for your answer.');
    expect(editConsequence(2, 'lifetime')).toBe('');
  });

  it('a command line of a change of lifetime has no "(widens)" mark: the dialog says it once', () => {
    const next = prepared({ entries: [{ ref: { index: 0, peerUuid: 'p' }, lifetimeBefore: 'once', lifetimeAfter: 'permanent', widens: true }] } as never);
    expect(commandLines([row('ls')], 'lifetime', next)).toEqual(['bash ls: once -> permanent']);
  });

  it('warns only when the deletion empties the default list or the own list of a peer', () => {
    expect(emptiedWarning(undefined, [row('ls')], 'box')).toBeUndefined();
    expect(emptiedWarning(prepared(), [row('ls')], 'box')).toBeUndefined();
    expect(emptiedWarning(prepared({ emptiedDefaults: true }), [row('ls')], 'box')).toBe('The default list will be EMPTY: every trusted peer without a list of its own is refused every command on box.');
    expect(emptiedWarning(prepared({ emptiedPeerLists: ['p'] }), [row('ls', 'thinkcentre')], 'box')).toBe('The own list of thinkcentre will be EMPTY: it may then run nothing on box.');
  });

  it('the policy version and the destination are only in the folded details, nothing while the policy is not prepared', () => {
    expect(editDetails(undefined, { name: 'box', isSelf: true })).toEqual([]);
    expect(editDetails(prepared(), { name: 'box', isSelf: true })).toEqual(['Policy version 2 -> 3.', 'Signed here, then installed on box (this machine).']);
  });
});
