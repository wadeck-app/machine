import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// ci/scripts/verify-package.mjs: the guard run by publish.yml on the generated package before it is uploaded (and so published).
const script = resolve(import.meta.dirname, '..', '..', 'ci', 'scripts', 'verify-package.mjs');
let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'machine-verifypkg-'));
});
afterEach(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

function pkg(version: string, extra: Record<string, Buffer | string> = {}): string {
  const dir = join(work, 'machine-cli-dist');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@wadeck-app/machine-cli', version }));
  writeFileSync(join(dir, 'machine.cjs'), '#!/usr/bin/env node\nconsole.log(1);\n');
  for (const [name, content] of Object.entries(extra)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}
const run = (dir: string, version: string) => spawnSync(process.execPath, [script, '--dir', dir, '--version', version], { encoding: 'utf8' });

describe('verify-package.mjs', () => {
  it('passes a package with the expected version and no native file', () => {
    const r = run(pkg('2026.12.5-280-abcdef12'), '2026.12.5-280-abcdef12');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('refuses the 0.0.0 development version, naming the fix', () => {
    const r = run(pkg('0.0.0'), '0.0.0');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/0\.0\.0/);
    expect(r.stderr).toMatch(/--version/);
  });

  it('refuses a package.json version that is not the expected one', () => {
    const r = run(pkg('2026.12.5-280-abcdef12'), '2026.12.5-281-abcdef12');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/expected 2026\.12\.5-281-abcdef12/);
  });

  it.each([
    ['a Windows executable by magic bytes', 'bin/tool.dat', Buffer.from('MZ\x90\x00rest')],
    ['an ELF binary by magic bytes', 'bin/tool', Buffer.from('\x7fELFrest', 'binary')],
    ['a Mach-O binary by magic bytes', 'bin/tool2', Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1, 2])],
    ['a native name even with text content', 'bin/machine.exe', 'echo'],
    ['a native addon', 'build/x.node', 'echo'],
  ])('refuses %s', (_what, name, content) => {
    const r = run(pkg('2026.12.5-280-abcdef12', { [name]: content }), '2026.12.5-280-abcdef12');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(name);
  });

  it('fails loudly when the folder does not exist', () => {
    const r = run(join(work, 'missing'), '2026.12.5-280-abcdef12');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/missing/);
  });
});
