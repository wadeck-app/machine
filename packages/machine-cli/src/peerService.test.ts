import { randomBytes } from 'node:crypto';
import {
  applyPolicy,
  generateSigningKeyPair,
  keyId,
  newRequest,
  signPolicy,
  signRequest,
  type Json,
  type PolicyBody,
  type PolicyEntry,
} from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { runCommand, type RunOptions, type RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_RUNS_PER_PEER_PER_MINUTE, runOnPeer, startPeerListener, type PeerServiceDeps } from './peerService.js';

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const C = '8d6e2f30-4b5c-4d7e-9f80-bcdef0123456';
const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

class MemoryUsage {
  readonly counts = new Map<string, number>();
  count(key: string): number {
    return this.counts.get(key) ?? 0;
  }
  record(key: string): void {
    this.counts.set(key, this.count(key) + 1);
  }
}

class MemoryAudit {
  readonly entries: Array<Record<string, Json>> = [];
  write(entry: Record<string, Json>): void {
    this.entries.push(entry);
  }
  events(): string[] {
    return this.entries.map((e) => String(e.event));
  }
}

function okResult(stdout = 'out'): RunResult {
  return { exitCode: 0, stdout, stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 };
}

interface World {
  a: ReturnType<typeof generateSigningKeyPair>;
  b: ReturnType<typeof generateSigningKeyPair>;
  secret: Buffer;
  usage: MemoryUsage;
  audit: MemoryAudit;
  runs: RunOptions[];
  port: number;
  setPolicy: (entries: PolicyEntry[], peerEntries?: Record<string, PolicyEntry[]>) => void;
  connect: (secret?: Buffer) => ReturnType<typeof connectToPeer>;
  c: ReturnType<typeof generateSigningKeyPair>;
  connectAsC: () => ReturnType<typeof connectToPeer>;
  now: { value: number };
  /** Remote commands being executed right now (the daemon asks it before it restarts for an update). */
  running: () => number;
}

async function world(over: { run?: (o: RunOptions) => Promise<RunResult>; realRun?: boolean; maxConcurrent?: number; noPolicy?: boolean; onProblem?: (m: string) => void; maxRefusalsPerSession?: number; platform?: 'windows' | 'posix' } = {}): Promise<World> {
  const admin = generateSigningKeyPair();
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  // A second registered peer (uuid C): the per-peer limits must never mix two peers.
  const c = generateSigningKeyPair();
  const secret = randomBytes(32);
  const usage = new MemoryUsage();
  const audit = new MemoryAudit();
  const runs: RunOptions[] = [];
  const now = { value: 1_800_000_000 };
  let policy: PolicyBody | undefined;
  const setPolicy = (entries: PolicyEntry[], peerEntries: Record<string, PolicyEntry[]> = {}) => {
    const body: PolicyBody = {
      // Version 2 only when a typed entry exists, like `nextPolicyBody`.
      v: [entries, ...Object.values(peerEntries)].some((list) => list.some((e) => e.template !== undefined)) ? 2 : 1,
      target: B,
      version: (policy?.version ?? 0) + 1,
      baseVersion: policy?.version ?? 0,
      adminKeyId: keyId(admin.publicKey),
      issuedAt: now.value,
      notBefore: now.value - 10,
      notAfter: now.value + 1000,
      defaults: entries,
      peers: peerEntries,
    };
    const applied = applyPolicy({ version: policy?.version ?? 0, highestSeen: policy?.version ?? 0 }, signPolicy(body, admin.privateKeyPkcs8), {
      adminPublicKey: admin.publicKey,
      now: now.value,
      targetUuid: B,
    });
    if (!applied.ok) {
      throw new Error(applied.message);
    }
    policy = applied.body;
  };
  if (!over.noPolicy) {
    setPolicy([{ shell: SHELL, command: 'echo hello' }]);
  }

  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: {
      lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : key === c.publicKey ? { peerId: C, name: 'c', pairSecret: secret } : undefined),
    },
    policy: () => policy,
    usage,
    audit,
    now: () => now.value,
    run: async (o) => {
      runs.push(o);
      if (over.realRun) {
        return runCommand(o);
      }
      return over.run ? over.run(o) : okResult();
    },
    ...(over.maxConcurrent !== undefined ? { maxConcurrent: over.maxConcurrent } : {}),
    ...(over.onProblem ? { onProblem: over.onProblem } : {}),
    ...(over.maxRefusalsPerSession !== undefined ? { maxRefusalsPerSession: over.maxRefusalsPerSession } : {}),
    ...(over.platform !== undefined ? { platform: over.platform } : {}),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  return {
    a,
    b,
    secret,
    usage,
    audit,
    runs,
    port: listener.port,
    setPolicy,
    now,
    running: () => listener.running(),
    connect: (s = secret) => connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: s }),
    c,
    connectAsC: () => connectToPeer({ identity: c, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret }),
  };
}

