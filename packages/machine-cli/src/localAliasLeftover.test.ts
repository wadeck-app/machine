import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localAliasLeftoverWarning, readLocalAliasLeftover, warnLocalAliasLeftover } from './localAliasLeftover.js';

// Local aliases were removed (2026-11-29, user: "local aliases came out of your head, not my request"). A state.json written by an older build is never
// deleted and never used: it is named, once per command run, with the way to make each alias a network alias.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-leftover-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const writeState = (content: string): string => {
  const file = join(dir, 'state.json');
  writeFileSync(file, content);
  return file;
};

describe('readLocalAliasLeftover', () => {
  it('is undefined without a state.json, and for a state.json with no alias', () => {
    expect(readLocalAliasLeftover(dir)).toBeUndefined();
    writeState('{"v":1,"aliases":{}}');
    expect(readLocalAliasLeftover(dir)).toBeUndefined();
  });

  it('lists the aliases of an old state.json, sorted, with the file', () => {
    const file = writeState(JSON.stringify({ v: 1, aliases: { work: B, home: A } }));
    expect(readLocalAliasLeftover(dir)).toEqual({
      file,
      aliases: [
        { alias: 'home', uuid: A },
        { alias: 'work', uuid: B },
      ],
    });
  });

  it('never deletes or rewrites the file', () => {
    const content = JSON.stringify({ v: 1, aliases: { home: A } }, null, 2);
    const file = writeState(content);
    readLocalAliasLeftover(dir);
    warnLocalAliasLeftover(dir, () => undefined);
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it.each(['{not json', 'null', '5', '"x"', '[]', '{"v":2,"aliases":{"a":"b"}}', '{"v":1,"aliases":[]}'])('names a state.json it cannot read instead of ignoring it silently: %s', (content) => {
    const file = writeState(content);
    const found = readLocalAliasLeftover(dir);
    expect(found).toMatchObject({ file, aliases: [] });
    expect(found?.unreadable).toEqual(expect.any(String));
  });

  it('keeps an invalid entry out of the list and names it', () => {
    const file = writeState(JSON.stringify({ v: 1, aliases: { home: A, 'Bad Alias': B, nas: 'nope' } }));
    const found = readLocalAliasLeftover(dir);
    expect(found?.file).toBe(file);
    expect(found?.aliases).toEqual([{ alias: 'home', uuid: A }]);
    expect(found?.unreadable).toMatch(/Bad Alias/);
    expect(found?.unreadable).toMatch(/nas/);
  });

  it('a directory named state.json is reported, not thrown', () => {
    mkdirSync(join(dir, 'state.json'));
    expect(readLocalAliasLeftover(dir)?.unreadable).toEqual(expect.any(String));
  });
});

describe('localAliasLeftoverWarning', () => {
  it('names the file, each alias with the exact command that makes it a network alias, and how to remove the leftover', () => {
    const file = writeState(JSON.stringify({ v: 1, aliases: { home: A, work: B } }));
    const text = localAliasLeftoverWarning(readLocalAliasLeftover(dir)!);
    expect(text.startsWith('[warn] ')).toBe(true);
    expect(text).toContain(file);
    expect(text).toContain('local aliases were removed');
    expect(text).toContain('ignored');
    expect(text).toContain(`machine admin alias set home ${A}`);
    expect(text).toContain(`machine admin alias set work ${B}`);
    expect(text).toMatch(/delete (the file|it)/);
    expect(text).not.toContain('machine alias set');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('for an unreadable file says why and that nothing else is stored there', () => {
    writeState('{not json');
    const text = localAliasLeftoverWarning(readLocalAliasLeftover(dir)!);
    expect(text).toContain('not valid JSON');
    expect(text).toMatch(/only ever held local aliases/);
  });

  it('is bounded: a long list is cut, saying how many are left', () => {
    const aliases = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`a${String(i).padStart(2, '0')}x`, A]));
    writeState(JSON.stringify({ v: 1, aliases }));
    const text = localAliasLeftoverWarning(readLocalAliasLeftover(dir)!);
    expect(text).toContain('and 20 more');
    expect(text.split('\n').length).toBeLessThan(25);
  });
});

describe('warnLocalAliasLeftover', () => {
  it('writes ONE warning, and nothing when there is no leftover', () => {
    const out: string[] = [];
    warnLocalAliasLeftover(dir, (t) => out.push(t));
    expect(out).toEqual([]);
    writeState(JSON.stringify({ v: 1, aliases: { home: A } }));
    warnLocalAliasLeftover(dir, (t) => out.push(t));
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('home');
  });
});
