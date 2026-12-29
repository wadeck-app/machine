import { assertPolicyBody as coreAssert, keyId as coreKeyId, nextPolicyBodyMany as coreMany, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, uuid } from '../test-support/kit.js';
import { assertPolicyBody, POLICY_DOMAIN } from './documents.js';
import { nextPolicyBodyMany } from './policyEdit.js';
import { summarize } from './signer/summary.js';

// MACH-331: the page reads and signs `actors` of a policy and `actor` of an entry, like machine-core.

const NOW = 1_800_000_000;
const TARGET = uuid();
const KEY_ID = coreKeyId(newPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY_ID, now: NOW };
const ACTORS = [{ name: 'task', command: ['/usr/bin/task', 'apply'] }];
const MESSAGE: PolicyEntry = { shell: 'sh', command: 'task sync', actor: 'task' };
const START = 'message to actor "task" (not run in a shell), starts ["/usr/bin/task","apply"]';
const policy = (defaults: PolicyEntry[] = [], over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: TARGET, version: 3, baseVersion: 2, adminKeyId: KEY_ID, issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 1000, defaults, peers: {}, ...over });
const withActors = (defaults: PolicyEntry[] = [], over: Partial<PolicyBody> = {}): PolicyBody => policy(defaults, { actors: ACTORS, ...over });

const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('the page reads actors like machine-core', () => {
  it('accepts a policy with an actor definition and an entry for it', () => {
    expect(() => assertPolicyBody(withActors([MESSAGE]))).not.toThrow();
  });

  const bad: Array<[string, unknown]> = [
    ['actors is not a list', { ...withActors(), actors: {} }],
    ['an empty actors list', { ...withActors(), actors: [] }],
    ['an unknown field in a definition', { ...withActors(), actors: [{ ...ACTORS[0], env: 'x' }] }],
    ['an empty command', { ...withActors(), actors: [{ name: 'task', command: [] }] }],
    ['a bad actor name on an entry', withActors([{ ...MESSAGE, actor: 'Not Valid' }])],
    ['actor present but undefined', withActors([{ ...MESSAGE, actor: undefined }])],
  ];
  it.each(bad)('refuses %s with the same message as machine-core', (_name, body) => {
    expect(refusal(() => assertPolicyBody(body))).toBe(refusal(() => coreAssert(body)));
  });
});

describe('the page edits a policy with actors like machine-core', () => {
  it('keeps the definitions and signs the actor of a new entry', () => {
    const current = withActors([{ shell: 'sh', command: 'uptime' }]);
    const web = nextPolicyBodyMany(current, ctx, [MESSAGE]);
    expect(web).toEqual(coreMany(current, ctx, [MESSAGE]));
    if (!web.changed) {
      throw new Error('expected a change');
    }
    expect(web.body.actors).toEqual(ACTORS);
    expect(web.body.defaults).toContainEqual(MESSAGE);
  });

  it('refuses to turn a command into a message, or the reverse, with the text of machine-core', () => {
    const current = withActors([{ shell: 'sh', command: 'task sync' }]);
    expect(refusal(() => nextPolicyBodyMany(current, ctx, [MESSAGE]))).toBe(refusal(() => coreMany(current, ctx, [MESSAGE])));
  });
});

describe('the signing window shows actors', () => {
  const sum = (body: PolicyBody, baseline?: PolicyBody) => summarize(POLICY_DOMAIN, body, { now: NOW, ...(baseline === undefined ? {} : { baseline }) });
  const widening = (s: ReturnType<typeof sum>): string[] => s.lines.filter((l) => l.widens).map((l) => l.text);

  it('without baseline: the definition and the entry both widen and name the start command', () => {
    const s = sum(withActors([MESSAGE]));
    expect(widening(s)).toEqual(['task starts ["/usr/bin/task","apply"]', `sh exact "task sync" | permanent | ${START}`]);
    expect(s.text).toContain('without a shell');
  });

  it('says when an entry names an actor that the policy does not define', () => {
    const s = sum(policy([MESSAGE]));
    expect(s.text).toContain('message to actor "task" (not run in a shell), NOT defined on this machine: its messages wait until it is');
  });

  const next = (over: Partial<PolicyBody>): PolicyBody => withActors([MESSAGE], { version: 4, baseVersion: 3, ...over });

  it('against a baseline: an unchanged definition does not widen', () => {
    const s = sum(next({}), withActors([MESSAGE]));
    expect(s.widens).toBe(false);
    expect(s.text).toContain('task starts ["/usr/bin/task","apply"] (unchanged since version 3)');
  });

  it('against a baseline: another start command widens, even with no entry added', () => {
    const s = sum(next({ actors: [{ name: 'task', command: ['/tmp/other'] }] }), withActors([MESSAGE]));
    expect(s.widens).toBe(true);
    expect(s.baseline).toMatchObject({ added: 0, otherWidened: 1 });
    expect(widening(s)).toEqual(['task CHANGED since version 3: was ["/usr/bin/task","apply"], now starts ["/tmp/other"]']);
  });

  it('against a baseline: a removed definition is listed and does not widen', () => {
    const s = sum(policy([], { version: 4, baseVersion: 3 }), withActors([]));
    expect(s.widens).toBe(false);
    expect(s.text).toContain('task removed since version 3');
  });
});
