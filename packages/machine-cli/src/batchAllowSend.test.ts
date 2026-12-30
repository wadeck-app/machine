import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAllowSets } from './allowSetsStore.js';
import { readSentSets } from './sentSetsStore.js';
import { waitEnd } from './batchAllow.js';
import { startMachineDaemon } from './daemonEntry.js';
import type { InboxTimer } from './inboxLoop.js';
import { cli, provision } from './testing.js';

// `machine batch-allow <machine> --manifest ...` SENDS the set (allow-set-request.md, slice 1, caller to target): a real daemon on loopback, the real frames,
// the real store. A set grants NOTHING; the owner decides it on the admin machine (`machine requests`, `machine admin allow-set`, slice 2): the output says where.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const okResult: RunResult = { exitCode: 0, stdout: 'done', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 4 };
const MANIFEST = { v: 1, name: 'task remote', tool: 'task 2026.12.1', entries: [{ id: 'flow-status', text: 'flow status' }, { id: 'flow-show', text: 'flow show <flowId:name> --json', for: '30d' }, { id: 'plain', text: 'plain command' }] };

let root: string;
let a: string;
let b: string;
let address: string;
let runs: RunOptions[];
const stoppers: Array<() => Promise<void>> = [];

async function startTarget(extra: { allowSets?: boolean } = {}): Promise<void> {
  const daemon = await startMachineDaemon(b, {
    port: 0,
    version: 'e2e',
    peerPort: 0,
    peerHost: '127.0.0.1',
    advertise: [],
    inbox: { timer: idleTimer },
    exec: { run: async (o) => (runs.push(o), okResult) },
    log: () => undefined,
    ...extra,
  });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-batch-send-'));
  a = join(root, 'a');
  b = join(root, 'b');
  runs = [];
  await provision(root, a, b, [{ shell: SHELL, command: 'plain command' }]);
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

const manifestFile = (m: unknown = MANIFEST, name = 'manifest.json'): string => {
  const path = join(root, name);
  writeFileSync(path, typeof m === 'string' ? m : JSON.stringify(m));
  return path;
};
const send = (extra: string[] = [], file = manifestFile(), io: Parameters<typeof cli>[3] = {}, shell: string[] = ['--shell', SHELL]) =>
  cli(a, ['batch-allow', 'laptop', '--manifest', file, '--address', address, '--no-wake', ...shell, ...extra], undefined, { allowLoopbackPeers: true, ...io });
const doc = (out: string): Record<string, any> => JSON.parse(out) as Record<string, any>;

describe('machine batch-allow <machine> --manifest (send)', () => {
  it('sends the set: set id, digest (12 hex), the state of every entry, and the exact next step; exit 0, the target stored it', async () => {
    await startTarget();
    const r = await send();
    expect(r.code, r.err).toBe(0);
    const stored = readAllowSets(b).sets;
    expect(stored).toHaveLength(1);
    expect(r.out).toContain(`set ${stored[0]?.id}`);
    expect(r.out).toMatch(new RegExp(`digest ${stored[0]?.digest.slice(0, 12)}\\b`));
    expect(r.out).not.toContain(stored[0]?.digest as string);
    expect(r.out.match(/waiting/g)?.length).toBeGreaterThanOrEqual(2);
    // plain command is already allowed by the policy of the target
    expect(r.out).toMatch(/plain command[^\n]*already-allowed/);
    expect(r.out).toMatch(/--status/);
    expect(r.out).toMatch(/--withdraw/);
  });

  it('names where the owner decides the set (the Requests page or the admin CLI) and never pastes the text of an entry into a command', async () => {
    await startTarget();
    const r = await send();
    expect(r.out).toMatch(/machine requests laptop/);
    expect(r.out).toMatch(/machine admin allow-set laptop <set-id> --entries/);
    expect(r.out).toMatch(/Requests page of the admin machine/);
    expect(r.out).not.toMatch(/does not show sets/i);
    for (const line of r.out.split('\n').filter((l) => l.includes('machine admin allow'))) {
      expect(line).not.toMatch(/flow status|flow show|plain command/);
    }
  });

  it('a set grants nothing: after it is stored the target still refuses the same command', async () => {
    await startTarget();
    await send();
    const run = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--no-wake', '--', 'flow status'], undefined, { allowLoopbackPeers: true });
    expect(run.code).toBe(255);
    expect(run.err).toMatch(/not-listed/);
    expect(runs).toHaveLength(0);
  });

  it('--json: ONE document on stdout with the set, the entries, the next step and the missing admin side; stderr has no result', async () => {
    await startTarget();
    const r = await send(['--json']);
    expect(r.code, r.err).toBe(0);
    const d = doc(r.out);
    expect(d).toMatchObject({ v: 1, ok: true, machine: 'laptop', set: { state: 'partial', created: true, name: 'task remote' }, adminView: { available: true, cli: true, page: true } });
    expect(d.set.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(d.set.digestShort).toBe(d.set.digest.slice(0, 12));
    expect(d.entries.map((e: { state: string }) => e.state)).toEqual(['waiting', 'waiting', 'already-allowed']);
    expect(d.entries[0]).toMatchObject({ index: 1, id: 'flow-status', shell: SHELL, text: 'flow status' });
    expect(typeof d.nextStep).toBe('string');
  });

  it('sending the same manifest again is the same set (idempotent), told as such', async () => {
    await startTarget();
    const first = doc((await send(['--json'])).out);
    const again = await send(['--json']);
    expect(doc(again.out).set).toMatchObject({ id: first.set.id, created: false });
    expect(readAllowSets(b).sets).toHaveLength(1);
    const human = await send();
    expect(human.out).toMatch(/already (sent|waiting)/i);
  });

  it('--status asks the same question without creating a set, and reports the current state', async () => {
    await startTarget();
    const unsent = await send(['--status']);
    expect(unsent.code).toBe(1);
    expect(unsent.err).toMatch(/no set|never sent|not sent/i);
    expect(unsent.err).toMatch(/batch-allow/);
    expect(readAllowSets(b).sets).toHaveLength(0);
    const sent = doc((await send(['--json'])).out);
    const status = await send(['--status', '--json']);
    expect(status.code, status.err).toBe(0);
    expect(doc(status.out).set).toMatchObject({ id: sent.set.id, created: false });
    expect(readAllowSets(b).sets).toHaveLength(1);
  });

  it('--withdraw <set-id> withdraws the caller\'s own set; the state then reads withdrawn', async () => {
    await startTarget();
    const sent = doc((await send(['--json'])).out);
    const w = await cli(a, ['batch-allow', 'laptop', '--withdraw', sent.set.id, '--address', address, '--no-wake', '--json'], undefined, { allowLoopbackPeers: true });
    expect(w.code, w.err).toBe(0);
    expect(doc(w.out).set).toMatchObject({ id: sent.set.id, state: 'withdrawn' });
    expect(readAllowSets(b).sets[0]?.closed?.state).toBe('withdrawn');
    const human = await cli(a, ['batch-allow', 'laptop', '--withdraw', sent.set.id.slice(0, 8), '--address', address, '--no-wake'], undefined, { allowLoopbackPeers: true });
    expect(human.code, human.err).toBe(0);
    expect(human.out).toMatch(/withdrawn/);
  });

  it('--withdraw of an id that is not a set id is a usage error before any connection; of an unknown set, an actionable failure', async () => {
    const bad = await cli(a, ['batch-allow', 'laptop', '--withdraw', 'rm -rf', '--address', '127.0.0.1:1', '--no-wake'], undefined, { allowLoopbackPeers: true });
    expect(bad.code).toBe(2);
    expect(bad.err).toMatch(/set id/);
    await startTarget();
    const missing = await cli(a, ['batch-allow', 'laptop', '--withdraw', '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab', '--address', address, '--no-wake'], undefined, { allowLoopbackPeers: true });
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/unknown-set|holds no set/);
  });

  it('options that contradict each other are usage errors that say which', async () => {
    const r1 = await send(['--status', '--withdraw', '0a4e28ba']);
    expect(r1.code).toBe(2);
    const r2 = await send(['--check', '--ttl', '1h']);
    expect(r2.code).toBe(2);
    expect(r2.err).toMatch(/--check/);
    const r3 = await send(['--status', '--ttl', '1h']);
    expect(r3.code).toBe(2);
    expect(r3.err).toMatch(/--ttl/);
    const r4 = await cli(a, ['batch-allow', 'laptop', '--withdraw', '0a4e28ba', '--manifest', manifestFile(), '--address', 'x:1'], undefined, { allowLoopbackPeers: true });
    expect(r4.code).toBe(2);
  });

  it('--ttl and --why travel with the set (stored on the target) and are validated before any connection', async () => {
    await startTarget();
    const r = await send(['--ttl', '2h', '--why', 'needed by the flow tool']);
    expect(r.code, r.err).toBe(0);
    const set = readAllowSets(b).sets[0];
    expect(set?.why).toBe('needed by the flow tool');
    expect((set?.expiresAt ?? 0) - (set?.createdAt ?? 0)).toBe(7200);
    for (const [flag, value, re] of [['--ttl', '5m', /10m to 7d/], ['--ttl', 'soon', /not a duration/], ['--why', 'café', /printable ASCII/]] as const) {
      const bad = await send([flag, value]);
      expect(bad.code).toBe(2);
      expect(bad.err).toMatch(re);
    }
    expect(readAllowSets(b).sets).toHaveLength(1);
  });

  it('an invalid manifest fails before any connection with every problem named (exit 1), a phase 2 type says it is not built', async () => {
    const r = await send([], manifestFile({ v: 1, name: 'x', entries: [{ id: 'a', text: 'flow show <p:path>' }, { id: 'b', text: 'flow show <x:text>' }] }), {}, ['--shell', SHELL]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/entry "a"/);
    expect(r.err).toMatch(/entry "b"/);
    expect(r.err).toMatch(/not built|phase 2/i);
  });

  it('without a shell for the entries (no --shell, no default of the machine) it stops before any connection and names the fix', async () => {
    await startTarget();
    const r = await send([], manifestFile(), {}, []);
    expect(r.code).toBe(2);
    const lines = r.err.split('\n');
    expect(lines[0]).toBe('[fail] some entries name no shell and laptop has no default shell on this machine.');
    expect(lines[1]).toMatch(/^Fix: machine batch-allow laptop --manifest .+ --shell <cmd\|ps\|bash\|sh>$/);
    expect(readAllowSets(b).sets).toHaveLength(0);
  });

  it('an entry that names its shell needs no default', async () => {
    await startTarget();
    const r = await send([], manifestFile({ v: 1, name: 'x', entries: [{ id: 'a', shell: SHELL, text: 'flow status' }] }), {}, []);
    expect(r.code, r.err).toBe(0);
  });

  it('a target that does not know allow sets (an older build) gets an actionable "update the target" failure, and nothing is sent as single requests', async () => {
    await startTarget({ allowSets: false });
    const r = await send();
    expect(r.code).toBe(255);
    expect(r.err).toMatch(/laptop/);
    expect(r.err).toMatch(/machine cli update/);
    expect(r.err).toMatch(/allow sets/i);
    expect(r.err).not.toMatch(/Error:|at .*\.ts/);
  });

  it('an unreachable target is a failure that says so, not a hang', async () => {
    const r = await cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(), '--address', '127.0.0.1:1', '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    expect(r.err).toMatch(/laptop|127\.0\.0\.1/);
  });

  // MACH-250: what this machine asked is kept HERE before the peer is reached, so a peer that sleeps never hides it from the page.
  it('keeps the request on this machine as delivered, with its full entries and the id the target gave the set', async () => {
    await startTarget();
    const r = await send();
    expect(r.code, r.err).toBe(0);
    const sent = readSentSets(a).sent;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ state: 'delivered', targetName: 'laptop', name: 'task remote', setId: readAllowSets(b).sets[0]?.id });
    expect((sent[0]?.manifest as { entries: unknown[] }).entries).toHaveLength(3);
  });

  it('keeps the request as pending delivery when the target cannot be reached, and says so', async () => {
    const r = await cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(), '--address', '127.0.0.1:1', '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    const sent = readSentSets(a).sent;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ state: 'pending-delivery', targetName: 'laptop', name: 'task remote' });
    expect((sent[0]?.manifest as { entries: unknown[] }).entries).toHaveLength(3);
    expect(r.err).toMatch(/kept on this machine/);
    expect(r.err).not.toMatch(/Nothing was sent; the set is unchanged/);
  });

  it('--status asks a question and stores nothing here', async () => {
    await startTarget();
    // Nothing was sent before: the target answers "no set" (a failure), and the question must not create a record.
    await send(['--status']);
    expect(readSentSets(a).sent).toHaveLength(0);
  });

  it('an unknown machine is a reference error naming the fix', async () => {
    const r = await cli(a, ['batch-allow', 'nowhere', '--manifest', manifestFile(), '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(3);
  });
});

describe('machine batch-allow --wait', () => {
  const timing = (onSleep: (n: number) => Promise<void> | void = () => undefined) => {
    const clock = { ms: 0, sleeps: 0 };
    return { clock, io: { timing: { sleep: async (ms: number) => { clock.ms += ms; clock.sleeps += 1; await onSleep(clock.sleeps); }, nowMs: () => clock.ms, pollIntervalMs: 5000 } } };
  };

  it('exits 0 at once when every entry is already allowed (nothing to wait for, no set stored)', async () => {
    await startTarget();
    const t = timing();
    const r = await send(['--wait', '30s'], manifestFile({ v: 1, name: 'x', entries: [{ id: 'plain', text: 'plain command' }] }), t.io);
    expect(r.code, r.err).toBe(0);
    expect(t.clock.sleeps).toBe(0);
    expect(r.out).toMatch(/every command is allowed/i);
    // Nothing waits on the target (no set was stored): nothing is kept here as a request that waits (MACH-250).
    expect(readSentSets(a).sent).toHaveLength(0);
    expect(readAllowSets(b).sets).toHaveLength(0);
  });

  it('polls the same frame every 5 s and ends with its own exit code and the next step when the time is over: 8 when nothing was allowed', async () => {
    await startTarget();
    const t = timing();
    const r = await send(['--wait', '30s'], manifestFile({ v: 1, name: 'x', entries: [{ id: 'a', text: 'flow status' }] }), t.io);
    expect(r.code).toBe(8);
    expect(t.clock.sleeps).toBe(6);
    expect(r.err).toContain('[info] waiting up to 30s for the owner of laptop to decide on 1 command\n');
    expect(r.err).toMatch(/\[fail\] still waiting: no command is allowed on laptop yet and the --wait is over/);
    expect(r.err).toMatch(/Fix: read it again: machine batch-allow laptop --manifest <file\|-> --status\n/);
    expect(readAllowSets(b).sets).toHaveLength(1);
  });

  it('partial when some entries were allowed and the time is over: 4', async () => {
    await startTarget();
    const t = timing();
    const r = await send(['--wait', '10s'], undefined, t.io);
    expect(r.code).toBe(4);
    expect(r.err).toMatch(/\[warn\] \d of \d commands are allowed on laptop, the others still wait for its owner\nFix: read the state again: machine batch-allow laptop --manifest <file\|-> --status\n/);
    // The wait never starts in silence.
    expect(r.err).toContain('[info] waiting up to 10s for the owner of laptop to decide on');
  });

  it('the exit code of each end of the wait (pure): granted 0, partial 4, denied 5, expired 6, withdrawn 7, nothing 8, none while time is left', () => {
    const entry = (state: 'waiting' | 'allowed' | 'declined' | 'renew-needed') => ({ index: 1, state });
    expect(waitEnd({ state: 'denied', entries: [entry('declined')] }, false)).toBe(5);
    // The owner decided every entry (allowed or declined): nothing more will come, the wait ends at once with 4.
    expect(waitEnd({ state: 'partial', entries: [entry('allowed'), entry('declined')] }, false)).toBe(4);
    // A renewal still to come keeps the wait going.
    expect(waitEnd({ state: 'partial', entries: [entry('allowed'), entry('renew-needed')] }, false)).toBeUndefined();
    expect(waitEnd({ state: 'granted', entries: [entry('allowed')] }, false)).toBe(0);
    expect(waitEnd({ state: 'partial', entries: [entry('allowed'), entry('waiting')] }, false)).toBeUndefined();
    expect(waitEnd({ state: 'partial', entries: [entry('allowed'), entry('waiting')] }, true)).toBe(4);
    expect(waitEnd({ state: 'open', entries: [entry('waiting')] }, true)).toBe(8);
    expect(waitEnd({ state: 'expired', entries: [entry('waiting')] }, false)).toBe(6);
    expect(waitEnd({ state: 'withdrawn', entries: [entry('waiting')] }, false)).toBe(7);
  });

  it('a set withdrawn while the caller waits ends the wait with 7', async () => {
    await startTarget();
    const withdrawn = timing(async () => {
      const id = readAllowSets(b).sets[0]?.id as string;
      await cli(a, ['batch-allow', 'laptop', '--withdraw', id, '--address', address, '--no-wake'], undefined, { allowLoopbackPeers: true });
    });
    const r = await send(['--wait', '60s'], manifestFile({ v: 1, name: 'x', entries: [{ id: 'a', text: 'flow status' }] }), withdrawn.io);
    expect(r.code).toBe(7);
    expect(r.err).toMatch(/withdrawn/);
  });

  it('refuses a wait outside 10s to 60m with the range', async () => {
    const r = await send(['--wait', '5s']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/10 s to 60 min|10s/);
  });
});
