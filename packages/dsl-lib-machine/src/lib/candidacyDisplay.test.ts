import { describe, expect, it } from 'vitest';
import type { CandidacyTableRow } from '../components/CandidaciesTable.js';
import { expansionText, statusVariant } from './candidacyDisplay.js';

describe('statusVariant', () => {
  it('is danger when the candidacy has problems, whatever its status', () => {
    expect(statusVariant({ statusText: 'Approved by me', problems: ['x'] })).toBe('danger');
  });
  it('tells approved, relay status and the rest apart', () => {
    expect(statusVariant({ statusText: 'Approved 2 min ago', problems: [] })).toBe('success');
    expect(statusVariant({ statusText: 'Relay status: gone', problems: [] })).toBe('default');
    expect(statusVariant({ statusText: 'Pending', problems: [] })).toBe('warning');
  });
});

describe('expansionText', () => {
  const row = (over: Partial<CandidacyTableRow>): CandidacyTableRow => ({ name: 'laptop', statusText: 'Pending', bindingText: '- host: h', problems: [], canDecide: true, ...over }) as CandidacyTableRow;
  it('adds the name only when the details do not carry it', () => {
    expect(expansionText(row({}))).toContain('- name: laptop');
    expect(expansionText(row({ bindingText: '- name: laptop\n- host: h' })).match(/- name: /g)).toHaveLength(1);
  });
  it('says there is nothing to reject for an expired candidacy', () => {
    expect(expansionText(row({ canDecide: false, problems: ['the candidacy is expired'] }))).toContain('Nothing to reject');
    expect(expansionText(row({ canDecide: true, problems: ['the candidacy is expired'] }))).not.toContain('Nothing to reject');
  });
});
