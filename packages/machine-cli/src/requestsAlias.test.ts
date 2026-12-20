import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readMachine } from './identity.js';
import { FileAuditLog } from './stores.js';
import { cli, provision } from './testing.js';

// Command aliases in the Requests view (command-aliases.md section 5): the row shows the command AS SENT and its expansion, computed on the target from its signed table.
// B ("laptop") receives requests; A ("desktop") is the admin.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const yes = async () => 'y';
const PEER = '11111111-1111-4111-8111-111111111111';

let root: string;
let a: string;
let b: string;
let pass: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-requests-alias-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  const file = join(root, 'alias.json');
  const set = await cli(a, ['admin', 'cmd-alias', 'set', 'laptop', 'say', 'echo hello', '--out', file], async () => pass, { ask: yes });
  if (set.code !== 0) throw new Error(set.err);
  const installed = await cli(b, ['policy', 'install', file]);
  if (installed.code !== 0) throw new Error(installed.err);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  void readMachine;
});

const refusal = (id: string, command: string, reason = 'not-listed') => ({ ts: new Date().toISOString(), event: 'refused', source: PEER, reason, id, shell: SHELL, command });

describe('machine requests with command aliases', () => {
  it('a pending group in alias form carries `expanded`; a group without alias carries nothing; an unknown alias is history only, never a row to allow', async () => {
    const log = new FileAuditLog(join(b, 'audit.log'));
    log.write(refusal('r1', '<@say> world'));
    log.write(refusal('r2', 'echo plain'));
    log.write(refusal('r3', '<@nope> x', 'unknown-alias'));
    const r = await cli(b, ['requests', '--json']);
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { summary: { pending: Array<{ command: string; expanded?: string }> } };
    const byCommand = new Map(doc.summary.pending.map((g) => [g.command, g]));
    expect(byCommand.get('<@say> world')?.expanded).toBe('echo hello world');
    expect(byCommand.get('echo plain') !== undefined && 'expanded' in (byCommand.get('echo plain') as object)).toBe(false);
    expect(byCommand.has('<@nope> x')).toBe(false);
  });

  it('the text view shows both forms', async () => {
    const log = new FileAuditLog(join(b, 'audit.log'));
    log.write(refusal('r1', '<@say> world'));
    const r = await cli(b, ['requests']);
    expect(r.out).toContain('<@say> world');
    expect(r.out).toContain('echo hello world');
  });

  it('the exact allow command keeps the alias form, quoted for a shell', async () => {
    const log = new FileAuditLog(join(b, 'audit.log'));
    log.write(refusal('r1', '<@say> world'));
    const r = await cli(b, ['requests', '--full']);
    expect(r.out).toContain(`-- "<@say> world"`);
  });
});
