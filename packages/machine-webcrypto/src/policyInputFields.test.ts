import { describe, expect, it } from 'vitest';
import type { PolicyBody } from '@wadeck-app/machine-core';
import { nextPolicyBody } from './policyEdit.js';

const ctx = { target: '11111111-1111-4111-8111-111111111111', adminKeyId: 'a'.repeat(32), now: 1_800_000_000 };

describe('nextPolicyBody (browser): an allow never drops the field list of the entry it replaces', () => {
  it('refuses an open input over a strict one', () => {
    const first = nextPolicyBody(undefined, ctx, { kind: 'allow', entry: { shell: 'sh', command: 'tool put', input: { format: 'json', maxBytes: 100, chars: ['json'], fields: [{ key: 'id', type: { kind: 'uuid' } }] } } });
    if (!first.changed) {
      throw new Error('not changed');
    }
    const body: PolicyBody = first.body;
    expect(() => nextPolicyBody(body, ctx, { kind: 'allow', entry: { shell: 'sh', command: 'tool put', input: { format: 'json', maxBytes: 100, chars: ['json'] } } })).toThrow(/field list/);
  });
});
