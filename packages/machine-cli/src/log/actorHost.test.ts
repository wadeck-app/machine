import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActorDeliveryLine, ActorMessage, ActorQueueState } from '@wadeck-app/machine-core';
import { ActorHost, type ActorHostDeps, type ActorSettings } from './actorHost.js';
import { actorFile, writeActorState } from './actorStore.js';

// The test actor: the command of a message says how it behaves. It records each line with the state file as it was on disk when the line arrived.
const CHILD = `
const fs = require('node:fs');
const path = require('node:path');
const dir = __dirname;
const stateFile = process.argv[2];
const note = (entry) => fs.appendFileSync(path.join(dir, 'seen.jsonl'), JSON.stringify(entry) + '\\n');
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
note({ start: process.pid });
let rest = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  const parts = (rest + chunk).split('\\n');
  rest = parts.pop();
  for (const text of parts) handle(JSON.parse(text));
});
process.stdin.on('end', () => note({ end: process.pid }));
function handle(line) {
  note({ pid: process.pid, line, state: JSON.parse(fs.readFileSync(stateFile, 'utf8')) });
  const done = (result, reason) => say({ v: 1, done: line.id, result, reason });
  const [verb] = line.command.split(' ');
  if (verb === 'ok') { say({ v: 1, claim: line.id }); process.stderr.write('working on ' + line.id + '\\n'); done('applied'); }
  else if (verb === 'fail-once') { line.redelivery ? done('applied') : done('failed', 'boom'); }
  else if (verb === 'unavailable-once') { const m = path.join(dir, 'once'); if (fs.existsSync(m)) done('applied'); else { fs.writeFileSync(m, ''); done('unavailable', 'closed'); } }
  else if (verb === 'crash-once') { line.redelivery ? done('applied') : process.exit(3); }
  else if (verb === 'hang') { setInterval(() => {}, 1000); }
  else if (verb === 'garbage') { process.stdout.write('hello\\n'); setInterval(() => {}, 1000); }
  else if (verb === 'long') { process.stdout.write('x'.repeat(5000)); setInterval(() => {}, 1000); }
  else if (verb === 'linger') { done('applied'); setInterval(() => {}, 1000); }
}
`;

interface Seen {
  start?: number;
  end?: number;
  pid?: number;
  line?: ActorDeliveryLine;
  state?: ActorQueueState;
}

const SETTINGS: ActorSettings = { maxAttempts: 2, deadlineMs: 30_000, maxLineBytes: 1000, exitGraceMs: 2000 };

let dir: string;
let logs: string[];
let removed: string[];
let hosts: ActorHost[];

const seen = (): Seen[] => {
  const file = join(dir, 'seen.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Seen) : [];
};
const lines = (): ActorDeliveryLine[] => seen().flatMap((s) => (s.line ? [s.line] : []));
const pids = (): number[] => seen().flatMap((s) => (s.start === undefined ? [] : [s.start]));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let index = 0;
const message = (id: string, command: string): ActorMessage => ({ id, index: ++index, command, at: 1, author: 'u', catchup: false });

function host(over: Partial<ActorHostDeps> = {}, settings: Partial<ActorSettings> = {}): ActorHost {
  const h = new ActorHost({
    configDir: dir,
    definition: (actor) => [process.execPath, join(dir, 'actor.cjs'), actorFile(dir, actor)],
    gate: () => ({ ok: true }),
    settings: () => ({ ...SETTINGS, ...settings }),
    log: (l) => logs.push(l),
    onStep: (_actor, step) => {
      if (step.removed) {
        removed.push(`${step.removed.id}:${step.removed.result}`);
      }
    },
    ...over,
  });
  hosts.push(h);
  return h;
}

const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 30_000, interval: 25 });
const settled = (h: ActorHost): Promise<void> => until(() => expect(h.status().every((s) => !s.running)).toBe(true));
const head = (h: ActorHost) => h.status('task')[0];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-actorhost-'));
  writeFileSync(join(dir, 'actor.cjs'), CHILD);
  logs = [];
  removed = [];
  hosts = [];
  index = 0;
});
afterEach(async () => {
  for (const h of hosts) await h.stop();
  const left = pids().filter(alive);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  expect(left, 'actor processes left behind').toEqual([]);
});

