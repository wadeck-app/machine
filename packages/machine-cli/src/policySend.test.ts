import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminRelayAccess, DistributionReport } from './distribute.js';
import { noRelayClient } from './noRelayClient.js';
import { sendSignedPolicy } from './policySend.js';

// What follows the signature of a policy (allow, block, cmd-alias): the delivery lines of formatDistribution, then at most one more line. Fakes only: no relay, no daemon.

const TARGET = { uuid: 'uuid-laptop', name: 'laptop' };
const signed = { body: { version: 4, target: TARGET.uuid, deny: [] }, signature: 'sig' } as unknown as SignedPolicy;
const access: AdminRelayAccess = { client: noRelayClient(), relayUrl: undefined, relayFree: true };
const empty = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1 });
const direct = (): DistributionReport => ({ ...empty(), direct: [{ toUuid: TARGET.uuid, toName: 'laptop', kind: 'policy', outcome: 'installed', ms: 12 }] });
const offline = (): DistributionReport => ({ ...empty(), offline: [{ toUuid: TARGET.uuid, toName: 'laptop', kind: 'policy', cause: 'connection refused' }] });
const failed = (): DistributionReport => ({ ...empty(), failures: [{ toUuid: TARGET.uuid, toName: 'laptop', kind: 'policy', id: undefined, message: 'the policy is too large' }] });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-policysend-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const send = (report: DistributionReport, extra: Partial<Parameters<typeof sendSignedPolicy>[0]> = {}) =>
  sendSignedPolicy({ configDir: dir, signed, target: TARGET, toSelf: false, access, recordFile: join(dir, 'policies', 'uuid-laptop.json'), adminPrivateKeyPkcs8: new Uint8Array(1), now: () => 1000, distribute: async () => report, install: () => undefined, ...extra });

describe('sendSignedPolicy', () => {
  it('delivered directly: one line per machine, then what to do next', async () => {
    const r = await send(direct(), { then: 'Then: machine run laptop -- ls' });
    expect(r).toEqual({ delivery: 'direct', failed: false, out: '  laptop   delivered\nThen: machine run laptop -- ls\n', err: '' });
  });

  it('delivered directly, nothing to suggest: the delivery line alone', async () => {
    expect((await send(direct())).out).toBe('  laptop   delivered\n');
  });

  it('the machine is offline: the row, ONE warning and ONE Fix, no run suggestion', async () => {
    const r = await send(offline(), { then: 'Then: machine run laptop -- ls' });
    expect(r.delivery).toBe('offline');
    expect(r.failed).toBe(false);
    expect(r.out).toBe(
      '  laptop   waiting: offline, not told yet\n' +
        '[warn] the signed policy stands; not told yet: laptop\n' +
        `Fix: when it is back online, run \`machine admin distribute --policy ${join(dir, 'policies', 'uuid-laptop.json')}\` (safe to run again)\n`,
    );
  });

  it('a failed delivery: the cause and the Fix go to err, the policy stands', async () => {
    const r = await send(failed());
    expect(r.failed).toBe(true);
    expect(r.out).toBe('');
    expect(r.err).toBe(
      '  laptop   failed: the policy is too large\n' +
        '[error] the signed policy stands (nothing was undone); not told: laptop\n' +
        `Fix: fix the cause above, then run \`machine admin distribute --policy ${join(dir, 'policies', 'uuid-laptop.json')}\` (safe to run again)\n`,
    );
  });

  it('the target is this machine: installed here, one line', async () => {
    let installed = 0;
    const r = await send(empty(), { toSelf: true, access: undefined, install: () => void installed++, then: 'Then: machine run desktop -- ls' });
    expect(installed).toBe(1);
    expect(r).toEqual({ delivery: 'installed', failed: false, out: '[ok] in force on this machine\nThen: machine run desktop -- ls\n', err: '' });
  });

  it('--out writes the signed file and says so first', async () => {
    const file = join(dir, 'signed.json');
    const r = await send(direct(), { outFile: file });
    expect(r.out).toBe(`[ok] signed policy written to ${file}\n  laptop   delivered\n`);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ signature: 'sig' });
  });

  it('--out names the file in the retry command', async () => {
    const file = join(dir, 'signed.json');
    const r = await send(offline(), { outFile: file });
    expect(r.out).toContain(`machine admin distribute --policy ${file}`);
  });

  it('a block that is not in force yet says so, in one line (never when it is)', async () => {
    const note = '[warn] the block is NOT in force on "laptop" yet';
    expect((await send(offline(), { notInForce: note })).out).toContain(`${note}\n`);
    expect((await send(direct(), { notInForce: note })).out).not.toContain('NOT in force');
  });

  it('stored for the machine (no direct delivery): the row and what to do next', async () => {
    const stored: DistributionReport = { ...empty(), delivered: 1, fallbacks: [{ toUuid: TARGET.uuid, toName: 'laptop', kind: 'policy', code: 'unreachable', cause: 'refused', ms: 1 }] };
    const r = await send(stored, { then: 'Then: machine run laptop -- ls' });
    expect(r.delivery).toBe('inbox');
    expect(r.out).toBe('  laptop   waiting: not reachable, the relay holds it until it returns\nThen: machine run laptop -- ls\n');
  });

  it('the technical facts of the delivery go to the detail sink, not to the text', async () => {
    const detail: string[] = [];
    const r = await send(direct(), { detail: (t) => void detail.push(t) });
    expect(detail.join('\n')).toMatch(/laptop: 1 document\(s\) taken directly/);
    expect(r.out).not.toMatch(/taken directly|ms|\bs\)/);
  });
});
