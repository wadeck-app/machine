import { describe, expect, it } from 'vitest';
import { actorWords } from './adminActor.js';

describe('actorWords (MACH-331)', () => {
  it('reads set with the start command after --', () => {
    expect(actorWords(['set', 'thinkcentre', 'task'], ['node', '/opt/task.js', '--serve'], 'machine admin')).toEqual({ ok: true, mode: 'set', reference: 'thinkcentre', name: 'task', command: ['node', '/opt/task.js', '--serve'] });
    expect(actorWords(['set', 'task'], ['task-actor'], 'machine policy')).toEqual({ ok: true, mode: 'set', name: 'task', command: ['task-actor'] });
  });

  it('reads rm and list', () => {
    expect(actorWords(['rm', 'thinkcentre', 'task'], [], 'machine admin')).toEqual({ ok: true, mode: 'remove', reference: 'thinkcentre', name: 'task' });
    expect(actorWords(['list'], [], 'machine policy')).toEqual({ ok: true, mode: 'list' });
  });

  it('refuses a set without a start command, with the exact command to type', () => {
    const r = actorWords(['set', 'thinkcentre', 'task'], [], 'machine admin');
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain('machine admin actor set thinkcentre task -- <program> [args]');
  });
});
