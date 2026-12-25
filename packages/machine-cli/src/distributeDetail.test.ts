import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyReport, formatDistribution, formatForCli, joinedRelayWithoutAdminToken, sendDetail, type DistributionReport } from './distribute.js';
import { relayAdminFile, relayFile } from './relayStore.js';

// The facts of a distribution (formatted.detail) go to the log through out.detail; a relay that is joined but has no admin token gets ONE Fix line.

const offlineReport = (): DistributionReport => ({ ...emptyReport(), machines: 1, offline: [{ toUuid: 'u-nas', toName: 'nas', kind: 'peer', cause: 'connect ECONNREFUSED 10.0.0.5:47921' }] });

describe('sendDetail', () => {
  it('sends every detail line to the sink, in order, and returns the formatted distribution unchanged', () => {
    const lines: string[] = [];
    const formatted = formatDistribution(offlineReport(), 'the approval', 'machine admin distribute u-nas');
    const same = sendDetail(formatted, (t) => lines.push(t));
    expect(same).toBe(formatted);
    expect(lines).toEqual(formatted.detail);
    expect(lines[0]).toBe('nas: connect ECONNREFUSED 10.0.0.5:47921');
  });

  it('sends nothing when no sink is given (the page side has no command log)', () => {
    const formatted = formatDistribution(offlineReport(), 'the approval', 'retry');
    expect(sendDetail(formatted, undefined)).toBe(formatted);
  });
});

describe('formatDistribution: relay joined, no admin token', () => {
  it('gives ONE Fix line that names the login command and the retry, only when something is offline', () => {
    const text = formatDistribution(offlineReport(), 'the approval', 'machine admin distribute u-nas', undefined, { joinedRelayWithoutAdminToken: 'https://relay.example.com' });
    const fixes = text.out.split('\n').filter((l) => l.startsWith('Fix:'));
    expect(fixes).toEqual(['Fix: run `machine admin login --relay https://relay.example.com` so that the relay can hold it for them, or when it is back online run `machine admin distribute u-nas` (safe to run again)']);
  });

  it('keeps the plain retry line without the situation', () => {
    const text = formatDistribution(offlineReport(), 'the approval', 'machine admin distribute u-nas');
    expect(text.out.split('\n').filter((l) => l.startsWith('Fix:'))).toEqual(['Fix: when it is back online, run `machine admin distribute u-nas` (safe to run again)']);
  });

  it('says nothing about the login when nothing is offline', () => {
    const text = formatDistribution({ ...emptyReport(), machines: 1, direct: [{ toUuid: 'u-nas', toName: 'nas', kind: 'peer', outcome: 'installed', ms: 3 }] }, 'the approval', 'retry', undefined, { joinedRelayWithoutAdminToken: 'https://relay.example.com' });
    expect(text.out).not.toMatch(/admin login/);
  });

  it('keeps ONE Fix line when a machine failed too (the failure one)', () => {
    const report = { ...offlineReport(), failures: [{ toUuid: 'u-b', toName: 'b', kind: 'peer' as const, id: 'd', message: 'refused' }] };
    const text = formatDistribution(report, 'the approval', 'retry', undefined, { joinedRelayWithoutAdminToken: 'https://relay.example.com' });
    expect((text.out + text.err).split('\n').filter((l) => l.startsWith('Fix:'))).toEqual(['Fix: fix the cause above, then run `retry` (safe to run again)']);
  });
});

describe('joinedRelayWithoutAdminToken', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'machine-joined-'));
    mkdirSync(join(dir, '_secrets_'), { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const token = (relayUrl: string) => JSON.stringify({ relayUrl, token: 't', label: 'l', claimedAt: '2026-01-01T00:00:00.000Z' });

  it('is undefined when no relay is joined', () => {
    expect(joinedRelayWithoutAdminToken(dir)).toBeUndefined();
  });

  it('is the relay URL when the machine joined it and has no admin token', () => {
    writeFileSync(relayFile(dir), token('https://relay.example.com'));
    expect(joinedRelayWithoutAdminToken(dir)).toBe('https://relay.example.com');
  });

  it('is undefined once the admin token exists', () => {
    writeFileSync(relayFile(dir), token('https://relay.example.com'));
    writeFileSync(relayAdminFile(dir), token('https://relay.example.com'));
    expect(joinedRelayWithoutAdminToken(dir)).toBeUndefined();
  });
});

describe('formatForCli', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'machine-forcli-'));
    mkdirSync(join(dir, '_secrets_'), { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('sends the detail to the sink and gives the login Fix when a relay is joined without an admin token', () => {
    writeFileSync(relayFile(dir), JSON.stringify({ relayUrl: 'https://relay.example.com', token: 't', label: 'l', claimedAt: '2026-01-01T00:00:00.000Z' }));
    const lines: string[] = [];
    const text = formatForCli(offlineReport(), 'the approval', 'machine admin distribute u-nas', { configDir: dir, detail: (t) => lines.push(t) });
    expect(lines[0]).toBe('nas: connect ECONNREFUSED 10.0.0.5:47921');
    expect(text.out).toContain('Fix: run `machine admin login --relay https://relay.example.com` so that the relay can hold it for them, or when it is back online run `machine admin distribute u-nas` (safe to run again)\n');
  });

  it('keeps the plain retry line when no relay is joined', () => {
    const text = formatForCli(offlineReport(), 'the approval', 'machine admin distribute u-nas', { configDir: dir, detail: undefined });
    expect(text.out).toContain('Fix: when it is back online, run `machine admin distribute u-nas` (safe to run again)\n');
  });
});

describe('every CLI call path sends its detail to the log', () => {
  const src = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(src).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.testUtil.ts'));
  // The page side (daemon commands) has no command log: its Details panel shows formatted.out / formatted.err.
  const PAGE_SIDE = new Set(['distribute.ts', 'approveDistribute.ts', 'deliveryRetry.ts', 'aliasesFromPage.ts', 'noticeRecipientsFromPage.ts', 'renameFromPage.ts', 'revokeFromPage.ts']);

  it('no CLI file calls formatDistribution directly: formatForCli is the way (it sends the detail and reads the relay state)', () => {
    const direct = files.filter((f) => !PAGE_SIDE.has(f) && /\bformatDistribution\(/.test(readFileSync(join(src, f), 'utf8')));
    expect(direct).toEqual([]);
  });

  it('every formatForCli call passes a detail sink on the same line', () => {
    const calls: string[] = [];
    for (const f of files) {
      for (const line of readFileSync(join(src, f), 'utf8').split('\n')) if (/\bformatForCli\(/.test(line) && !/^\s*(import|export|\/\/)/.test(line) && !/function formatForCli/.test(line) && !/^import /.test(line)) calls.push(`${f}: ${line.trim()}`);
    }
    // policySend (admin allow, allow-set, block, cmd-alias), adminAlias, adminApprove (x2), adminDistribute (x3), adminNotifyTo, adminRename (x2), adminRevoke (x2), adminShareKey, cliNetwork, adminRestrictionOp, policyOps
    // 17 before B3; admin allow, block, cmd-alias and allow-set now share the ONE call of policySend.ts (16), +2 restriction ops (adminRestrictionOp, policyOps) already counted, +1 for the allow write op (adminAllowOp, MACH-239). +1 message-rights set (adminMessageRights, MACH-171).
    expect(calls).toHaveLength(18);
    expect(calls.filter((c) => !/detail: (o|i|ctx\.out)\.detail/.test(c))).toEqual([]);
  });
});
