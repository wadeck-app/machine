import { describe, expect, it } from 'vitest';
import { readExpansion, readRenewalExpansion } from './aliasReading.js';

// What a row shows of a command alias at READ time (command-aliases.md section 5, T-03): the expansion from a signed table, or the note that says why there is none.
const table = [{ name: 'say', text: 'echo hello' }];
const missing = (name: string): string => `<@${name}> is not defined in the policy in force`;

describe('readExpansion', () => {
  it('no alias in the command: nothing', () => {
    expect(readExpansion('echo plain', table, missing)).toEqual({});
  });
  it('a defined alias: the expansion', () => {
    expect(readExpansion('<@say> world', table, missing)).toEqual({ expanded: 'echo hello world' });
  });
  it('an alias the table does not define: a note naming it, never nothing', () => {
    expect(readExpansion('<@gone> x', table, missing)).toEqual({ expansionNote: '<@gone> is not defined in the policy in force' });
  });
  it('no table at all: the same note', () => {
    expect(readExpansion('<@say> x', undefined, missing)).toEqual({ expansionNote: '<@say> is not defined in the policy in force' });
  });
  it('a use the target would refuse (glued): a note with the rule', () => {
    const r = readExpansion('echo a<@say>', table, missing);
    expect(r.expanded).toBeUndefined();
    expect(r.expansionNote).toContain('cannot be expanded');
  });
});

describe('readRenewalExpansion', () => {
  it('the entry of a renewal is expanded with the same table', () => {
    expect(readRenewalExpansion('<@say> <id:name>', table, missing)).toBe('echo hello <id:name>');
  });
  it('an entry without alias, or an alias that is gone: nothing (the note belongs to the command)', () => {
    expect(readRenewalExpansion('echo plain', table, missing)).toBeUndefined();
    expect(readRenewalExpansion('<@gone> x', table, missing)).toBeUndefined();
  });
});
