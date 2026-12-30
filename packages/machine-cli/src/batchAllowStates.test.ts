import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseManifest, type InputDeclaration } from '@wadeck-app/machine-core';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAllowSets } from './allowSetsStore.js';
import { startMachineDaemon } from './daemonEntry.js';
import type { InboxTimer } from './inboxLoop.js';
import { cli, provision } from './testing.js';

// The states of the TARGET, read from its signed policy (allow-set-request.md, "Result per entry"): `machine batch-allow --status` and the submit print
// already-allowed (an entry or a typed entry covers it), different (another input rule), renew-needed (expired) and waiting, from a real daemon.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const okResult: RunResult = { exitCode: 0, stdout: 'done', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 4 };
const STDIN = { format: 'json', chars: ['letters', 'digits', 'space', 'punct'], max: '64k' };

function stdinOf(): InputDeclaration {
  const r = parseManifest(JSON.stringify({ v: 1, name: 'x', entries: [{ id: 'a', text: 'flow in', stdin: STDIN }] }), 'sh');
  const declared = r.ok ? r.manifest.entries[0]?.stdin : undefined;
  if (declared === undefined) {
    throw new Error('test stdin invalid');
  }
  return declared;
}

const MANIFEST = {
  v: 1,
  name: 'task remote',
  entries: [
    { id: 'exact', text: 'flow status' },
    { id: 'by-typed', text: 'flow show abc --json' },
    { id: 'in-other', text: 'flow in', stdin: STDIN },
    { id: 'old', text: 'flow old' },
    { id: 'new', text: 'flow new' },
  ],
};

let root: string;
let a: string;
let b: string;
let address: string;
let runs: RunOptions[];
const stoppers: Array<() => Promise<void>> = [];

async function startTarget(): Promise<void> {
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, exec: { run: async (o) => (runs.push(o), okResult) }, log: () => undefined });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-batch-states-'));
  a = join(root, 'a');
  b = join(root, 'b');
  runs = [];
  await provision(root, a, b, [
    { shell: SHELL, command: 'flow status' },
    { shell: SHELL, template: 'flow show <flowId:name> --json' },
    // The same text with ANOTHER input rule than the manifest declares (a text rule, not the json one of the manifest).
    { shell: SHELL, command: 'flow in', input: { ...stdinOf(), format: 'text', chars: ['letters'], maxBytes: 8192 } },
    { shell: SHELL, command: 'flow old', limits: { expiresAt: Math.floor(Date.now() / 1000) - 3600 } },
  ]);
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

const manifestFile = (m: unknown = MANIFEST): string => {
  const path = join(root, 'manifest.json');
  writeFileSync(path, JSON.stringify(m));
  return path;
};
const send = (extra: string[] = [], file = manifestFile()) => cli(a, ['batch-allow', 'laptop', '--manifest', file, '--address', address, '--no-wake', '--shell', SHELL, ...extra], undefined, { allowLoopbackPeers: true });
const doc = (out: string): Record<string, any> => JSON.parse(out) as Record<string, any>;

describe('machine batch-allow: the states read from the policy of the target', () => {
  it('the submit and --status say already-allowed, different, renew-needed and waiting, each with its note, and the set stays open for the rest', async () => {
    await startTarget();
    const sent = await send(['--json']);
    expect(sent.code, sent.err).toBe(0);
    const d = doc(sent.out);
    expect(d.entries.map((e: { state: string }) => e.state)).toEqual(['already-allowed', 'already-allowed', 'different', 'renew-needed', 'waiting']);
    expect(d.entries[2].note).toMatch(/stdin: text, letters, up to 8 KiB.*stdin: json/);
    expect(d.entries[3].note).toMatch(/expired/);
    expect(d.set.state).toBe('partial');
    const status = doc((await send(['--status', '--json'])).out);
    expect(status.set).toMatchObject({ id: d.set.id, created: false });
    expect(status.entries.map((e: { state: string }) => e.state)).toEqual(['already-allowed', 'already-allowed', 'different', 'renew-needed', 'waiting']);
    expect(readAllowSets(b).sets).toHaveLength(1);
  });

  it('the human output prints the state of each entry next to its text', async () => {
    await startTarget();
    const r = await send();
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/1\. exact \[\w+\] flow status\s+already-allowed/);
    expect(r.out).toMatch(/2\. by-typed \[\w+\] flow show abc --json\s+already-allowed/);
    expect(r.out).toMatch(/3\. in-other \[\w+\] flow in\s+different \(this text is allowed on this machine with stdin: text/);
    expect(r.out).toMatch(/4\. old \[\w+\] flow old\s+renew-needed \(an entry covering this text exists but it expired/);
    expect(r.out).toMatch(/5\. new \[\w+\] flow new\s+waiting/);
    const status = await send(['--status']);
    expect(status.out).toMatch(/1\. exact \[\w+\] flow status\s+already-allowed/);
  });

  it('a manifest whose every entry is already allowed stores nothing, exits 0 and says so (also with --wait)', async () => {
    await startTarget();
    const all = manifestFile({ v: 1, name: 'task remote', entries: [MANIFEST.entries[0], MANIFEST.entries[1]] });
    const r = await send([], all);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/nothing to ask/);
    expect(r.out).toMatch(/already-allowed/);
    expect(readAllowSets(b).sets).toHaveLength(0);
    const waited = await send(['--wait', '30s'], all);
    expect(waited.code, waited.err).toBe(0);
    expect(readAllowSets(b).sets).toHaveLength(0);
  });
});
