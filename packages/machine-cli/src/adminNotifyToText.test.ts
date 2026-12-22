import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runNotifyTo } from './adminNotifyTo.js';
import type { DistributionReport } from './distribute.js';
import { provision } from './testing.js';

// The words of `machine admin notify-to`: who receives the notices, and whether every machine has the list. Fakes only: no relay, no daemon, no terminal.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '');

let root: string;
let a: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-notifytext-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(extra: Partial<Parameters<typeof runNotifyTo>[1]> = {}) {
  const said: string[] = [];
  const details: string[] = [];
  const done = runNotifyTo(a, {
    references: ['laptop'],
    prompt: async () => passphrase,
    say: (t) => void said.push(t),
    detail: (t) => void details.push(t),
    now: () => Math.floor(Date.now() / 1000),
    put: async (_sender, report: DistributionReport) => void (report.noticeDirectNames = ['laptop']),
    ...extra,
  });
  return { done, said, details };
}

describe('machine admin notify-to: the result', () => {
  it('one machine: Signing... before the wait, then the delivery and who receives the notices (the text of the result)', async () => {
    const r = run();
    const result = await r.done;
    expect(r.said.join('')).toBe('Signing...\n');
    expect(lines(result.out)).toEqual(['  laptop   delivered', '[ok] request notices go to "laptop"']);
  });

  it('the list serial and the inbox sentence are facts for the log', async () => {
    const r = run();
    const result = await r.done;
    expect(result.out).not.toMatch(/serial|inbox|relay/i);
    expect(r.details.join('\n')).toMatch(/list serial \d+/);
  });

  it('a wrong passphrase is asked again, then the list is signed', async () => {
    const typed = ['nope', passphrase];
    const r = run({ prompt: async () => typed.shift() as string });
    await r.done;
    expect(r.said.join('')).toBe('Wrong passphrase, try again (2 left)\nSigning...\n');
  });
});
