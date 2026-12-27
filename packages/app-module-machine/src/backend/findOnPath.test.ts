import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findOnPath, pathOf } from './findOnPath.js';

// Where a CLI sits on the PATH of this process (the module starts `machine` and `orch` by name).

function folder(files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'findOnPath-'));
  for (const f of files) writeFileSync(join(dir, f), '');
  return dir;
}

describe('findOnPath', () => {
  it('Windows: finds the .cmd shim through PATHEXT, in the first folder that has one', () => {
    const a = folder(['other.cmd']);
    const b = folder(['machine.cmd']);
    const c = folder(['machine.cmd']);
    expect(findOnPath('machine', { PATH: [a, b, c].join(delimiter), PATHEXT: '.COM;.EXE;.CMD' }, 'win32')).toBe(join(b, 'machine.cmd'));
  });

  it('Windows: the variable may be spelled Path, and an empty PATHEXT falls back to the usual extensions', () => {
    const a = folder(['orch.exe']);
    expect(findOnPath('orch', { Path: a }, 'win32')).toBe(join(a, 'orch.exe'));
  });

  it('not found: undefined (the caller says which PATH it looked in)', () => {
    expect(findOnPath('machine', { PATH: folder(['x.cmd']) }, 'win32')).toBeUndefined();
    expect(findOnPath('machine', {}, 'win32')).toBeUndefined();
  });

  it('POSIX: the bare name, and only when the file is executable', () => {
    if (process.platform === 'win32') {
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), 'findOnPath-'));
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'machine'), '', { mode: 0o644 });
    expect(findOnPath('machine', { PATH: dir }, 'linux')).toBeUndefined();
    // The mode of writeFileSync applies only when the file is created: change it explicitly.
    chmodSync(join(dir, 'machine'), 0o755);
    expect(findOnPath('machine', { PATH: `${dir}${delimiter}/nowhere` }, 'linux')).toBe(join(dir, 'machine'));
  });

  it('pathOf gives the text that was searched (PATH or Path), empty when there is none', () => {
    expect(pathOf({ PATH: 'a-b' })).toBe('a-b');
    expect(pathOf({ Path: 'c' })).toBe('c');
    expect(pathOf({})).toBe('');
  });
});
