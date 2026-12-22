import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRequestNotice, type AdminPolicySignedReport, type SignedPolicy, type StoredNotice } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminRelayAccess, DistributionReport } from './distribute.js';
import { noRelayClient } from './noRelayClient.js';
import { noticesFile, readNotices, recordNotice } from './noticesStore.js';
import { sendSignedPolicy } from './policySend.js';

// What follows the signature of a policy (allow, block, cmd-alias): the delivery lines of formatDistribution, then at most one more line. Fakes only: no relay, no daemon.

const TARGET = { uuid: 'uuid-laptop', name: 'laptop' };
const signed = { body: { version: 4, baseVersion: 3, target: TARGET.uuid, deny: [], defaults: [], peers: {} }, signature: 'sig' } as unknown as SignedPolicy;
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
  sendSignedPolicy({ configDir: dir, signed, previous: undefined, audit: async () => undefined, target: TARGET, toSelf: false, access, recordFile: join(dir, 'policies', 'uuid-laptop.json'), adminPrivateKeyPkcs8: new Uint8Array(1), now: () => 1000, distribute: async () => report, install: () => undefined, ...extra });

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

// A policy in force clears the stored refused notices it now allows (MACH-141); one that is not in force on the target yet clears nothing.
const LAPTOP = '11111111-1111-4111-8111-111111111111';
const CALLER = '22222222-2222-4222-8222-222222222222';
const NOW = 1_800_000_000;
const policy = { body: { v: 1, target: LAPTOP, version: 4, baseVersion: 3, defaults: [{ shell: 'sh', command: 'ls -la' }], peers: {} }, signature: 'sig' } as unknown as SignedPolicy;
const refused = (n: number, command: string): StoredNotice => {
  const { type: _type, ...rest } = buildRequestNotice({ id: `3f1c2d3e-4a5b-4c6d-8e7f-${String(n).padStart(12, '0')}`, peer: CALLER, peerName: 'agent', shell: 'sh', command, state: 'refused', deadline: null, now: NOW });
  return { ...rest, machine: LAPTOP, machineName: 'laptop', receivedAt: NOW };
};
const seed = () => {
  recordNotice(dir, refused(1, 'ls -la'), NOW);
  recordNotice(dir, refused(2, 'pwd'), NOW);
};
const commands = () => readNotices(dir).map((n) => n.command);
const sendPolicy = (report: DistributionReport, extra: Partial<Parameters<typeof sendSignedPolicy>[0]> = {}) => send(report, { signed: policy, target: { uuid: LAPTOP, name: 'laptop' }, now: () => NOW, ...extra });
const directLaptop = (): DistributionReport => ({ ...empty(), direct: [{ toUuid: LAPTOP, toName: 'laptop', kind: 'policy', outcome: 'installed', ms: 1 }] });
const handedOver = (): DistributionReport => ({ ...empty(), direct: [{ toUuid: LAPTOP, toName: 'laptop', kind: 'policy', outcome: 'installed', handedOver: true, ms: 1 }] });
const offlineLaptop = (): DistributionReport => ({ ...empty(), offline: [{ toUuid: LAPTOP, toName: 'laptop', kind: 'policy', cause: 'refused' }] });
const failedLaptop = (): DistributionReport => ({ ...empty(), failures: [{ toUuid: LAPTOP, toName: 'laptop', kind: 'policy', id: undefined, message: 'too large' }] });
const storedLaptop = (): DistributionReport => ({ ...empty(), delivered: 1, fallbacks: [{ toUuid: LAPTOP, toName: 'laptop', kind: 'policy', code: 'unreachable', cause: 'refused', ms: 1 }] });

