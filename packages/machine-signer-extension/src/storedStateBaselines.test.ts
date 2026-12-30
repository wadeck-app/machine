import type { PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { U1, policyBody } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
import { EMPTY_STATE, MAX_BASELINES, StoredStateError, parseStoredState, type StoredState } from './storedState.js';
import { isRecord, parseJsonObject } from '@wadeck-app/machine-core/src/isRecord.js';

// The baselines of the stored state (spec browser-signer-extension.md section 18): schema version 2, strict, loud.

const KEY_ID = '0123456789abcdef0123456789abcdef';
const body = (): PolicyBody => policyBody() as unknown as PolicyBody;
const paired = (over: Partial<StoredState> = {}): StoredState => ({ ...EMPTY_STATE, paired: true, keyId: KEY_ID, publicKey: 'A'.repeat(43), origins: ['http://localhost:5173'], keyFile: '{"v":2}', ...over });
const withBaseline = (): StoredState => paired({ baselines: { [U1]: { body: body(), signedAt: 1_800_000_000 } } });
const baselinesOf = (s: Record<string, unknown>): Record<string, unknown> => {
  const baselines = s['baselines'];
  if (!isRecord(baselines)) {
    throw new Error('the raw state has no baselines object');
  }
  return baselines;
};
const raw = (s: StoredState): Record<string, unknown> => parseJsonObject(JSON.stringify(s), 'the parsed JSON');

describe('stored state schema 2: baselines', () => {
  it('the empty state is version 2 with no baseline', () => {
    expect(EMPTY_STATE).toMatchObject({ v: 2, baselines: {} });
  });

  it('a version 1 state (written before baselines existed) is read as version 2 with no baseline', () => {
    const old = raw(paired());
    old.v = 1;
    delete old.baselines;
    expect(parseStoredState(old)).toEqual(paired());
  });

  it('a version 1 state that holds baselines is refused: the field does not exist in version 1', () => {
    const old = raw(withBaseline());
    old.v = 1;
    expect(() => parseStoredState(old)).toThrow(/baselines/);
  });

  it('a baseline round-trips', () => {
    expect(parseStoredState(raw(withBaseline()))).toEqual(withBaseline());
  });

  it.each<[string, (s: Record<string, unknown>) => void]>([
    ['a key that is not the target of its body', s => { const baselines = baselinesOf(s); baselines[KEY_ID] = baselines[U1]; delete baselines[U1]; }],
    ['a body that is not a valid policy', s => { ((s.baselines as Record<string, { body: Record<string, unknown> }>)[U1]!.body).defaults = 'x'; }],
    ['a body signed by another admin key than the pinned one', s => { ((s.baselines as Record<string, { body: Record<string, unknown> }>)[U1]!.body).adminKeyId = 'f'.repeat(32); }],
    ['an unknown field of a baseline', s => { (s.baselines as Record<string, Record<string, unknown>>)[U1]!.extra = 1; }],
    ['a missing signedAt', s => { delete (s.baselines as Record<string, Record<string, unknown>>)[U1]!.signedAt; }],
    ['baselines that are a list', s => { s.baselines = []; }],
  ])('refuses %s, naming the field and the fix', (_name, mutate) => {
    const r = raw(withBaseline());
    mutate(r);
    expect(() => parseStoredState(r)).toThrow(StoredStateError);
    expect(() => parseStoredState(r)).toThrow(/baselines/);
    expect(() => parseStoredState(r)).toThrow(/Erase the extension's data/);
  });

  it('refuses baselines on an extension that is not paired (nothing to compare against, nothing should remain)', () => {
    const r = raw({ ...EMPTY_STATE, baselines: { [U1]: { body: body(), signedAt: 1 } } });
    expect(() => parseStoredState(r)).toThrow(/baselines/);
  });

  it(`refuses more than ${MAX_BASELINES} machines`, () => {
    const many: StoredState['baselines'] = {};
    for (let i = 0; i < MAX_BASELINES + 1; i++) {
      const uuid = `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`;
      many[uuid] = { body: { ...body(), target: uuid }, signedAt: i };
    }
    expect(() => parseStoredState(raw(paired({ baselines: many })))).toThrow(/baselines.*more than/);
  });
});
