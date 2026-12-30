import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listApprovalCodes, recordApprovalCode } from './approvalCodes.js';
import { readNetworks, switchNetwork } from './networks.js';
import { makeTempDir, removeTempDir } from './tempDir.testUtil.js';

// Windows refuses a rename while another process holds the file: the state writes of the page wait it out.

// Each entry makes one rename fail with that code.
const renameFailures = vi.hoisted(() => [] as string[]);

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      const code = renameFailures.shift();
      if (code !== undefined) throw Object.assign(new Error(`${code}: rename`), { code });
      actual.renameSync(from, to);
    },
  };
});

const NOW = 1_800_000_000;
let dir: string;
beforeEach(() => {
  dir = makeTempDir('app-module-machine-rename-');
  renameFailures.length = 0;
});
afterEach(() => removeTempDir(dir));

describe.each(['EPERM', 'EACCES', 'EBUSY'])('a rename refused with %s', (code) => {
  it('is retried when an approval code is recorded', () => {
    renameFailures.push(code, code);
    recordApprovalCode(dir, { uuid: '11111111-1111-4111-8111-111111111111', name: 'laptop', code: '12345 67890 12345 67890 12345' }, NOW);
    expect(listApprovalCodes(dir, NOW).map((e) => e.name)).toEqual(['laptop']);
  });

  it('is retried when the active network is switched', () => {
    writeFileSync(join(dir, 'connections-home.json'), JSON.stringify({ v: 1, peers: {} }));
    renameFailures.push(code, code);
    expect(switchNetwork(dir, 'home', 'default').changed).toBe(true);
    expect(readNetworks(dir).active).toBe('home');
  });
});