describe('sendSignedPolicy and the stored request notices', () => {
  it('taken by the target (direct): the notice the policy allows is cleared, the other stays, the detail log says how many', async () => {
    seed();
    const detail: string[] = [];
    await sendPolicy(directLaptop(), { detail: (t) => void detail.push(t) });
    expect(commands()).toEqual(['pwd']);
    expect(detail).toContain('1 stored request notice(s) of "laptop" are now allowed by the policy and were cleared from the Requests page');
  });

  it.each([
    ['handed over (not confirmed there yet)', handedOver],
    ['offline', offlineLaptop],
    ['failed', failedLaptop],
    ['stored in the relay inbox', storedLaptop],
  ])('%s: nothing is cleared, the target still refuses', async (_name, report) => {
    seed();
    await sendPolicy(report());
    expect(commands()).toEqual(['ls -la', 'pwd']);
  });

  it('a damaged notices file does not fail the signing: the cause goes to the detail log, the file is left as it is', async () => {
    writeFileSync(noticesFile(dir), 'not json');
    const detail: string[] = [];
    const r = await sendPolicy(directLaptop(), { detail: (t) => void detail.push(t) });
    expect(r.failed).toBe(false);
    expect(detail.some((t) => t.startsWith('the stored request notices of this machine were not cleaned after the policy ('))).toBe(true);
    expect(readFileSync(noticesFile(dir), 'utf8')).toBe('not json');
  });
});

describe('sendSignedPolicy and the audit line (MACH-149)', () => {
  const audited = (extra: Partial<Parameters<typeof sendSignedPolicy>[0]> = {}) => {
    const reports: AdminPolicySignedReport[] = [];
    const detail: string[] = [];
    const run = (report: DistributionReport) => send(report, { signed: policy, target: { uuid: LAPTOP, name: 'laptop' }, previous: undefined, audit: async (r) => void reports.push(r), detail: (t) => void detail.push(t), ...extra });
    return { reports, detail, run };
  };

  it.each([
    ['taken directly', directLaptop, 'acknowledged'],
    ['handed over', handedOver, 'handed-over'],
    ['stored in the relay inbox', storedLaptop, 'inbox'],
    ['offline', offlineLaptop, 'offline'],
    ['failed', failedLaptop, 'failed'],
  ])('%s: ONE report with the delivery %s, and no warning', async (_name, report, delivery) => {
    const a = audited();
    const r = await a.run(report());
    expect(a.reports).toHaveLength(1);
    expect(a.reports[0]).toMatchObject({ via: 'cli', target: LAPTOP, targetName: 'laptop', delivery });
    expect(r.auditWarning).toBeUndefined();
  });

  it('a policy installed on this machine: delivery installed', async () => {
    const b = audited({ toSelf: true, access: undefined });
    await b.run(empty());
    expect(b.reports[0]).toMatchObject({ delivery: 'installed' });
  });

  it('writes ONE log line (detail) with the same words as the Activity views', async () => {
    const a = audited({ audit: async () => undefined });
    await a.run(directLaptop());
    expect(a.detail.filter((t) => t.startsWith('Policy v'))).toEqual([expect.stringMatching(/^Policy v\d+ signed from the cli for laptop: .*acknowledged by the target/)]);
  });

  it('an audit line that cannot be written is a [warn] with its cause and Fix on err, in auditWarning, and the delivery stands', async () => {
    const a = audited({ audit: async () => 'the policy of "laptop" is signed but the audit log could not take its line: EACCES. Fix the audit log of this machine (disk, permissions)' });
    const r = await a.run(directLaptop());
    expect(r.failed).toBe(false);
    expect(r.delivery).toBe('direct');
    expect(r.auditWarning).toContain('EACCES');
    expect(r.err).toMatch(/^\[warn\] .*EACCES.*Fix/s);
  });

  it('carries the command text nowhere: the report holds counts and words', async () => {
    const a = audited();
    await a.run(directLaptop());
    expect(Object.keys(a.reports[0] as object).sort()).toEqual(['baseVersion', 'change', 'delivery', 'target', 'targetName', 'version', 'via']);
  });
});
