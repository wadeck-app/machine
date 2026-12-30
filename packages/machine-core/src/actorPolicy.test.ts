import { describe, expect, it } from 'vitest';
import { actorEntryText, parseActors, withActor } from './actorDefinition.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { assertPolicyBody, authorize, type PolicyBody, type PolicyEntry } from './policy.js';
import { nextPolicyBody } from './policyEdit.js';

// Actors (MACH-331): the `actor` of an allow entry is part of the signed policy body; the definition (name, start command) is a local setting of the machine (actors.json).

const NOW = 1_800_000_000;
const TARGET = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const PEER = '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY, now: NOW };
const TASK = { name: 'task', command: ['node', 'actor.js'] };

const body = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: TARGET, version: 1, baseVersion: 0, adminKeyId: KEY, issuedAt: NOW, notBefore: NOW - 60, notAfter: NOW + 3600, defaults, peers: {}, ...over });
const forTask: PolicyEntry = { shell: 'sh', command: 'task create', actor: 'task' };
const judge = (b: PolicyBody, actor?: string) => authorize(b, PEER, { shell: 'sh', command: 'task create', ...(actor === undefined ? {} : { actor }) }, NOW, () => 0);

describe('the policy body and actors', () => {
  it('reads an entry that names an actor, and refuses a malformed actor name', () => {
    expect(() => assertPolicyBody(body([forTask]))).not.toThrow();
    expect(() => assertPolicyBody(body([{ ...forTask, actor: 'No Good' }]))).toThrow(/actor name/);
  });
  it('holds no definition: an `actors` field is refused', () => {
    expect(() => assertPolicyBody(body([], { actors: [TASK] } as never))).toThrow(/unknown field "actors"/);
  });
});

describe('the definitions of actors.json', () => {
  it('reads a list, in any order', () => {
    const flow = { name: 'flow', command: ['flow'] };
    expect(parseActors({ v: 1, actors: [TASK, flow] })).toEqual([TASK, flow]);
    expect(parseActors({ v: 1, actors: [] })).toEqual([]);
  });
  it('refuses anything else, naming what is wrong', () => {
    expect(() => parseActors([])).toThrow(/"v" must be 1/);
    expect(() => parseActors({ v: 1, actors: [], x: 1 })).toThrow(/unknown field "x"/);
    expect(() => parseActors({ v: 1, actors: {} })).toThrow(/must be a list/);
    expect(() => parseActors({ v: 1, actors: [{ name: 'Task', command: ['x'] }] })).toThrow(/actor name/);
    expect(() => parseActors({ v: 1, actors: [{ name: 'task', command: [] }] })).toThrow(/start command/);
    expect(() => parseActors({ v: 1, actors: [TASK, TASK] })).toThrow(/defined twice/);
    expect(() => parseActors({ v: 1, actors: [{ ...TASK, env: 'x' }] })).toThrow(/unknown field "env"/);
    expect(() => parseActors({ v: 1, actors: [{ name: 'machine-test', command: ['x'] }] })).toThrow(/built into machine/);
  });
  it('defines, changes (sorted) and removes one', () => {
    const flow = { name: 'flow', command: ['flow'] };
    expect(withActor([TASK], 'flow', ['flow'])).toEqual([flow, TASK]);
    expect(withActor([flow, TASK], 'task', ['other'])).toEqual([flow, { name: 'task', command: ['other'] }]);
    expect(withActor([flow, TASK], 'flow', undefined)).toEqual([TASK]);
    expect(() => withActor([], 'Bad', ['x'])).toThrow(/actor name/);
    expect(() => withActor([], 'task', [])).toThrow(/start command/);
    expect(() => withActor([], 'machine-test', ['x'])).toThrow(/built into machine/);
  });
});

describe('the text of an actor entry on an approval screen', () => {
  it('says the program is set on the target, or that the test actor is built in', () => {
    expect(actorEntryText('task')).toBe('message to actor "task" (not run in a shell), its program is set locally on the target machine (machine actor set)');
    expect(actorEntryText('machine-test')).toBe('message to actor "machine-test" (not run in a shell), the test actor built into machine');
  });
});

describe('authorize with an actor', () => {
  it('an actor entry allows the message of its actor, never a plain command nor another actor', () => {
    const b = body([forTask]);
    expect(judge(b, 'task').allowed).toBe(true);
    expect(judge(b)).toMatchObject({ allowed: false, reason: 'not-listed', message: expect.stringContaining('actor "task"') });
    expect(judge(b, 'other').allowed).toBe(false);
  });
  it('a plain entry does not allow a message to an actor', () => {
    expect(judge(body([{ shell: 'sh', command: 'task create' }]), 'task').allowed).toBe(false);
  });
});

describe('edits', () => {
  it('refuses to change the actor of an entry by allowing it again', () => {
    const current = body([forTask]);
    expect(() => nextPolicyBody(current, ctx, { kind: 'allow', entry: { shell: 'sh', command: 'task create' } })).toThrow(/actor "task".*remove it first/);
    expect(() => nextPolicyBody(current, ctx, { kind: 'allow', entry: { ...forTask, actor: 'other' } })).toThrow(/remove it first/);
    expect(nextPolicyBody(current, ctx, { kind: 'allow', entry: forTask }).changed).toBe(false);
  });
});
