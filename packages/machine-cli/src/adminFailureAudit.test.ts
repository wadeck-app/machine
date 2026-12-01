import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyAuditChain } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN_FAILURE_PAGE_LIMIT_PER_MINUTE, createAdminFailureRecorder } from './adminFailureAudit.js';
import { makeCommands } from './commands.js';

// The audit line of a FAILED admin action (decision 125): written by the daemon of the machine where the admin acts, or in-process by the CLI when no daemon runs.

const UUID = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const NOW = 1_800_000_000;
const report = (over: Record<string, unknown> = {}) => ({ action: 'allow', via: 'page', stage: 'derive', reason: 'not-signable', message: 'token 2 is not a valid fixed word', target: { uuid: UUID, name: 'mac-m2' }, shell: 'sh', command: 'git <name>', ...over });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-adminfail-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const lines = (): string[] => readFileSync(join(dir, 'audit.log'), 'utf8').trim().split('\n');
const entries = (): Array<Record<string, unknown>> => lines().map((l) => (JSON.parse(l) as { entry: Record<string, unknown> }).entry);

describe('createAdminFailureRecorder.record', () => {
  it('writes ONE hash-chained line to audit.log when no daemon hands it a writer, with the time of the daemon', () => {
    const recorder = createAdminFailureRecorder({ configDir: dir, now: () => NOW });
    expect(recorder.record(report())).toEqual({ ok: true });
    expect(verifyAuditChain(lines())).toMatchObject({ ok: true, entries: 1 });
    expect(entries()[0]).toMatchObject({ ts: new Date(NOW * 1000).toISOString(), event: 'admin-action-failed', action: 'allow', via: 'page', reported: true, stage: 'derive', reason: 'not-signable', target: UUID, targetName: 'mac-m2', shell: 'sh', command: 'git <name>' });
  });

  it('hands the entry to the writer of the daemon (the chain head lives in its memory) and touches no file itself', () => {
    const seen: Array<Record<string, unknown>> = [];
    const recorder = createAdminFailureRecorder({ configDir: dir, now: () => NOW, write: (entry) => void seen.push(entry) });
    expect(recorder.record(report({ via: 'cli' }))).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ event: 'admin-action-failed', via: 'cli' });
    expect(() => readFileSync(join(dir, 'audit.log'))).toThrow();
  });

  it('refuses a malformed report with the sentence of the validator and writes nothing', () => {
    const recorder = createAdminFailureRecorder({ configDir: dir, now: () => NOW });
    expect(recorder.record(report({ passphrase: 'x' }))).toMatchObject({ ok: false, reason: 'bad-payload', message: expect.stringContaining('"passphrase"') });
    expect(() => readFileSync(join(dir, 'audit.log'))).toThrow();
  });

  it('refuses a via of daemon: only the daemon itself records its own observations', () => {
    expect(createAdminFailureRecorder({ configDir: dir, now: () => NOW }).record(report({ via: 'daemon' }))).toMatchObject({ ok: false, reason: 'bad-payload' });
  });

  it('answers loudly when the audit log cannot take the line (never ok)', () => {
    const recorder = createAdminFailureRecorder({
      configDir: dir,
      now: () => NOW,
      write: () => {
        throw new Error('disk full');
      },
    });
    expect(recorder.record(report())).toMatchObject({ ok: false, reason: 'audit-unavailable', message: expect.stringMatching(/disk full.*NOT recorded/s) });
  });

  it('limits what the page may write per minute, names the limit, and tells the first line after the pause how many were dropped', () => {
    let now = NOW;
    const recorder = createAdminFailureRecorder({ configDir: dir, now: () => now });
    for (let i = 0; i < ADMIN_FAILURE_PAGE_LIMIT_PER_MINUTE; i++) expect(recorder.record(report())).toEqual({ ok: true });
    const refused = recorder.record(report());
    expect(refused).toMatchObject({ ok: false, reason: 'rate-limited', message: expect.stringContaining(String(ADMIN_FAILURE_PAGE_LIMIT_PER_MINUTE)) });
    recorder.record(report());
    now += 61;
    expect(recorder.record(report())).toEqual({ ok: true });
    const all = entries();
    expect(all).toHaveLength(ADMIN_FAILURE_PAGE_LIMIT_PER_MINUTE + 1);
    expect(all[all.length - 1]).toMatchObject({ droppedBefore: 2 });
  });

  it('does not limit the CLI (a person typing commands is not a flood, and its failure must never be dropped)', () => {
    const recorder = createAdminFailureRecorder({ configDir: dir, now: () => NOW });
    for (let i = 0; i < ADMIN_FAILURE_PAGE_LIMIT_PER_MINUTE + 5; i++) expect(recorder.record(report({ via: 'cli' }))).toEqual({ ok: true });
  });
});

describe('createAdminFailureRecorder.deliveries (the admin machine records what a machine did not store)', () => {
  const machines = [
    { uuid: UUID, name: 'mac-m2', state: 'failed', code: 'not-stored', reason: 'documents not stored', cause: 'relay answered 503', next: 'run `machine admin distribute mac-m2`' },
    { uuid: '4f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5c', name: 'desk', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' },
    { uuid: '5f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5d', name: 'nas', state: 'inbox', code: 'unreachable', reason: 'offline', next: 'installs by itself' },
  ];

  it('writes one line per FAILED machine only (inbox and delivered are not failures), by the daemon, at the stage send', () => {
    const recorder = createAdminFailureRecorder({ configDir: dir, now: () => NOW });
    expect(recorder.deliveries('rename', { ok: true, machines })).toBeUndefined();
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({ event: 'admin-action-failed', action: 'rename', via: 'daemon', stage: 'send', reason: 'not-stored', target: UUID, targetName: 'mac-m2', message: 'documents not stored: relay answered 503' });
    expect(entries()[0]?.['reported']).toBeUndefined();
  });

  it('answers a warning (not silence) when the line could not be written, so the answer can say it', () => {
    const recorder = createAdminFailureRecorder({
      configDir: dir,
      now: () => NOW,
      write: () => {
        throw new Error('read-only disk');
      },
    });
    expect(recorder.deliveries('approve', { ok: true, machines })).toMatch(/could not be recorded in the audit log: read-only disk/);
  });

  it('ignores an answer that is a refusal or has no machines', () => {
    const recorder = createAdminFailureRecorder({ configDir: dir, now: () => NOW });
    expect(recorder.deliveries('rename', { ok: false, reason: 'x', message: 'y' })).toBeUndefined();
    expect(recorder.deliveries('rename', { ok: true })).toBeUndefined();
    expect(() => readFileSync(join(dir, 'audit.log'))).toThrow();
  });
});

describe('daemon command adminActionFailed', () => {
  it('is a command of the daemon: the route and the CLI reach the audit log only through it', () => {
    const seen: Array<Record<string, unknown>> = [];
    const commands = makeCommands(dir, 'test', () => NOW, undefined, undefined, { audit: (entry) => void seen.push(entry) });
    expect(commands.adminActionFailed(report())).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({ event: 'admin-action-failed', command: 'git <name>' });
  });

  it('writes in-process (no daemon) to the audit.log of the config directory', () => {
    expect(makeCommands(dir, 'test', () => NOW).adminActionFailed(report({ via: 'cli' }))).toEqual({ ok: true });
    expect(entries()[0]).toMatchObject({ via: 'cli' });
  });
});