describe('actor host', () => {
  it('persists "delivering" before the line, delivers in order to one child, then closes stdin', async () => {
    const h = host();
    h.enqueue('task', message('a', 'ok'));
    h.enqueue('task', message('b', 'ok'));
    await until(() => expect(removed).toEqual(['a:applied', 'b:applied']));
    await settled(h);
    expect(lines().map((l) => l.id)).toEqual(['a', 'b']);
    expect(lines()[0]).toEqual({ v: 1, id: 'a', index: 1, actor: 'task', command: 'ok', at: 1, author: 'u', attempt: 1, redelivery: false, catchup: false });
    for (const s of seen().filter((x) => x.line)) {
      expect(s.state?.head.phase).toBe('delivering');
      expect(s.state?.items[0]?.id).toBe(s.line?.id);
    }
    expect(pids()).toHaveLength(1);
    expect(seen().at(-1)).toEqual({ end: pids()[0] });
    expect(head(h)).toMatchObject({ actor: 'task', queued: 0, running: false });
    expect(logs.join('\n')).toContain('working on a');
  });

  it('keeps the child for keepAliveMs', async () => {
    const h = host({}, { keepAliveMs: 30_000 });
    h.enqueue('task', message('a', 'ok'));
    await until(() => expect(removed).toHaveLength(1));
    h.enqueue('task', message('b', 'ok'));
    await until(() => expect(removed).toHaveLength(2));
    expect(pids()).toHaveLength(1);
    expect(head(h)?.running).toBe(true);
  });

  it('ignores a replayed enqueue', async () => {
    const h = host();
    const m = message('a', 'ok');
    h.enqueue('task', m);
    await until(() => expect(removed).toHaveLength(1));
    h.enqueue('task', m);
    await settled(h);
    expect(lines()).toHaveLength(1);
  });

  it('blocks on "failed" until retry, and refuses a retry of another id', async () => {
    const h = host();
    h.enqueue('task', message('a', 'fail-once'));
    await until(() => expect(head(h)?.block).toEqual({ code: 'failed', reason: 'boom' }));
    expect(() => h.retry('task', 'z')).toThrow(/the head is a/);
    h.retry('task', 'a');
    await until(() => expect(removed).toEqual(['a:applied']));
    expect(lines()[1]).toMatchObject({ redelivery: true, attempt: 2 });
  });

  it('skips a blocked head and goes on', async () => {
    const h = host();
    h.enqueue('task', message('a', 'fail-once'));
    h.enqueue('task', message('b', 'ok'));
    await until(() => expect(head(h)?.phase).toBe('blocked'));
    h.skip('task', 'a');
    await until(() => expect(removed).toEqual(['a:skipped', 'b:applied']));
  });

  it('redelivers an "unavailable" head on an event only', async () => {
    const h = host();
    h.enqueue('task', message('a', 'unavailable-once'));
    await until(() => expect(head(h)?.phase).toBe('unavailable'));
    await settled(h);
    expect(lines()).toHaveLength(1);
    h.wake('task');
    await until(() => expect(removed).toEqual(['a:applied']));
  });

  it('redelivers after an exit before "done"', async () => {
    const h = host();
    h.enqueue('task', message('a', 'crash-once'));
    await until(() => expect(removed).toEqual(['a:applied']));
    expect(lines().map((l) => l.redelivery)).toEqual([false, true]);
  });

  it.each([
    ['hang', /deadline of 1500 ms/, { deadlineMs: 1500 }],
    ['garbage', /invalid actor line/, {}],
    ['long', /longer than maxLineBytes 1000/, {}],
  ])('kills a child that misbehaves (%s) and blocks at the bound', async (verb, logged, settings) => {
    const h = host({}, settings);
    h.enqueue('task', message('a', verb));
    await until(() => expect(head(h)?.block?.code).toBe('attempts-exhausted'));
    await settled(h);
    expect(lines()).toHaveLength(2);
    expect(logs.join('\n')).toMatch(logged);
  });

  it('kills a child that does not exit after its stdin is closed', async () => {
    const h = host({}, { deadlineMs: 1500 });
    h.enqueue('task', message('a', 'linger'));
    await until(() => expect(removed).toEqual(['a:applied']));
    await settled(h);
    expect(logs.join('\n')).toContain('did not exit');
  });

  it('blocks when the start command cannot be run', async () => {
    const h = host({ definition: () => [join(dir, 'missing-program')] });
    h.enqueue('task', message('a', 'ok'));
    await until(() => expect(head(h)?.block?.code).toBe('attempts-exhausted'));
    expect(logs.join('\n')).toMatch(/cannot start.*missing-program/s);
  });

  it('blocks on the gate or a missing definition, and delivers on wake once solved', async () => {
    let allowed = false;
    let defined = false;
    const h = host({
      gate: () => (allowed ? { ok: true } : { ok: false, code: 'not-allowed', reason: 'no entry' }),
      definition: (actor) => (defined ? [process.execPath, join(dir, 'actor.cjs'), actorFile(dir, actor)] : undefined),
    });
    h.enqueue('task', message('a', 'ok'));
    expect(head(h)?.block).toEqual({ code: 'not-allowed', reason: 'no entry' });
    allowed = true;
    h.wake();
    expect(head(h)?.block?.code).toBe('actor-undefined');
    defined = true;
    h.wake();
    await until(() => expect(removed).toEqual(['a:applied']));
  });

  it('resumes after a restart: a message left "delivering" is sent again, flagged', async () => {
    mkdirSync(join(dir, 'actors'), { recursive: true });
    writeActorState(dir, { v: 1, actor: 'task', lastIndex: 1, items: [message('a', 'ok')], head: { phase: 'delivering', attempts: 1, interrupted: 0, redelivery: false } });
    const h = host();
    h.start();
    await until(() => expect(removed).toEqual(['a:applied']));
    expect(lines()[0]).toMatchObject({ redelivery: true, attempt: 2 });
  });

  it('stop() kills the child in delivery, and the next host delivers it again', async () => {
    const first = host();
    first.enqueue('task', message('a', 'hang'));
    await until(() => expect(lines()).toHaveLength(1));
    await first.stop();
    expect(pids().filter(alive)).toEqual([]);
    expect(() => first.enqueue('task', message('b', 'ok'))).toThrow(/stopped/);
    const second = host({}, { deadlineMs: 1500 });
    second.start();
    await until(() => expect(head(second)?.block?.code).toBe('attempts-exhausted'));
  });

  it('start() reports a damaged file loudly and still resumes the other actors', async () => {
    mkdirSync(join(dir, 'actors'), { recursive: true });
    writeFileSync(actorFile(dir, 'bad'), '{');
    writeActorState(dir, { v: 1, actor: 'task', lastIndex: 1, items: [message('a', 'ok')], head: { phase: 'queued', attempts: 0, interrupted: 0, redelivery: false } });
    const h = host();
    expect(() => h.start()).toThrow(actorFile(dir, 'bad'));
    await until(() => expect(removed).toEqual(['a:applied']));
    expect(h.status().find((s) => s.actor === 'bad')?.error).toMatch(/corrupt or invalid/);
  });

  it('refuses a setting that is not usable, naming it', () => {
    const h = host({}, { deadlineMs: 0 });
    expect(() => h.enqueue('task', message('a', 'ok'))).toThrow(/deadlineMs/);
  });
});