async function ask(w: World, command: string, shell: string = SHELL, session?: Awaited<ReturnType<World['connect']>>) {
  const s = session ?? (await w.connect());
  if (!session) {
    closers.push(() => s.close());
  }
  return runOnPeer(s, { identity: w.a, source: A, target: B, shell: shell as 'cmd', command, now: w.now.value });
}

describe('peer service', () => {
  it('runs an allowed command and returns its output, auditing acceptance and completion', async () => {
    const w = await world();
    const answer = await ask(w, 'echo hello');
    expect(answer).toMatchObject({ type: 'result', exitCode: 0, stdout: 'out' });
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]).toMatchObject({ shell: SHELL, command: 'echo hello' });
    expect(w.audit.events()).toEqual(['accepted', 'completed']);
    expect(w.audit.entries[0]).toMatchObject({ source: A, command: 'echo hello' });
  });

  it('runs the real shell end to end: signed request, pinned TLS channel, policy, then the actual command', async () => {
    const w = await world({ realRun: true });
    const answer = await ask(w, 'echo hello');
    expect(answer).toMatchObject({ type: 'result', exitCode: 0 });
    expect((answer as { stdout: string }).stdout.trim()).toBe('hello');
  });

  it('refuses a command that is not in the policy, runs nothing and audits the refusal', async () => {
    const w = await world();
    const answer = await ask(w, 'echo hello && echo more');
    expect(answer).toMatchObject({ type: 'refused', reason: 'not-listed' });
    expect(w.runs).toHaveLength(0);
    expect(w.audit.events()).toEqual(['refused']);
    expect(w.audit.entries[0]).toMatchObject({ reason: 'not-listed' });
  });

  it('refuses everything, with the fix, when no policy is installed', async () => {
    const w = await world({ noPolicy: true });
    const answer = await ask(w, 'echo hello');
    expect(answer).toMatchObject({ type: 'refused', reason: 'no-policy' });
    expect((answer as { message: string }).message).toMatch(/admin/);
    expect(w.runs).toHaveLength(0);
  });

  it('records the shell and the command of a request refused for lack of a policy, so that `machine requests` can list it', async () => {
    const w = await world({ noPolicy: true });
    await ask(w, 'echo hello');
    expect(w.audit.entries[0]).toMatchObject({ event: 'refused', reason: 'no-policy', source: A, shell: expect.any(String), command: 'echo hello' });
  });

  it('names the shell that works when the same command is listed under another one (the name of THIS machine, the shells in the answer, not in the audit)', async () => {
    const w = await world();
    const other = SHELL === 'cmd' ? 'sh' : 'cmd';
    w.setPolicy([{ shell: other, command: 'ls' }, { shell: other, command: 'uptime' }]);
    const answer = (await ask(w, 'ls')) as { type: string; reason: string; message: string; allowedShells?: string[] };
    expect(answer).toMatchObject({ type: 'refused', reason: 'not-listed', allowedShells: [other] });
    expect(answer.message).toBe(`"ls" is allowed with shell ${other}, not with ${SHELL}: run machine run b --shell ${other} -- ls (or: machine peer connect b --shell ${other} to make it the default)`);
    // Only what the caller sent comes back: another entry of the list is never named.
    expect(answer.message).not.toContain('uptime');
    expect(w.audit.entries[0]).toMatchObject({ event: 'refused', reason: 'not-listed', shell: SHELL, command: 'ls' });
    expect(w.audit.entries[0]).not.toHaveProperty('allowedShells');
  });

  it('records the shell and the exact command of a request refused as not listed (the input of `machine requests`)', async () => {
    const w = await world();
    await ask(w, 'echo hello && echo more');
    expect(w.audit.entries[0]).toMatchObject({ event: 'refused', reason: 'not-listed', source: A, shell: expect.any(String), command: 'echo hello && echo more' });
  });

  it('the command runs with the calling machine in MACHINE_CALLER and MACHINE_CALLER_ID, from the authenticated session', async () => {
    const w = await world();
    await ask(w, 'echo hello');
    expect(w.runs[0]?.env).toMatchObject({ MACHINE_CALLER_ID: A, MACHINE_CALLER: expect.any(String) });
  });

  it('a message of an unknown type is refused and the log names the type, so Activity can say what the other machine sent', async () => {
    const w = await world();
    const session = await w.connect();
    closers.push(() => session.close());
    session.send({ type: 'future-thing' });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'unknown-message' });
    expect(w.audit.entries.at(-1)).toMatchObject({ event: 'refused', reason: 'unknown-message', source: A, detail: 'message type "future-thing"' });
  });

  it('refuses a replayed request and runs the command once', async () => {
    const w = await world();
    const session = await w.connect();
    closers.push(() => session.close());
    const signed = signRequest(newRequest({ source: A, target: B, shell: SHELL as 'cmd', command: 'echo hello', now: w.now.value }), w.a.privateKeyPkcs8);
    session.send({ type: 'run', request: signed });
    expect(await session.next()).toMatchObject({ type: 'result' });
    session.send({ type: 'run', request: signed });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'replay' });
    expect(w.runs).toHaveLength(1);
  });

  it('refuses a request that claims another source than the authenticated peer', async () => {
    const w = await world();
    const session = await w.connect();
    closers.push(() => session.close());
    const signed = signRequest(newRequest({ source: C, target: B, shell: SHELL as 'cmd', command: 'echo hello', now: w.now.value }), w.a.privateKeyPkcs8);
    session.send({ type: 'run', request: signed });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'source-mismatch' });
    expect(w.runs).toHaveLength(0);
  });

  it('refuses an expired request', async () => {
    const w = await world();
    const session = await w.connect();
    closers.push(() => session.close());
    const signed = signRequest(newRequest({ source: A, target: B, shell: SHELL as 'cmd', command: 'echo hello', now: w.now.value - 500 }), w.a.privateKeyPkcs8);
    session.send({ type: 'run', request: signed });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'expired' });
  });

  it('refuses a request addressed to another machine', async () => {
    const w = await world();
    const session = await w.connect();
    closers.push(() => session.close());
    const signed = signRequest(newRequest({ source: A, target: C, shell: SHELL as 'cmd', command: 'echo hello', now: w.now.value }), w.a.privateKeyPkcs8);
    session.send({ type: 'run', request: signed });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'wrong-target' });
  });

  it('enforces maxCalls across requests and records a call only when accepted', async () => {
    const w = await world();
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo hello', limits: { maxCalls: 2 } }]);
    expect(await ask(w, 'echo hello')).toMatchObject({ type: 'result' });
    expect(await ask(w, 'echo hello')).toMatchObject({ type: 'result' });
    expect(await ask(w, 'echo hello')).toMatchObject({ type: 'refused', reason: 'exhausted' });
    expect(await ask(w, 'echo nope')).toMatchObject({ type: 'refused', reason: 'not-listed' });
    expect([...w.usage.counts.values()]).toEqual([2]);
  });

  it('uses the peer-specific list instead of the default when there is one', async () => {
    const w = await world();
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo hello' }], { [A]: [{ shell: SHELL as 'cmd', command: 'echo only-for-a' }] });
    expect(await ask(w, 'echo hello')).toMatchObject({ type: 'refused', reason: 'not-listed' });
    expect(await ask(w, 'echo only-for-a')).toMatchObject({ type: 'result' });
  });

  it('answers an unknown message type with a refusal and keeps the session usable', async () => {
    const w = await world();
    const session = await w.connect();
    closers.push(() => session.close());
    session.send({ type: 'shutdown-everything' });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'unknown-message' });
    expect(await ask(w, 'echo hello', SHELL, session)).toMatchObject({ type: 'result' });
  });

  it('answers a malformed request with a refusal, not a crash', async () => {
    const w = await world();
    const session = await w.connect();
    closers.push(() => session.close());
    session.send({ type: 'run', request: { body: 'nope', signature: 5 } });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'malformed' });
  });

  it('refuses a second command while the global concurrency limit is reached', async () => {
    let release: (r: RunResult) => void = () => undefined;
    const w = await world({ maxConcurrent: 1, run: () => new Promise<RunResult>((resolve) => (release = resolve)) });
    w.setPolicy([
      { shell: SHELL as 'cmd', command: 'echo hello' },
      { shell: SHELL as 'cmd', command: 'echo second' },
    ]);
    const s1 = await w.connect();
    const s2 = await w.connect();
    closers.push(() => s1.close(), () => s2.close());
    const first = ask(w, 'echo hello', SHELL, s1);
    await new Promise((r) => setTimeout(r, 200));
    expect(await ask(w, 'echo second', SHELL, s2)).toMatchObject({ type: 'refused', reason: 'busy' });
    release(okResult());
    expect(await first).toMatchObject({ type: 'result' });
  });

  it('counts the remote commands being executed, 0 again once they end', async () => {
    let release: (r: RunResult) => void = () => undefined;
    const w = await world({ run: () => new Promise<RunResult>((resolve) => (release = resolve)) });
    expect(w.running()).toBe(0);
    const first = ask(w, 'echo hello');
    await new Promise((r) => setTimeout(r, 200));
    expect(w.running()).toBe(1);
    release(okResult());
    await first;
    expect(w.running()).toBe(0);
  });

  it('reports a launch failure as a refusal with the cause, and audits it', async () => {
    const w = await world({
      run: async () => {
        throw new Error('cannot start shell "ps" (spawn pwsh ENOENT)');
      },
    });
    const answer = await ask(w, 'echo hello');
    expect(answer).toMatchObject({ type: 'refused', reason: 'cannot-run' });
    expect((answer as { message: string }).message).toMatch(/pwsh/);
    expect(w.audit.events()).toEqual(['accepted', 'failed']);
  });

  it('does not let a peer with a wrong pair secret reach the policy at all', async () => {
    const w = await world();
    await expect(w.connect(randomBytes(32))).rejects.toThrow(/pair secret/);
    expect(w.audit.events()).toEqual([]);
    expect(w.runs).toHaveLength(0);
  });
});

