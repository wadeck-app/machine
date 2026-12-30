import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { actorsFile, readActors } from './log/actorStore.js';
import { cli } from './testing.js';

// `machine actor set|remove|list` (decision 207): the local, unsigned definitions of this machine. No passphrase, no question, no daemon.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-actor-cmd-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (...args: string[]) =>
  cli(dir, ['actor', ...args], async () => {
    throw new Error('no passphrase may be asked');
  });

describe('machine actor', () => {
  it('defines, changes, lists and removes an actor', async () => {
    const set = await run('set', 'task', '--', 'node', 'actor.js', '--flag');
    expect(set.code, set.err).toBe(0);
    expect(set.out).toContain('task  starts ["node","actor.js","--flag"]');
    expect(JSON.parse(readFileSync(actorsFile(dir), 'utf8'))).toEqual({ v: 1, actors: [{ name: 'task', command: ['node', 'actor.js', '--flag'] }] });
    expect((await run('set', 'task', '--', 'other')).code).toBe(0);
    expect((await run('list')).out).toContain('task  starts ["other"]');
    const removed = await run('remove', 'task');
    expect(removed.code, removed.err).toBe(0);
    expect(readActors(dir)).toEqual([]);
    expect((await run()).out).toContain('(no actor)');
  });

  it('removing an unknown actor fails with the list command', async () => {
    const r = await run('remove', 'nobody');
    expect(r.code).toBe(1);
    expect(r.err).toContain('machine actor list');
  });

  it('refuses the built-in test actor and a bad name, naming the cause', async () => {
    expect((await run('set', 'machine-test', '--', 'x')).err).toContain('built into machine');
    expect((await run('set', 'Bad', '--', 'x')).err).toContain('invalid actor name');
  });

  it('a damaged file is an error that names the file and the fix, and is not overwritten', async () => {
    writeFileSync(actorsFile(dir), '{"v":1,');
    for (const args of [['list'], ['set', 'task', '--', 'x'], ['remove', 'task']]) {
      const r = await run(...args);
      expect(r.code, args[0]).toBe(1);
      expect(r.err).toContain('actors.json cannot be used');
      expect(r.err).toContain('machine actor set');
    }
    expect(readFileSync(actorsFile(dir), 'utf8')).toBe('{"v":1,');
  });

  it('a usage error gives the command to type', async () => {
    for (const [args, expected] of [
      [['set', 'task'], 'machine actor set task -- <program> [args]'],
      [['set'], 'machine actor set <name> -- <program> [args]'],
      [['remove'], 'machine actor remove <name>'],
      [['list', 'extra'], 'machine actor list'],
      [['add', 'task'], 'machine actor list'],
    ] as const) {
      const r = await run(...args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err).toContain(expected);
    }
  });

  it('has a help text per operation', async () => {
    const help = await cli(dir, ['actor', 'set', '--help']);
    expect(help.code).toBe(0);
    expect(help.out).toContain('machine actor set <name> -- <program> [args]');
  });

  it('the removed admin and policy forms are unknown subcommands', async () => {
    expect((await cli(dir, ['init', '--name', 'box'])).code).toBe(0);
    for (const args of [['admin', 'actor', 'list', 'x'], ['policy', 'actor', 'list']]) {
      const r = await cli(dir, args);
      expect(r.err, args.join(' ')).toMatch(/unknown (admin|policy) subcommand "actor"/);
    }
  });
});
