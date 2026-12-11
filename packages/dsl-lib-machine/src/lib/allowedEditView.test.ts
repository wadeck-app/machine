import { describe, expect, it } from 'vitest';
import type { AllowedEntryData } from '../components/AllowedList.js';
import { commandFields, editNotes, editWarning } from './allowedEditView.js';

// What the confirmation of a delete or of a change of lifetime says: one field per command, and a warning that names what stops or changes.

const row = (text: string, peerName = ''): AllowedEntryData => ({ shell: 'bash', text, index: 0, peerUuid: 'p', peerName }) as unknown as AllowedEntryData;

describe('allowedEditView', () => {
  it('a single command is "Command", several are numbered with their shell', () => {
    expect(commandFields([row('ls')], 'delete', undefined)).toEqual([{ label: 'Command', value: 'ls' }]);
    expect(commandFields([row('ls'), row('pwd', 'box')], 'delete', undefined)).toEqual([
      { label: 'Command 1', value: 'bash ls' },
      { label: 'Command 2', value: 'bash pwd (own list of box)' },
    ]);
  });

  it('says nothing about the policy while it is not prepared', () => {
    expect(editNotes(undefined, [row('ls')], 'delete', { name: 'box', isSelf: true })).toEqual([]);
  });

  it('the warning of a deletion says the commands stop being allowed; a lifetime change gives the words', () => {
    expect(editWarning(1, 'delete', 'box', null)).toContain('This command stops being allowed on box');
    expect(editWarning(2, 'lifetime', 'box', 'allowed once')).toContain('these commands are allowed on box for every peer that may run them: allowed once.');
  });
});
