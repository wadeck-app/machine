import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GROUP_NAMES, TOP_LEVEL_COMMANDS } from './cliHelp.js';
import { HELP_TOPICS } from './cliHelpTopics.js';
import { cliRaw } from './testing.js';

// B7: `machine --help` is one line per command (about 100 lines); the long text of every command is under `machine help <topic>`.
// Pure: help needs no configuration directory, no daemon, no relay, no terminal.

const here = dirname(fileURLToPath(import.meta.url));
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-helptopics-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function help(...args: string[]): Promise<string> {
  const r = await cliRaw(join(root, 'never-created'), args);
  expect(r.code, r.err).toBe(0);
  expect(r.err).toBe('');
  return r.out;
}

describe('machine --help: one line per command', () => {
  it('is at most 120 lines, each at most 120 characters wide', async () => {
    const lines = (await help('--help')).split('\n');
    expect(lines.length).toBeLessThanOrEqual(121);
    const wide = lines.filter((l) => l.length > 120);
    expect(wide, wide.join('\n')).toEqual([]);
  });

  it('names every top-level command and every group, and where the long text is', async () => {
    const out = await help('--help');
    for (const c of TOP_LEVEL_COMMANDS) expect(out, c).toMatch(new RegExp(`^  ${c}\\b`, 'm'));
    for (const g of GROUP_NAMES) expect(out, g).toMatch(new RegExp(`^  ${g}\\b`, 'm'));
    expect(out).toContain('machine help <command>');
    expect(out).toContain('machine help start | options | exit-codes');
  });

  it('`machine help` and `machine --help` are the same text', async () => {
    expect(await help('help')).toBe(await help('--help'));
  });
});

describe('machine help <topic>: nothing was deleted, the long text moved', () => {
  it.each(TOP_LEVEL_COMMANDS)('%s: `machine help %s` and `machine %s --help` print its long text', async (command) => {
    const text = await help('help', command);
    expect(text.length, command).toBeGreaterThan(30);
    expect(text).toBe(HELP_TOPICS[command] ?? '<no topic>');
    expect(await help(command, '--help')).toBe(text);
  });

  it.each(GROUP_NAMES)('%s: the earlier long text of the group is `machine help %s-reference`', async (group) => {
    const text = await help('help', `${group}-reference`);
    expect(text.length, group).toBeGreaterThan(30);
    // The group help (`machine help <group>`) is unchanged and points to nothing removed.
    expect(await help('help', group)).toMatch(new RegExp(`^machine ${group} - `));
  });

  it('start, options and exit-codes hold the texts of the head and the tail of the old help', async () => {
    expect(await help('help', 'start')).toContain('Getting started (one command per machine');
    expect(await help('help', 'start')).toContain('Three kinds of code, never mixed');
    expect(await help('help', 'options')).toContain('--prompt-timeout <s>');
    expect(await help('help', 'exit-codes')).toContain('Stable codes: ok, refused:not-allowed');
  });

  it('a topic with a second word is an unknown help topic, with the way out', async () => {
    const r = await cliRaw(join(root, 'never-created'), ['help', 'run', 'extra']);
    expect(r.code).toBe(2);
    expect(r.err.split('\n').slice(0, 2)).toEqual(['[fail] unknown help topic "run extra".', 'Fix: machine --help']);
  });

  it('every flag the command line parses is documented in a help text', async () => {
    const source = readFileSync(join(here, 'cli.ts'), 'utf8').replace(/\r\n/g, '\n');
    const flags = [...new Set([...source.matchAll(/a === '(--[a-z][a-z-]*)'/g)].map((m) => m[1] as string))].filter((f) => f !== '--passphrase');
    expect(flags.length, 'the flags of parse() were not found: update this test').toBeGreaterThan(80);
    const texts = [await help('--help'), ...(await Promise.all(Object.keys(HELP_TOPICS).map((t) => help('help', t)))), ...(await Promise.all(GROUP_NAMES.map((g) => help('help', g))))].join('\n');
    const undocumented = flags.filter((f) => !texts.includes(f));
    expect(undocumented, `flags parsed by cli.ts and named in no help text: ${undocumented.join(', ')}`).toEqual([]);
  });
});

// MACH-244: --wait is the wait for the OWNER'S APPROVAL, never for the command; the peer stops a command after 60 s.
describe('machine run --help: what --wait waits for and the 60 s limit', () => {
  it.each([
    ['--wait waits for the owner approval', /--wait[^\n]*\n?[^\n]*waits? for the OWNER'S APPROVAL, not for the command to finish/],
    ['a command is stopped after 60 s on the peer', /stopped after 60 s on the peer/],
    ['the way out', /triggers an event, a task or a flow/],
  ])('%s', (_n, re) => {
    expect(HELP_TOPICS['run']).toMatch(re);
  });
});
