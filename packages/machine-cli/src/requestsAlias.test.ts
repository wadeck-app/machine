import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildRequestNotice, type StoredNotice } from '@wadeck-app/machine-core';
import { readMachine } from './identity.js';
import { recordNotice } from './noticesStore.js';
import { FileAuditLog } from './stores.js';
import { acknowledgeSignedPolicies, cli, provision } from './testing.js';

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
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-requests-alias-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  const file = join(root, 'alias.json');
  const set = await cli(a, ['admin', 'cmd-alias', 'set', 'laptop', 'say', 'echo hello', '--out', file], async () => pass, { ask: yes });
  if (set.code !== 0) {
    throw new Error(set.err);
  }
  const installed = await cli(b, ['policy', 'install', file]);
  if (installed.code !== 0) {
    throw new Error(installed.err);
  }
});
afterEach(() => {
  acknowledgeSignedPolicies(false);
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
    // The alias was removed since the refusal: the row stays (it was listable then) and says why there is no expansion, instead of nothing.
    log.write(refusal('r4', '<@gone> x'));
    const r = await cli(b, ['requests', '--json']);
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { summary: { pending: Array<{ command: string; expanded?: string; expansionNote?: string }> } };
    const byCommand = new Map(doc.summary.pending.map((g) => [g.command, g]));
    expect(byCommand.get('<@say> world')?.expanded).toBe('echo hello world');
    expect(byCommand.get('echo plain') !== undefined && 'expanded' in (byCommand.get('echo plain') as object)).toBe(false);
    expect(byCommand.has('<@nope> x')).toBe(false);
    expect(byCommand.get('<@gone> x')?.expansionNote).toBe('<@gone> is not defined in the policy in force');
    expect(byCommand.get('<@gone> x')?.expanded).toBeUndefined();
  });

  it('the text view says it for an alias the policy does not define', async () => {
    new FileAuditLog(join(b, 'audit.log')).write(refusal('r1', '<@gone> x'));
    const r = await cli(b, ['requests']);
    expect(r.out).toContain('<@gone> is not defined in the policy in force');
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

// Notices of OTHER machines (decision 83): the recipient (A, the admin) expands them AT READ TIME with the last policy it signed for the machine that reported them. Nothing is stored.
describe('machine requests: notices of other machines', () => {
  const nowSeconds = () => Math.floor(Date.now() / 1000);
  const record = (over: Partial<StoredNotice> & { command: string }): void => {
    const { type: _type, ...rest } = buildRequestNotice({ id: '3f1c2d3e-4a5b-4c6d-8e7f-000000000001', peer: PEER, peerName: 'agent-box', shell: SHELL as never, command: over.command, state: 'held', deadline: nowSeconds() + 600, now: nowSeconds() });
    recordNotice(a, { ...rest, machine: readMachine(b).uuid, machineName: 'laptop', receivedAt: nowSeconds(), ...over }, nowSeconds());
  };

  it('--json: the notice carries `expanded` from the last policy signed for its machine, the stored notice is unchanged', async () => {
    record({ command: '<@say> world' });
    const r = await cli(a, ['requests', '--json']);
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { notices: Array<{ command: string; expanded?: string }> };
    expect(doc.notices[0]).toMatchObject({ command: '<@say> world', expanded: 'echo hello world' });
    expect(readFileSync(join(a, 'notices.json'), 'utf8')).not.toContain('echo hello world');
  });

  it('an alias that policy lacks: a note naming the machine and the policy version, with the fix', async () => {
    record({ command: '<@gone> x' });
    const doc = JSON.parse((await cli(a, ['requests', '--json'])).out) as { notices: Array<{ expanded?: string; expansionNote?: string }> };
    expect(doc.notices[0]?.expanded).toBeUndefined();
    expect(doc.notices[0]?.expansionNote).toMatch(/^<@gone> is not defined in the last policy signed for laptop \(v\d+\): see machine requests laptop$/);
  });

  it('a machine this one signed no policy for: the note says there is nothing to expand with', async () => {
    record({ command: '<@say> world', machine: '99999999-9999-4999-8999-999999999999', machineName: 'ghost' });
    const doc = JSON.parse((await cli(a, ['requests', '--json'])).out) as { notices: Array<{ expansionNote?: string }> };
    expect(doc.notices[0]?.expansionNote).toBe('<@say> cannot be expanded here: no policy signed for ghost is stored on this machine: see machine requests ghost');
  });

  it('the text view shows the expansion under the table', async () => {
    record({ command: '<@say> world' });
    const r = await cli(a, ['requests']);
    expect(r.out).toContain('expands to:  echo hello world');
  });

  it('the entry of a renewal written with an alias is expanded too', async () => {
    record({ command: '<@say> world', renewal: { reason: 'expired', entry: '<@say> world', typed: false, own: false, note: 'expired at noon' } });
    const doc = JSON.parse((await cli(a, ['requests', '--json'])).out) as { notices: Array<{ renewalExpanded?: string; renewal?: Record<string, unknown> }> };
    expect(doc.notices[0]?.renewalExpanded).toBe('echo hello world');
    expect(Object.keys(doc.notices[0]?.renewal ?? {}).sort()).toEqual(['entry', 'note', 'own', 'reason', 'typed']);
  });
});