describe('peer service resilience', () => {
  it('survives a store that throws: answers internal-error, runs nothing, keeps serving', async () => {
    const w = await world();
    let fail = true;
    const original = w.usage.record.bind(w.usage);
    w.usage.record = (key: string) => {
      if (fail) {
        fail = false;
        throw new Error('disk full');
      }
      original(key);
    };
    const session = await w.connect();
    closers.push(() => session.close());
    expect(await ask(w, 'echo hello', SHELL, session)).toMatchObject({ type: 'refused', reason: 'internal-error' });
    expect(w.runs).toHaveLength(0);
    expect(await ask(w, 'echo hello', SHELL, session)).toMatchObject({ type: 'result' });
  });

  it('does not run a command it cannot audit (no audit, no execution)', async () => {
    const w = await world();
    const original = w.audit.write.bind(w.audit);
    w.audit.write = (entry) => {
      if (entry.event === 'accepted') {
        throw new Error('audit disk unavailable');
      }
      original(entry);
    };
    const answer = await ask(w, 'echo hello');
    expect(answer).toMatchObject({ type: 'refused', reason: 'audit-unavailable' });
    expect(w.runs).toHaveLength(0);
    expect([...w.usage.counts.values()]).toEqual([]);
  });

  it('still returns the result of a command that ran when the completion audit fails, and reports the problem', async () => {
    const problems: string[] = [];
    const w = await world({ onProblem: (m) => problems.push(m) });
    const original = w.audit.write.bind(w.audit);
    w.audit.write = (entry) => {
      if (entry.event === 'completed') {
        throw new Error('audit disk unavailable');
      }
      original(entry);
    };
    expect(await ask(w, 'echo hello')).toMatchObject({ type: 'result', exitCode: 0 });
    expect(problems.join('\n')).toMatch(/completion.*audit disk unavailable/);
  });

  it('refuses a request issued before this daemon started, so a restart cannot be used to replay it', async () => {
    const w = await world();
    const session = await w.connect();
    closers.push(() => session.close());
    const signed = signRequest(newRequest({ source: A, target: B, shell: SHELL as 'cmd', command: 'echo hello', now: w.now.value - 5 }), w.a.privateKeyPkcs8);
    session.send({ type: 'run', request: signed });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'predates-start' });
    expect(w.runs).toHaveLength(0);
  });

  it('closes a session that keeps getting refused, and audits it', async () => {
    const w = await world({ maxRefusalsPerSession: 2 });
    const session = await w.connect();
    closers.push(() => session.close());
    for (let i = 0; i < 3; i++) expect(await ask(w, `echo nope ${i}`, SHELL, session)).toMatchObject({ type: 'refused', reason: 'not-listed' });
    await expect(session.next()).rejects.toThrow();
    expect(w.audit.events()).toContain('session-closed');
  });

  describe('run rate limit (per peer, rolling minute)', () => {
    const sendRun = async (w: World, session: Awaited<ReturnType<World['connect']>>, source: string, identity: ReturnType<typeof generateSigningKeyPair>) =>
      runOnPeer(session, { identity, source, target: B, shell: SHELL as 'cmd', command: 'echo hello', now: w.now.value });

    it('changes nothing up to the limit: every request is served', async () => {
      const w = await world();
      const session = await w.connect();
      closers.push(() => session.close());
      for (let i = 0; i < MAX_RUNS_PER_PEER_PER_MINUTE; i++) {
        expect(await sendRun(w, session, A, w.a)).toMatchObject({ type: 'result', exitCode: 0 });
      }
      expect(w.audit.events()).not.toContain('run-rate-limited');
    });

    it('refuses the request after the limit at once with rate-limited, the limit and the fix, and runs nothing', async () => {
      const w = await world();
      const session = await w.connect();
      closers.push(() => session.close());
      for (let i = 0; i < MAX_RUNS_PER_PEER_PER_MINUTE; i++) await sendRun(w, session, A, w.a);
      const runsBefore = w.runs.length;
      const answer = (await sendRun(w, session, A, w.a)) as { type: string; reason: string; message: string };
      expect(answer).toMatchObject({ type: 'refused', reason: 'rate-limited' });
      expect(answer.message).toMatch(new RegExp(`${MAX_RUNS_PER_PEER_PER_MINUTE} run requests per minute`));
      expect(answer.message).toMatch(/wait a minute/);
      expect(w.runs).toHaveLength(runsBefore);
    });

    it('does not affect another peer, and counts the refused requests of a peer too', async () => {
      const w = await world();
      const session = await w.connect();
      closers.push(() => session.close());
      // Refused requests (not listed) count like accepted ones.
      for (let i = 0; i < 11; i++) {
        expect(await ask(w, `echo nope ${i}`, SHELL, session)).toMatchObject({ reason: 'not-listed' });
      }
      for (let i = 11; i < MAX_RUNS_PER_PEER_PER_MINUTE; i++) await sendRun(w, session, A, w.a);
      expect(await sendRun(w, session, A, w.a)).toMatchObject({ type: 'refused', reason: 'rate-limited' });
      const other = await w.connectAsC();
      closers.push(() => other.close());
      expect(await sendRun(w, other, C, w.c)).toMatchObject({ type: 'result', exitCode: 0 });
    });

    it('slides: a request is served again once the oldest ones are more than a minute old', async () => {
      const w = await world();
      const session = await w.connect();
      closers.push(() => session.close());
      for (let i = 0; i < MAX_RUNS_PER_PEER_PER_MINUTE; i++) await sendRun(w, session, A, w.a);
      expect(await sendRun(w, session, A, w.a)).toMatchObject({ reason: 'rate-limited' });
      w.now.value += 59;
      expect(await sendRun(w, session, A, w.a)).toMatchObject({ reason: 'rate-limited' });
      w.now.value += 2;
      expect(await sendRun(w, session, A, w.a)).toMatchObject({ type: 'result', exitCode: 0 });
    });

    it('audits the excess once per peer per minute, not once per refused request, and again in the next minute', async () => {
      const w = await world();
      const session = await w.connect();
      closers.push(() => session.close());
      for (let i = 0; i < MAX_RUNS_PER_PEER_PER_MINUTE; i++) await sendRun(w, session, A, w.a);
      for (let i = 0; i < 5; i++) await sendRun(w, session, A, w.a);
      const lines = w.audit.entries.filter((e) => e['event'] === 'run-rate-limited');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ source: A, limit: MAX_RUNS_PER_PEER_PER_MINUTE });
      // No per-request `refused` line for the dropped requests.
      expect(w.audit.entries.filter((e) => e['event'] === 'refused' && e['reason'] === 'rate-limited')).toHaveLength(0);
      w.now.value += 61;
      for (let i = 0; i < MAX_RUNS_PER_PEER_PER_MINUTE; i++) await sendRun(w, session, A, w.a);
      await sendRun(w, session, A, w.a);
      expect(w.audit.entries.filter((e) => e['event'] === 'run-rate-limited')).toHaveLength(2);
    });
  });

  it('gives up waiting for an answer after the client deadline, with an actionable message', async () => {
    const hanging = { peerPublicKey: 'k', peerId: 'p', send: () => undefined, next: () => new Promise<unknown>(() => undefined), close: () => undefined };
    const w = await world();
    await expect(runOnPeer(hanging, { identity: w.a, source: A, target: B, shell: SHELL as 'cmd', command: 'echo hello', now: w.now.value, timeoutMs: 50 })).rejects.toThrow(/no answer.*50 ms.*peer/s);
  });
});

