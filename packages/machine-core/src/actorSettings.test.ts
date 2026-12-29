import { describe, expect, it } from 'vitest';
import { DEFAULT_ACTOR_SETTINGS, parseActorSettings } from './actorSettings.js';

describe('actor settings', () => {
  it('uses the defaults without a file, then the file, then the entry of the actor', () => {
    expect(parseActorSettings(undefined)('task')).toEqual(DEFAULT_ACTOR_SETTINGS);
    const of = parseActorSettings({ deadlineMs: 1000, actors: { task: { maxAttempts: 5 } } });
    expect(of('task')).toEqual({ ...DEFAULT_ACTOR_SETTINGS, deadlineMs: 1000, maxAttempts: 5 });
    expect(of('other')).toEqual({ ...DEFAULT_ACTOR_SETTINGS, deadlineMs: 1000 });
  });

  it('refuses a damaged file, naming the field', () => {
    expect(() => parseActorSettings([])).toThrow(/must be a JSON object/);
    expect(() => parseActorSettings({ deadline: 1 })).toThrow(/unknown field "deadline"/);
    expect(() => parseActorSettings({ maxAttempts: 0 })).toThrow(/"maxAttempts" must be a whole number/);
    expect(() => parseActorSettings({ actors: { task: { keepAliveMs: '1' } } })).toThrow(/"actors.task.keepAliveMs"/);
  });
});
