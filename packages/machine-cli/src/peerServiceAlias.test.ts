import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HoldTable, applyPolicy, generateSigningKeyPair, keyId, newRequest, policyBodyVersion, signPolicy, signRequest, type CommandAlias, type DenyEntry, type Json, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { startPeerListener, type PeerAnswer, type PeerServiceDeps } from './peerService.js';

// Command aliases <@name> on the target (command-aliases.md sections 4, 5, 9 items 7 to 9): ONE expansion, the launcher receives only the expanded line,
// the caller never reads the expansion, an unknown alias is refused at once and never held, the audit names both forms.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const SECRET_PATH = '/secret/home/layout/bin';
const ALIASES: CommandAlias[] = [
  { name: 'say', text: `echo ${SECRET_PATH}` },
  { name: 'say2', text: 'echo two' },
];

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
const okResult = (): RunResult => ({ exitCode: 0, stdout: 'out', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 });
async function until(what: string, condition: () => boolean): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 3000) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 2));
  }
}
const exact = (command: string): PolicyEntry => ({ shell: SHELL as 'cmd', command });
const typed = (template: string): PolicyEntry => ({ shell: SHELL as 'cmd', template });

async function world() {
  const admin = generateSigningKeyPair();
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const usage = new MemoryUsage();
  const audit: Array<Record<string, Json>> = [];
  const runs: RunOptions[] = [];
  const now = { value: 1_800_000_000 };
  const helds: unknown[] = [];
  const refusedNotices: unknown[] = [];
  const table = new HoldTable();
  let policy: PolicyBody | undefined;
  const setPolicy = (defaults: PolicyEntry[], aliases: CommandAlias[] | undefined = ALIASES, deny: DenyEntry[] = []) => {
    const body: PolicyBody = {
      v: policyBodyVersion([defaults], deny, aliases),
      target: B,
      version: (policy?.version ?? 0) + 1,
      baseVersion: policy?.version ?? 0,
      adminKeyId: keyId(admin.publicKey),
      issuedAt: now.value,
      notBefore: now.value - 10,
      notAfter: now.value + 100_000,
      defaults,
      peers: {},
      ...(deny.length > 0 ? { deny } : {}),
      ...(aliases === undefined ? {} : { aliases }),
    };
    const applied = applyPolicy({ version: policy?.version ?? 0, highestSeen: policy?.version ?? 0 }, signPolicy(body, admin.privateKeyPkcs8), { adminPublicKey: admin.publicKey, now: now.value, targetUuid: B });
    if (!applied.ok) {
      throw new Error(applied.message);
    }
    policy = applied.body;
  };
  setPolicy([exact('<@say> listed'), typed('<@say2> show <w:name>'), exact('echo plain')]);
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: { lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => policy,
    usage,
    audit: { write: (e) => void audit.push(e) },
    now: () => now.value,
    run: async (o) => {
      runs.push(o);
      return okResult();
    },
    notifier: { held: (n) => void helds.push(n), refused: (n) => void refusedNotices.push(n), ended: () => undefined, whenIdle: async () => undefined, close: () => undefined },
    onProblem: () => undefined,
    holds: { table, pollMs: 3, onEnded: () => undefined },
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const connect = async (): Promise<PeerSession> => {
    const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  };
  const send = (session: PeerSession, command: string, waitSeconds?: number): string => {
    const body = newRequest({ source: A, target: B, shell: SHELL as 'cmd', command, now: now.value });
    session.send({ type: 'run', request: signRequest(body, a.privateKeyPkcs8), ...(waitSeconds !== undefined ? { waitSeconds } : {}) });
    return body.id;
  };
  return { audit, runs, table, setPolicy, connect, send, usage, helds, refusedNotices };
}
const answerOf = async (session: PeerSession): Promise<PeerAnswer> => (await session.next()) as PeerAnswer;

describe('a request that uses a command alias', () => {
  it('runs the EXPANDED line, never the text as sent, and the audit line names both forms and the alias', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, '<@say> listed');
    expect(await answerOf(s)).toMatchObject({ type: 'result', id });
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]?.command).toBe(`echo ${SECRET_PATH} listed`);
    expect(w.audit.find((e) => e.event === 'accepted')).toMatchObject({ command: '<@say> listed', expanded: `echo ${SECRET_PATH} listed`, aliases: ['say'] });
  });

  it('a spelled-out request that equals the expansion matches the alias entry and runs the same string; its audit line has no alias fields', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, `echo ${SECRET_PATH} listed`);
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.runs[0]?.command).toBe(`echo ${SECRET_PATH} listed`);
    const line = w.audit.find((e) => e.event === 'accepted') as Record<string, Json>;
    expect('expanded' in line).toBe(false);
    expect('aliases' in line).toBe(false);
  });

  it('a request without any alias is untouched: the same command, the same audit line (no new field)', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo plain');
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.runs[0]?.command).toBe('echo plain');
    const line = w.audit.find((e) => e.event === 'accepted') as Record<string, Json>;
    expect('expanded' in line).toBe(false);
  });

  it('a typed entry in alias form checks the value and runs the expansion', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, '<@say2> show abc');
    expect(await answerOf(s)).toMatchObject({ type: 'result' });
    expect(w.runs[0]?.command).toBe('echo two show abc');
    w.send(s, '<@say2> show a;b');
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'not-listed' });
    expect(w.runs).toHaveLength(1);
  });

  it('the call counter is the one of the entry as signed (alias form) and counts once', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, '<@say> listed');
    await answerOf(s);
    expect([...w.usage.counts.values()]).toEqual([1]);
  });
});

