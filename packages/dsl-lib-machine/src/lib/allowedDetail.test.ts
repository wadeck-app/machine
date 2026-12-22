import { describe, expect, it } from 'vitest';
import type { AllowedEntryData } from '../components/AllowedList.js';
import { allowedActionTips, detailFacts, summaryParts, whoCanRun, withdrawHint } from './allowedDetail.js';

// What a person deciding about an allowed command needs: who may run it, how long, when it was last used, how to withdraw it. Short, no repetition of a column.

const row = (over: Partial<AllowedEntryData> = {}): AllowedEntryData =>
  ({ key: 'k', listLabel: 'default', listTitle: 'Default list (...)', peerName: '', peerUuid: '', index: 3, shell: 'sh', text: 'ls', typed: false, lifetimeText: 'permanent', limited: false, limitNote: '', maxCalls: null, expiresAt: null,
    lastUsedAt: null, lastUsedSort: -1, lastUsedText: 'never', lastUsedNote: '', removeCommand: '', ...over }) as AllowedEntryData;

describe('allowedDetail', () => {
  it('who can run it: every trusted peer for the default list, the one peer for an own list', () => {
    expect(whoCanRun(row())).toBe('every trusted peer');
    expect(whoCanRun(row({ listLabel: 'only for desktop', peerName: 'desktop' }))).toBe('only desktop');
  });

  it('the facts hold only what a column does not already say: a permanent, never-dated entry has just the who', () => {
    expect(detailFacts(row(), true)).toEqual([{ label: 'Who', value: 'every trusted peer' }]);
  });

  it('a limited entry adds its limit and the counter note; a known last use adds it', () => {
    const facts = detailFacts(row({ limited: true, lifetimeText: '3 calls', limitNote: 'calls left: not shown, the counter is kept on laptop', lastUsedAt: 5, lastUsedText: '2 h ago' }), true);
    expect(facts).toEqual([
      { label: 'Who', value: 'every trusted peer' },
      { label: 'Limit', value: '3 calls (calls left: not shown, the counter is kept on laptop)' },
      { label: 'Last used', value: '2 h ago' },
    ]);
  });

  it('a typed entry says what its placeholders are, in a few words', () => {
    expect(detailFacts(row({ typed: true }), false)).toContainEqual({ label: 'Typed', value: 'each <placeholder> accepts only its type' });
  });

  it('the command it expands to (alias) is a fact', () => {
    expect(detailFacts(row({ expanded: 'ls -la' }), false)).toContainEqual({ label: 'Runs', value: 'ls -la' });
  });

  it('withdraw hint: nothing where the buttons do it, the terminal command (or the reason) where they do not', () => {
    expect(withdrawHint(row({ removeCommand: 'machine admin allow laptop --remove --index 3' }), true)).toBeUndefined();
    expect(withdrawHint(row({ removeCommand: 'machine admin allow laptop --remove --index 3' }), false)).toEqual({ command: 'machine admin allow laptop --remove --index 3' });
    expect(withdrawHint(row(), false)).toEqual({ reason: 'sign the change on the admin machine' });
  });

  it('the facts of a read-only machine end with the withdraw command', () => {
    expect(detailFacts(row({ removeCommand: 'machine admin allow laptop --remove --index 3' }), false).at(-1)).toEqual({ label: 'Withdraw', value: 'machine admin allow laptop --remove --index 3', mono: true });
  });

  it('the one-line summary: who, the limit when limited, the last use when known', () => {
    expect(summaryParts(row())).toEqual(['every trusted peer']);
    expect(summaryParts(row({ limited: true, lifetimeText: '3 of 5 calls left', lastUsedAt: 5, lastUsedText: '2 h ago' }))).toEqual(['every trusted peer', '3 of 5 calls left', 'used 2 h ago']);
  });

  it('the tooltips of the edit and delete icons say what the action DOES', () => {
    const t = allowedActionTips();
    expect(t.lifetime).toBe('Change how long this command stays allowed: you sign the new lifetime, the counters start again.');
    expect(t.delete).toBe('Withdraw this command: you sign the change, the machine then refuses it (or holds it for your answer).');
  });
});
