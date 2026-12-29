import { describe, expect, it } from 'vitest';
import { actorEntryText } from './actorDefinition.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { assertPolicyBody, authorize, type PolicyBody, type PolicyEntry } from './policy.js';
import { nextActorBody, nextPolicyBody, nextPolicyBodyRemoveMany } from './policyEdit.js';

// Actors (MACH-331): the definition (name, start command) and the `actor` of an allow entry are part of the signed policy body.

const NOW = 1_800_000_000;
const TARGET = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const PEER = '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY, now: NOW };
const TASK = { name: 'task', command: ['node', 'actor.js'] };

const body = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: TARGET, version: 1, baseVersion: 0, adminKeyId: KEY, issuedAt: NOW, notBefore: NOW - 60, notAfter: NOW + 3600, defaults, peers: {}, ...over });
const forTask: PolicyEntry = { shell: 'sh', command: 'task create', actor: 'task' };
const judge = (b: PolicyBody, actor?: string) => authorize(b, PEER, { shell: 'sh', command: 'task create', ...(actor === undefined ? {} : { actor }) }, NOW, () => 0);

describe('the policy body with actors', () => {
  it('reads definitions and an entry that names an actor', () => {
    expect(() => assertPolicyBody(body([forTask], { actors: [TASK] }))).not.toThrow();
  });
  it('an entry may name an actor that is not defined yet (the queue blocks until the definition is signed)', () => {
    expect(() => assertPolicyBody(body([forTask]))).not.toThrow();
  });
  it('refuses a malformed definition table and a malformed actor name', () => {
    expect(() => assertPolicyBody(body([], { actors: [] }))).toThrow(/actors is empty/);
    expect(() => assertPolicyBody(body([], { actors: [{ name: 'Task', command: ['x'] }] }))).toThrow(/actor name/);
    expect(() => assertPolicyBody(body([], { actors: [{ name: 'task', command: [] }] }))).toThrow(/start command/);
    expect(() => assertPolicyBody(body([], { actors: [TASK, TASK] }))).toThrow(/sorted by name/);
    expect(() => assertPolicyBody(body([], { actors: [{ ...TASK, shell: 'sh' } as never] }))).toThrow(/unknown field "shell"/);
    expect(() => assertPolicyBody(body([{ ...forTask, actor: 'No Good' }]))).toThrow(/actor name/);
  });
});

describe('the text of an actor entry on an approval screen', () => {
  it('names the start command, says when it is not defined, and never says "not defined" for an unknown policy', () => {
    expect(actorEntryText('task', { actors: [TASK] })).toBe('message to actor "task" (not run in a shell), starts ["node","actor.js"]');
    expect(actorEntryText('task', {})).toBe('message to actor "task" (not run in a shell), NOT defined on this machine: its messages wait until it is');
    expect(actorEntryText('task', undefined)).toBe('message to actor "task" (not run in a shell), start command not known here: the current policy could not be read');
  });
});

describe('authorize with an actor', () => {
  it('an actor entry allows the message of its actor, never a plain command nor another actor', () => {
    const b = body([forTask], { actors: [TASK] });
    expect(judge(b, 'task').allowed).toBe(true);
    expect(judge(b)).toMatchObject({ allowed: false, reason: 'not-listed', message: expect.stringContaining('actor "task"') });
    expect(judge(b, 'other').allowed).toBe(false);
  });
  it('a plain entry does not allow a message to an actor', () => {
    expect(judge(body([{ shell: 'sh', command: 'task create' }]), 'task').allowed).toBe(false);
  });
});

describe('edits', () => {
  it('defines, changes and removes an actor; other edits keep the definitions', () => {
    const defined = nextActorBody(undefined, ctx, { kind: 'set', name: 'task', command: TASK.command });
    expect(defined).toMatchObject({ changed: true, body: { actors: [TASK], version: 1 } });
    if (!defined.changed) {
      return;
    }
    expect(nextActorBody(defined.body, ctx, { kind: 'set', name: 'task', command: TASK.command }).changed).toBe(false);
    const allowed = nextPolicyBody(defined.body, ctx, { kind: 'allow', entry: forTask });
    if (!allowed.changed) {
      throw new Error('not changed');
    }
    expect(allowed.body.actors).toEqual([TASK]);
    const emptied = nextPolicyBodyRemoveMany(allowed.body, ctx, [{ index: 1, shell: 'sh', text: 'task create' }]);
    expect(emptied.body.actors).toEqual([TASK]);
    const removed = nextActorBody(emptied.body, ctx, { kind: 'remove', name: 'task' });
    expect(removed.changed && removed.body.actors).toBeUndefined();
    expect(nextActorBody(undefined, ctx, { kind: 'remove', name: 'task' }).changed).toBe(false);
  });
  it('refuses to change the actor of an entry by allowing it again', () => {
    const current = body([forTask]);
    expect(() => nextPolicyBody(current, ctx, { kind: 'allow', entry: { shell: 'sh', command: 'task create' } })).toThrow(/actor "task".*remove it first/);
    expect(() => nextPolicyBody(current, ctx, { kind: 'allow', entry: { ...forTask, actor: 'other' } })).toThrow(/remove it first/);
    expect(nextPolicyBody(current, ctx, { kind: 'allow', entry: forTask }).changed).toBe(false);
  });
});
