import { describe, expect, it } from 'vitest';
import { denyCardTitle, deniedText, emptyTableText } from './requestsTableText.js';
import type { TableRow } from './requestsTableRows.js';

const held = (command: string, machine?: string): TableRow => ({ key: command, src: { kind: 'held', row: { id: command, command, peerText: 'alice', ...(machine !== undefined ? { machine: { uuid: 'u', name: machine } } : {}) }, left: 5, answered: false } }) as unknown as TableRow;
const refused = (command: string): TableRow => ({ key: command, command, src: { kind: 'refused', row: { command }, group: {} } }) as unknown as TableRow;
const set = (name: string): TableRow => ({ key: name, command: name, src: { kind: 'set', item: {}, left: 5, answered: false } }) as unknown as TableRow;

describe('deniedText', () => {
  it('names the command, the machine told and the reason of one request', () => {
    expect(deniedText([held('ls', 'box')], 'no')).toBe('Denied ls on box (box was told): nothing was signed. The caller was told: no');
  });
  it('names the sender of a request of this machine', () => {
    expect(deniedText([held('ls')], 'no')).toContain('Denied ls from alice');
  });
  it('counts a batch, and says how many refused rows were only hidden', () => {
    const text = deniedText([held('a'), held('b'), refused('c')], 'why');
    expect(text).toContain('Denied 2 requests');
    expect(text).toContain('The callers were told: why');
    expect(text).toContain('. 1 refused request is hidden from the list');
  });
  it('names a single set', () => {
    expect(deniedText([set('S')], 'x')).toContain('Denied the set "S"');
  });
});

describe('denyCardTitle', () => {
  it('counts the requests answered and the refused rows hidden', () => {
    expect(denyCardTitle([held('a')])).toBe('Deny 1 request');
    expect(denyCardTitle([held('a'), held('b'), refused('c'), refused('d')])).toBe('Deny 2 requests and hide 2 refused');
  });
});

describe('emptyTableText', () => {
  const base = { rows: 0, hiddenCount: 0, stateFilter: 'waiting', query: '', shown: 0, emptyMessage: 'Nothing is waiting.' };
  it('says every refused request is hidden when only hidden ones remain', () => {
    expect(emptyTableText({ ...base, hiddenCount: 3 })).toContain('Every refused request is hidden (3)');
  });
  it('says the page message when there is no request at all', () => {
    expect(emptyTableText(base)).toBe('Nothing is waiting.');
  });
  it('points to the Refused filter when only refused rows exist', () => {
    expect(emptyTableText({ ...base, rows: 2 })).toBe('Nothing is waiting. 2 refused are behind the Refused filter.');
  });
  it('says no match otherwise', () => {
    expect(emptyTableText({ ...base, rows: 2, stateFilter: 'all', shown: 0 })).toBe('No request matches the filters');
  });
});