describe('peer service: typed entries (typed-parameters.md)', () => {
  const T = `orch logs <job:name> --tail <n:int(1,500)>`;
  const typedEntry = (template: string, limits?: PolicyEntry['limits']): PolicyEntry => ({ shell: SHELL as 'cmd', template, ...(limits ? { limits } : {}) });

  it('runs a command whose values pass their types, and the audit entry names the matching template', async () => {
    const w = await world();
    w.setPolicy([typedEntry(T)]);
    const answer = await ask(w, 'orch logs build --tail 50');
    expect(answer).toMatchObject({ type: 'result', exitCode: 0 });
    expect(w.runs[0]).toMatchObject({ command: 'orch logs build --tail 50' });
    expect(w.audit.entries[0]).toMatchObject({ event: 'accepted', command: 'orch logs build --tail 50', template: T });
  });

  it('an exact entry adds no template to the audit entry', async () => {
    const w = await world();
    await ask(w, 'echo hello');
    expect(w.audit.entries[0]).not.toHaveProperty('template');
  });

  it('refuses a bad value with the generic wording: nothing of the template, the bound or the label reaches the caller; the audit detail names the rule', async () => {
    const w = await world();
    w.setPolicy([typedEntry(T)]);
    const wrong = await ask(w, 'orch logs build --tail 9999');
    const none = await ask(w, 'zzz logs build --tail 9999');
    expect(wrong).toMatchObject({ type: 'refused', reason: 'not-listed' });
    const wrongText = JSON.stringify(wrong);
    expect(wrongText).not.toMatch(/int\(|1,500|\bjob\b|template|typed|range|token/);
    expect((wrong as { message: string }).message.replace('orch logs build --tail 9999', 'CMD')).toBe((none as { message: string }).message.replace('zzz logs build --tail 9999', 'CMD'));
    expect(Object.keys(wrong).sort()).toEqual(Object.keys(none).sort());
    const logged = w.audit.entries[0] as Record<string, Json>;
    expect(logged).toMatchObject({ event: 'refused', reason: 'not-listed', command: 'orch logs build --tail 9999' });
    expect(String(logged.detail)).toContain(T);
    expect(String(logged.detail)).toMatch(/token 5.*range/);
    expect(String(logged.detail)).not.toContain('9999');
    expect(w.audit.entries[1]).not.toHaveProperty('detail');
    expect(w.runs).toHaveLength(0);
  });

  it('refuses the hostile values of a typed entry without running anything', async () => {
    const w = await world();
    w.setPolicy([typedEntry(T)]);
    const session = await w.connect();
    closers.push(() => session.close());
    for (const value of ['--tail', '1;id', '$(id)', '1 2', '-1', '01', '0x10', '5\u0661']) {
      const answer = await ask(w, `orch logs build --tail ${value}`, SHELL, session);
      expect(answer, value).toMatchObject({ type: 'refused' });
    }
    expect(await ask(w, 'orch logs a;id --tail 5', SHELL, session)).toMatchObject({ type: 'refused' });
    expect(w.runs).toHaveLength(0);
  });

  it('the usage is recorded BEFORE the command is launched', async () => {
    let countedAtLaunch = -1;
    let w!: World;
    w = await world({
      run: async () => {
        countedAtLaunch = [...w.usage.counts.values()].reduce((x, y) => x + y, 0);
        return okResult();
      },
    });
    w.setPolicy([{ shell: SHELL as 'cmd', command: 'echo hello', limits: { maxCalls: 2 } }]);
    await ask(w, 'echo hello');
    expect(countedAtLaunch).toBe(1);
  });

  it('two concurrent requests at maxCalls - 1 cannot both pass: one runs, the other is refused as exhausted', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const w = await world({
      run: async () => {
        await gate;
        return okResult();
      },
    });
    w.setPolicy([typedEntry('orch logs <job:name>', { maxCalls: 1 })]);
    const first = ask(w, 'orch logs one');
    const second = ask(w, 'orch logs two');
    // The refused one answers at once; the accepted one waits at the gate.
    const settled = await Promise.race([first.then((r) => ({ which: 'first', r })), second.then((r) => ({ which: 'second', r }))]);
    expect(settled.r).toMatchObject({ type: 'refused', reason: 'exhausted' });
    release();
    const results = await Promise.all([first, second]);
    expect(results.filter((r) => r.type === 'result')).toHaveLength(1);
    expect(w.runs).toHaveLength(1);
  });

  it('an exhausted typed entry does not shadow a later one', async () => {
    const w = await world();
    w.setPolicy([typedEntry('orch logs <job:name>', { maxCalls: 1 }), typedEntry('orch logs <job:name(max=8)>')]);
    expect(await ask(w, 'orch logs abc')).toMatchObject({ type: 'result' });
    expect(await ask(w, 'orch logs abc')).toMatchObject({ type: 'result' });
    expect(w.audit.entries.filter((e) => e.event === 'accepted').map((e) => e.template)).toEqual(['orch logs <job:name>', 'orch logs <job:name(max=8)>']);
  });

  it('the platform of this machine decides the reserved device names', async () => {
    const win = await world({ platform: 'windows' });
    win.setPolicy([typedEntry('type <f:name>')]);
    expect(await ask(win, 'type nul')).toMatchObject({ type: 'refused', reason: 'not-listed' });
    expect(await ask(win, 'type notes')).toMatchObject({ type: 'result' });
    const posix = await world({ platform: 'posix' });
    posix.setPolicy([typedEntry('type <f:name>')]);
    expect(await ask(posix, 'type nul')).toMatchObject({ type: 'result' });
  });
});
