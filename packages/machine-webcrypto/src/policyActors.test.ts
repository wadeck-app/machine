import { assertPolicyBody as coreAssert, keyId as coreKeyId, nextPolicyBodyMany as coreMany, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, uuid } from '../test-support/kit.js';
import { assertPolicyBody, POLICY_DOMAIN } from './documents.js';
import { nextPolicyBodyMany } from './policyEdit.js';
import { summarize } from './signer/summary.js';

// MACH-331: the page reads and signs the `actor` of an entry like machine-core; the definition of an actor is not part of a policy (decision 207).

const NOW = 1_800_000_000;
const TARGET = uuid();
const KEY_ID = coreKeyId(newPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY_ID, now: NOW };
const MESSAGE: PolicyEntry = { shell: 'sh', command: 'task sync', actor: 'task' };
const LINE = 'message to actor "task" (not run in a shell), its program is set locally on the target machine (machine actor set)';
const policy = (defaults: PolicyEntry[] = [], over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: TARGET, version: 3, baseVersion: 2, adminKeyId: KEY_ID, issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 1000, defaults, peers: {}, ...over });

const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('the page reads actors like machine-core', () => {
  it('accepts an entry for an actor', () => {
    expect(() => assertPolicyBody(policy([MESSAGE]))).not.toThrow();
  });

  const bad: Array<[string, unknown]> = [
    ['an actors field', { ...policy(), actors: [{ name: 'task', command: ['x'] }] }],
    ['a bad actor name on an entry', policy([{ ...MESSAGE, actor: 'Not Valid' }])],
    ['actor present but undefined', policy([{ ...MESSAGE, actor: undefined }])],
  ];
  it.each(bad)('refuses %s with the same message as machine-core', (_name, body) => {
    expect(refusal(() => assertPolicyBody(body))).toBe(refusal(() => coreAssert(body)));
  });
});

describe('the page edits a policy with actors like machine-core', () => {
  it('signs the actor of a new entry', () => {
    const current = policy([{ shell: 'sh', command: 'uptime' }]);
    const web = nextPolicyBodyMany(current, ctx, [MESSAGE]);
    expect(web).toEqual(coreMany(current, ctx, [MESSAGE]));
    expect(web.changed && web.body.defaults).toContainEqual(MESSAGE);
  });

  it('refuses to turn a command into a message, or the reverse, with the text of machine-core', () => {
    const current = policy([{ shell: 'sh', command: 'task sync' }]);
    expect(refusal(() => nextPolicyBodyMany(current, ctx, [MESSAGE]))).toBe(refusal(() => coreMany(current, ctx, [MESSAGE])));
  });
});

describe('the signing window shows actors', () => {
  it('the entry widens and says where its program is set', () => {
    const s = summarize(POLICY_DOMAIN, policy([MESSAGE]), { now: NOW });
    expect(s.lines.filter((l) => l.widens).map((l) => l.text)).toEqual([`sh exact "task sync" | permanent | ${LINE}`]);
    expect(s.text).not.toContain('Actors defined');
  });
});