describe('refusals', () => {
  it('an unknown alias is refused at once with the fix, NEVER held, no notice, nothing runs', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, '<@nope> listed', 600);
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', id, reason: 'unknown-alias' });
    expect((answer as { message: string }).message).toContain('machine admin cmd-alias set b nope');
    expect(w.table.list()).toHaveLength(0);
    expect(w.helds).toHaveLength(0);
    expect(w.refusedNotices).toHaveLength(0);
    expect(w.runs).toHaveLength(0);
    expect(w.audit.find((e) => e.event === 'refused')).toMatchObject({ reason: 'unknown-alias', command: '<@nope> listed', detail: expect.stringContaining('<@nope>') });
  });

  it('a glued <@ is refused as invalid-alias, not held', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, 'echo a<@say>', 600);
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'invalid-alias' });
    expect(w.table.list()).toHaveLength(0);
  });

  it('a defined alias with no entry is the ordinary not-listed: the caller reads the text it sent and never the expansion', async () => {
    const w = await world();
    const s = await w.connect();
    w.send(s, '<@say> other');
    const answer = await answerOf(s);
    expect(answer).toMatchObject({ type: 'refused', reason: 'not-listed' });
    const message = (answer as { message: string }).message;
    expect(message).toContain('<@say> other');
    expect(message).not.toContain(SECRET_PATH);
    expect(w.runs).toHaveLength(0);
  });

  it('no refusal frame of the caller carries the expansion (not-listed, deny-listed, unknown, invalid)', async () => {
    const w = await world();
    w.setPolicy([exact('echo plain')], ALIASES, [{ shell: SHELL as 'cmd', command: '<@say> blocked' }]);
    const s = await w.connect();
    for (const command of ['<@say> other', '<@say> blocked', '<@nope> x', 'a<@say>']) {
      w.send(s, command);
      expect(JSON.stringify(await answerOf(s))).not.toContain(SECRET_PATH);
    }
  });

  it('the deny list works on the expansion: a request spelled out is blocked by a deny entry in alias form', async () => {
    const w = await world();
    w.setPolicy([exact('echo plain'), exact(`echo ${SECRET_PATH} blocked`)], ALIASES, [{ shell: SHELL as 'cmd', command: '<@say> blocked' }]);
    const s = await w.connect();
    w.send(s, `echo ${SECRET_PATH} blocked`);
    expect(await answerOf(s)).toMatchObject({ type: 'refused', reason: 'deny-listed' });
    expect(w.runs).toHaveLength(0);
  });
});

describe('a held alias request', () => {
  it('is held with the text as sent; when the admin allows the alias entry it runs the EXPANDED line (the hold re-check goes through the same gate)', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, '<@say> later', 600);
    await until('the hold', () => w.table.list().length === 1);
    expect(w.table.list()[0]).toMatchObject({ command: '<@say> later' });
    w.setPolicy([exact('<@say> later')]);
    expect(await answerOf(s)).toMatchObject({ type: 'result', id });
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]?.command).toBe(`echo ${SECRET_PATH} later`);
  });

  it('an alias removed while the request is held ends the hold with unknown-alias (nothing runs)', async () => {
    const w = await world();
    const s = await w.connect();
    const id = w.send(s, '<@say> later', 600);
    await until('the hold', () => w.table.list().length === 1);
    w.setPolicy([exact('echo plain')], [{ name: 'other', text: 'echo x' }]);
    const answer = (await answerOf(s)) as { message: string };
    expect(answer).toMatchObject({ type: 'refused', id, reason: 'unknown-alias' });
    expect(answer.message).toContain('machine admin cmd-alias set b say');
    // the hold DID exist: "Nothing was held" would be false, and the sentence says what happened
    expect(answer.message).not.toMatch(/Nothing was held/);
    expect(answer.message).toMatch(/was held .*removed/i);
    expect(w.runs).toHaveLength(0);
  });
});

describe('the gate: nothing but the decision reaches the launcher (T-141)', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'peerService.ts'), 'utf8');

  it('the launcher call receives decision.command and never body.command', () => {
    const at = source.indexOf('(deps.run ?? runCommand)(');
    expect(at).toBeGreaterThan(0);
    const call = source.slice(at, source.indexOf('onStarted', at));
    expect(call).toContain('command: decision.command');
    expect(call).not.toContain('body.command');
  });

  it('exactly one place hands a command to a launcher', () => {
    expect(source.match(/deps\.run \?\? runCommand/g)).toHaveLength(1);
    expect(source.match(/runCommand\(/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
