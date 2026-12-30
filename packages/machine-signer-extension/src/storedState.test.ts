import { describe, expect, it } from 'vitest';
import { EMPTY_STATE, StoredStateError, parseStoredState, type StoredState } from './storedState.js';
import { parseJsonObject } from '@wadeck-app/machine-core/src/isRecord.js';

const KEY_ID = '0123456789abcdef0123456789abcdef';
const PUBLIC_KEY = 'A'.repeat(43);
const paired = (): StoredState => ({ ...EMPTY_STATE, paired: true, keyId: KEY_ID, publicKey: PUBLIC_KEY, origins: ['http://localhost:5173'], keyFile: '{"v":2}', keep: '45', customMinutes: [45] });

describe('parseStoredState', () => {
  it('first run (nothing stored) is the empty state: not paired, 1 h, no custom duration', () => {
    expect(parseStoredState(undefined)).toEqual(EMPTY_STATE);
    expect(EMPTY_STATE).toMatchObject({ paired: false, keep: '60', customMinutes: [], origins: [], keyFile: null });
  });

  it('drops the removed sign-only setting of an older build, never reading it as damaged data', () => {
    expect(parseStoredState({ ...paired(), signOnlyWithExtension: true })).toEqual(paired());
  });

  it('reads back what it was given (round trip)', () => {
    expect(parseStoredState(JSON.parse(JSON.stringify(paired())))).toEqual(paired());
  });

  it.each<[string, (s: Record<string, unknown>) => void, RegExp]>([
    ['an unknown version', s => (s.v = 3), /version/],
    ['an unknown field', s => (s.extra = 1), /extra/],
    ['paired without a key id', s => (s.keyId = null), /keyId/],
    ['a malformed key id', s => (s.keyId = 'XYZ'), /keyId/],
    ['paired without a key file', s => (s.keyFile = null), /keyFile/],
    ['paired without an origin', s => (s.origins = []), /origins/],
    ['an origin with a path', s => (s.origins = ['http://localhost:5173/x']), /origins/],
    ['a keep that is not a choice', s => (s.keep = '77'), /keep/],
    ['a custom duration above the maximum', s => (s.customMinutes = [45, 241]), /customMinutes/],
    ['a custom duration that is a preset', s => (s.customMinutes = [45, 15]), /customMinutes/],
    ['a duplicated custom duration', s => (s.customMinutes = [45, 45]), /customMinutes/],
    ['a non-integer custom duration', s => (s.customMinutes = [45, 1.5]), /customMinutes/],
    ['too many custom durations', s => (s.customMinutes = [2, 3, 4, 6, 7, 8, 9, 10, 11]), /customMinutes/],
    ['a non-boolean flag', s => (s.paired = 'yes'), /paired/],
  ])('refuses %s, naming the field and the fix', (_name, mutate, field) => {
    const raw = parseJsonObject(JSON.stringify(paired()), 'the parsed JSON');
    mutate(raw);
    expect(() => parseStoredState(raw)).toThrow(StoredStateError);
    expect(() => parseStoredState(raw)).toThrow(field);
    expect(() => parseStoredState(raw)).toThrow(/Remove and reinstall|reset|clear/i);
  });

  it('refuses something that is not an object', () => {
    expect(() => parseStoredState('x')).toThrow(StoredStateError);
    expect(() => parseStoredState(null)).toThrow(StoredStateError);
  });
});
