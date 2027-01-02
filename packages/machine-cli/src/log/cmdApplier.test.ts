import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PolicyBody, PolicyEntry, Shell } from '@wadeck-app/machine-core';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { BlobStore } from '../blobs/blobStore.js';
import type { AppliedCommand } from '../distributeTypes.js';
import { cmdApplier, type CmdApplierDeps } from './cmdApplier.js';
import type { ApplyFailure } from './logService.js';
import { DEFAULT_LOG_SETTINGS, logSettingsFile, readLogSettings } from './logSettings.js';

// The apply of a replicated alias command (D-LOG-12, tool-applier-contract.md section 1): THIS node expands the alias with its own signed table, matches the line
// against ITS OWN allow list for the PROPOSER, launches it through the launch path of `machine run` and maps the exit code.

const SHELL: Shell = process.platform === 'win32' ? 'cmd' : 'sh';
const SELF = 'self-uuid';
const PROPOSER = 'proposer-uuid';
const ORIGIN = 'origin-uuid';
const entry = (command: string, over: Partial<PolicyEntry> = {}): PolicyEntry => ({ shell: SHELL, command, ...over }) as PolicyEntry;
const policy = (o: { defaults?: PolicyEntry[]; peers?: Record<string, PolicyEntry[]>; aliases?: Array<{ name: string; text: string }>; deny?: PolicyEntry[] } = {}): PolicyBody =>
  ({ v: 5, target: SELF, version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: 0, notBefore: 0, notAfter: 9e9, defaults: o.defaults ?? [], peers: o.peers ?? {}, aliases: o.aliases ?? [{ name: 'tool', text: 'tool-exe' }], ...(o.deny ? { deny: o.deny } : {}) }) as unknown as PolicyBody;
const cmd = (text: string, over: Partial<AppliedCommand> = {}, stdin?: string): AppliedCommand => ({ index: 7, proposalId: 'pid-1', origin: ORIGIN, proposer: PROPOSER, self: SELF, at: 1766620800, catchup: false, topic: 'cmd', args: { text, ...(stdin === undefined ? {} : { stdin }) }, ...over });
const result = (over: Partial<RunResult> = {}): RunResult => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1, ...over });

let dir: string;
let runs: RunOptions[];
let audit: Array<Record<string, unknown>>;
let recorded: string[];
let answer: RunResult;
let current: PolicyBody | undefined;
let idempotent: boolean;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-cmdapplier-'));
  runs = [];
  audit = [];
  recorded = [];
  answer = result();
  current = policy({ peers: { [PROPOSER]: [entry('tool-exe push build.done')] } });
  idempotent = true;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});
const deps = (over: Partial<CmdApplierDeps> = {}): CmdApplierDeps => ({
  configDir: dir,
  self: { uuid: SELF, name: 'laptop' },
  policy: () => current,
  policyMode: () => 'admin',
  usage: { count: () => 0, record: (k) => void recorded.push(k) },
  audit: { write: (e) => void audit.push(e) },
  now: () => 1766620800,
  nameOf: (u) => (u === PROPOSER ? 'desktop' : u),
  isKnownMachine: (u) => u === PROPOSER || u === ORIGIN || u === SELF,
  idempotent: () => idempotent,
  blobs: {
    addRef: () => {
      throw new Error('no command of this suite has attachments');
    },
  },
  actors: {
    enqueue: () => {
      throw new Error('no command of this suite is a message to an actor');
    },
  },
  run: async (o) => {
    runs.push(o);
    return answer;
  },
  ...over,
});
const apply = (c: AppliedCommand, over: Partial<CmdApplierDeps> = {}) => Promise.resolve(cmdApplier(deps(over)).apply(c));

describe('replicated alias command: a command that does not run is audited as refused, with its slot', () => {
  const line = (reason: string, command = '<@tool> push build.done') => ({ ts: '2025-12-25T00:00:00.000Z', event: 'refused', source: PROPOSER, id: 'pid-1', reason, command, via: 'ordered-log', index: 7 });
  const cases: Array<[string, AppliedCommand, Partial<CmdApplierDeps>, Record<string, unknown>]> = [
    ['not allowed', cmd('<@tool> push x'), {}, line('not-listed', '<@tool> push x')],
    ['unknown alias', cmd('<@nope> push'), {}, line('unknown-alias', '<@nope> push')],
    ['no policy', cmd('<@tool> push build.done'), { policy: () => undefined }, line('no-policy')],
    ['unknown proposer', cmd('<@tool> push build.done'), { isKnownMachine: () => false }, line('unknown-proposer')],
    ['input not declared', cmd('<@tool> push build.done', {}, 'body'), {}, line('input-not-allowed')],
  ];
  it.each(cases)('%s', async (_name, c, over, expected) => {
    await expect(apply(c, over)).rejects.toThrow();
    expect(audit).toEqual([{ ...expected, ts: expect.any(String) }]);
    expect(runs).toEqual([]);
  });

  it('a body that is not a command has no command to show', async () => {
    await expect(apply({ ...cmd('x'), args: 7 })).rejects.toThrow(/is not/);
    expect(audit).toEqual([{ ts: expect.any(String), event: 'refused', source: PROPOSER, id: 'pid-1', reason: 'invalid-command', via: 'ordered-log', index: 7 }]);
  });

  it('an audit log that cannot be written is said with the refusal, never swallowed', async () => {
    const write = () => {
      throw new Error('disk full');
    };
    await expect(apply(cmd('<@tool> push x'), { audit: { write } })).rejects.toThrow(/not allowed here.*audit log could not be written \(disk full\).*Fix:/s);
  });
});

describe('replicated alias command: allow check', () => {
  it('expands the alias with this node table, matches the PROPOSER own list, launches the expanded line and gives the context in the environment', async () => {
    const r = await apply(cmd('<@tool> push build.done', { catchup: true }));
    expect(r).toEqual({ kind: 'done', code: 'ok', exit: 0, durationMs: 1 });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ shell: SHELL, command: 'tool-exe push build.done' });
    expect(runs[0]?.stdin).toBeUndefined();
    expect(runs[0]?.extraEnv).toEqual({
      MACHINE_LOG_INDEX: '7',
      MACHINE_LOG_ID: 'pid-1',
      MACHINE_LOG_PROPOSAL_ID: 'pid-1',
      MACHINE_LOG_AT: '1766620800',
      MACHINE_LOG_ORIGIN: ORIGIN,
      MACHINE_LOG_PROPOSER: PROPOSER,
      MACHINE_LOG_SELF: SELF,
      MACHINE_LOG_CATCHUP: '1',
    });
    // the call is counted and audited with the PROPOSER as the source
    expect(recorded).toHaveLength(1);
    expect(audit.map((e) => e['event'])).toEqual(['accepted', 'completed']);
    expect(audit[0]).toMatchObject({ source: PROPOSER, id: 'pid-1', command: '<@tool> push build.done', expanded: 'tool-exe push build.done' });
    // both lines say they come from a replicated write: idle-suspend does not count them as activity
    expect(audit[1]).toMatchObject({ event: 'completed', via: 'ordered-log', index: audit[0]?.['index'] });
  });

  it('the completed record carries the spawn time of the child (startedAt, ISO) when the launcher reports it, and nothing else new', async () => {
    answer = result({ startedAtMs: Date.UTC(2025, 11, 25, 10, 50, 5, 700) });
    await apply(cmd('<@tool> push build.done'));
    expect(audit[1]).toMatchObject({ event: 'completed', startedAt: '2025-12-25T10:50:05.700Z', durationMs: 1 });
    answer = result();
    audit.length = 0;
    await apply(cmd('<@tool> push build.done'));
    expect(audit[1]).not.toHaveProperty('startedAt');
  });

  it('uses the proposer, never the origin: an origin that is allowed does not help a proposer that is not', async () => {
    current = policy({ peers: { [ORIGIN]: [entry('tool-exe push build.done')], [PROPOSER]: [entry('something-else')] } });
    await expect(apply(cmd('<@tool> push build.done'))).rejects.toThrow(/not allowed here.*desktop.*Fix: .*machine admin allow laptop/s);
    expect(runs).toEqual([]);
    current = policy({ peers: { [PROPOSER]: [entry('tool-exe push build.done')], [ORIGIN]: [] } });
    await apply(cmd('<@tool> push build.done'));
    expect(runs).toHaveLength(1);
  });

  it('a proposer without its own list uses the default list of this node (the rule of machine run)', async () => {
    current = policy({ defaults: [entry('tool-exe push build.done')] });
    await apply(cmd('<@tool> push build.done'));
    expect(runs).toHaveLength(1);
  });

  it('local policy mode: the fix names machine policy allow --peer', async () => {
    current = policy();
    await expect(apply(cmd('<@tool> push x'), { policyMode: () => 'local' })).rejects.toThrow(/machine policy allow --peer desktop/);
  });

  it('an unknown alias fails here with the fix, nothing runs', async () => {
    current = policy({ aliases: [] });
    await expect(apply(cmd('<@tool> push build.done'))).rejects.toThrow(/unknown command alias <@tool>.*machine admin cmd-alias set laptop tool/s);
    expect(runs).toEqual([]);
  });

  it('a typed entry matches the line this node expands (a changing value)', async () => {
    current = policy({ peers: { [PROPOSER]: [{ shell: SHELL, template: 'tool-exe push <e:name(dot)>' } as unknown as PolicyEntry] } });
    await apply(cmd('<@tool> push build.done'));
    await expect(apply(cmd('<@tool> push BAD value'))).rejects.toThrow(/not allowed here/);
  });

  it('a proposer this node does not know is refused (never the default list)', async () => {
    await expect(apply(cmd('<@tool> push build.done', { proposer: 'stranger' }))).rejects.toThrow(/proposer stranger is not a machine registered here.*Fix:/s);
    expect(runs).toEqual([]);
  });

  it('a node without any policy fails loudly', async () => {
    current = undefined;
    await expect(apply(cmd('<@tool> push build.done'))).rejects.toThrow(/no policy is installed/);
  });

  it('a deny entry wins', async () => {
    current = policy({ peers: { [PROPOSER]: [entry('tool-exe push build.done')] }, deny: [{ shell: SHELL, command: 'tool-exe push build.done' } as unknown as PolicyEntry] });
    await expect(apply(cmd('<@tool> push build.done'))).rejects.toThrow(/blocked/);
  });

  it('a body that is not {text, stdin?} fails with the shape', async () => {
    await expect(apply(cmd('x', { args: { nope: 1 } }))).rejects.toThrow(/"text".*"stdin"\?.*Fix:/s);
    await expect(apply(cmd('x', { args: { text: 'a', stdin: 5 } }))).rejects.toThrow(/stdin/);
  });
});

describe('replicated alias command: stdin', () => {
  it('passes the replicated body as stdin only to an entry that declares an input', async () => {
    current = policy({ peers: { [PROPOSER]: [entry('tool-exe push build.done', { input: { format: 'text', maxBytes: 100, chars: ['letters', 'space'] } } as Partial<PolicyEntry>)] } });
    await apply(cmd('<@tool> push build.done', {}, 'hello world'));
    expect(Buffer.from(runs[0]?.stdin ?? new Uint8Array()).toString('utf8')).toBe('hello world');
  });
  it('refuses a body for an entry that declares no input, naming the fix', async () => {
    await expect(apply(cmd('<@tool> push build.done', {}, 'hello'))).rejects.toThrow(/no payload is accepted/);
    expect(runs).toEqual([]);
  });
  it('refuses a command without body when its field list has a required field', async () => {
    current = policy({ peers: { [PROPOSER]: [entry('tool-exe push build.done', { input: { format: 'json', maxBytes: 100, chars: ['letters', 'json'], fields: [{ key: 'op', type: { kind: 'name' } }] } } as Partial<PolicyEntry>)] } });
    await expect(apply(cmd('<@tool> push build.done'))).rejects.toThrow(/"op" is required/);
    expect(runs).toEqual([]);
    expect(recorded).toEqual([]);
  });
  it('refuses a body above cmdMaxInputBytes of log-settings.json before anything runs', async () => {
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, cmdMaxInputBytes: 10 }));
    await expect(apply(cmd('<@tool> push build.done', {}, 'x'.repeat(50)))).rejects.toThrow(/cmdMaxInputBytes.*log-settings\.json/s);
    expect(runs).toEqual([]);
  });
});

describe('replicated alias command: result mapping', () => {
  it('exit 10 is refused by the tool: the first stderr line, not a failure', async () => {
    answer = result({ exitCode: 10, stderr: 'no such task KEY-3\nsecond line' });
    expect(await apply(cmd('<@tool> push build.done'))).toEqual({ kind: 'refused', reason: 'no such task KEY-3', code: 'refused', exit: 10, durationMs: 1 });
  });
  it('exit 0 with a warning on stderr is done with the first line as a note', async () => {
    answer = result({ exitCode: 0, stderr: 'config is deprecated\nsecond line' });
    expect(await apply(cmd('<@tool> push build.done'))).toEqual({ kind: 'done', note: 'config is deprecated', code: 'ok', exit: 0, durationMs: 1 });
  });
  it('exit 0 with nothing on stderr is done without a note, with the detail', async () => {
    answer = result({ exitCode: 0, stderr: '  \n', durationMs: 12, startedAtMs: Date.UTC(2026, 11, 27, 10) });
    expect(await apply(cmd('<@tool> push build.done'))).toEqual({ kind: 'done', code: 'ok', exit: 0, durationMs: 12, startedAt: '2026-12-27T10:00:00.000Z' });
  });
  it('every failure thrown carries its code, exit, durationMs (ApplyFailure)', async () => {
    const failure = async (r: RunResult): Promise<ApplyFailure> => {
      answer = r;
      return (await apply(cmd('<@tool> push build.done')).catch((x: unknown) => x)) as ApplyFailure;
    };
    expect(await failure(result({ exitCode: 3, durationMs: 9 }))).toMatchObject({ detail: { code: 'exit-nonzero', exit: 3, durationMs: 9 } });
    expect(await failure(result({ exitCode: null, timedOut: true, durationMs: 30000 }))).toMatchObject({ detail: { code: 'timeout', durationMs: 30000 } });
    expect(await failure(result({ exitCode: null, truncated: true }))).toMatchObject({ detail: { code: 'output-too-large' } });
    const e = (await apply(cmd('<@tool> push build.done'), { run: async () => Promise.reject(new Error('boom')) }).catch((x: unknown) => x)) as ApplyFailure;
    expect(e.detail).toEqual({ code: 'start-failed' });
    const denied = (await apply(cmd('<@tool> push other')).catch((x: unknown) => x)) as ApplyFailure;
    expect(denied.detail).toEqual({ code: 'not-allowed-here' });
  });
  it('exit 75 is unsupported: skipped with the fix to update the tool', async () => {
    answer = result({ exitCode: 75, stderr: 'needs version 3' });
    expect(await apply(cmd('<@tool> push build.done'))).toMatchObject({ kind: 'unsupported', reason: expect.stringContaining('needs version 3') as string, fix: expect.stringMatching(/update the tool on this machine/) as string });
  });
  it('any other non-zero exit fails with the first stderr line cut to 200 characters', async () => {
    answer = result({ exitCode: 3, stderr: `${'e'.repeat(300)}\nsecond` });
    const e = await apply(cmd('<@tool> push build.done')).catch((x: Error) => x);
    expect((e as Error).message).toMatch(/exit code 3: e{200}\.\.\./);
    expect((e as Error).message).not.toContain('second');
  });
  it('a timeout fails naming the setting', async () => {
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, cmdTimeoutMs: 1234 }));
    answer = result({ exitCode: null, timedOut: true });
    await expect(apply(cmd('<@tool> push build.done'))).rejects.toThrow(/killed after 1234 ms.*cmdTimeoutMs/s);
    expect(runs[0]?.timeoutMs).toBe(1234);
  });
  it('passes the suspend settings (tick and gap) to the launcher, defaults 1000 and 5000', async () => {
    await apply(cmd('<@tool> push build.done'));
    expect(runs[0]?.suspend).toEqual({ tickMs: 1000, gapMs: 5000 });
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, cmdSuspendTickMs: 200, cmdSuspendGapMs: 700 }));
    await apply(cmd('<@tool> push build.done'));
    expect(runs[1]?.suspend).toEqual({ tickMs: 200, gapMs: 700 });
  });
  it('a suspend gap that was not counted is told in the done note, and the slow test uses the active duration', async () => {
    answer = result({ durationMs: 300, suspendedMs: 46_000 });
    expect(await apply(cmd('<@tool> push build.done'))).toEqual({ kind: 'done', note: 'a suspend of 46000 ms was not counted', code: 'ok', exit: 0, durationMs: 300 });
    answer = result({ durationMs: 300, suspendedMs: 46_000, stderr: 'warn x' });
    expect(await apply(cmd('<@tool> push build.done'))).toEqual({ kind: 'done', note: 'a suspend of 46000 ms was not counted; stderr: warn x', code: 'ok', exit: 0, durationMs: 300 });
  });
  it('a real timeout after a suspend says how much was not counted', async () => {
    answer = result({ exitCode: null, timedOut: true, suspendedMs: 46_000 });
    await expect(apply(cmd('<@tool> push build.done'))).rejects.toThrow(/killed after 30000 ms of active time \(a suspend of 46000 ms was not counted\)/);
  });
  it('a fast command leaves no slow note', async () => {
    answer = result({ durationMs: 7500 });
    expect(await apply(cmd('<@tool> push build.done'))).toEqual({ kind: 'done', code: 'ok', exit: 0, durationMs: 7500 });
  });
  it('a command slower than cmdSlowPercent of cmdTimeoutMs is done with a note naming the alias form and the duration', async () => {
    answer = result({ durationMs: 9200 });
    expect(await apply(cmd('<@tool> push build.done'))).toEqual({
      kind: 'done',
      code: 'ok',
      exit: 0,
      durationMs: 9200,
      note: 'slow: "<@tool> push build.done" took 9200 ms (more than 25 % of cmdTimeoutMs 30000): the tool must answer faster, a command longer than the timeout is killed and this machine becomes divergent',
    });
  });
  it('the slow note follows the settings and keeps the first stderr line', async () => {
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, cmdTimeoutMs: 1000, cmdSlowPercent: 50 }));
    answer = result({ durationMs: 500, stderr: 'warn x' });
    expect(await apply(cmd('<@tool> push build.done'))).toEqual({ kind: 'done', note: 'warn x', code: 'ok', exit: 0, durationMs: 500 });
    answer = result({ durationMs: 501, stderr: 'warn x' });
    expect(await apply(cmd('<@tool> push build.done'))).toMatchObject({ kind: 'done', note: expect.stringMatching(/^slow: .*took 501 ms \(more than 50 % of cmdTimeoutMs 1000\).*; stderr: warn x$/s) as string });
  });
  it('too much output fails (the output is capped by cmdMaxOutputBytes of log-settings.json)', async () => {
    answer = result({ exitCode: null, truncated: true });
    await expect(apply(cmd('<@tool> push build.done'))).rejects.toThrow(/more than 4096 bytes.*cmdMaxOutputBytes/s);
  });
  it('a launch that cannot start fails with its cause', async () => {
    await expect(apply(cmd('<@tool> push build.done'), { run: async () => Promise.reject(new Error('cannot start shell "cmd" (boom)')) })).rejects.toThrow(/cannot start shell "cmd" \(boom\)/);
  });
});

describe('log-settings.json limits of the alias command', () => {
  it('defaults: 30 s, 65536 bytes in, 4096 bytes out', () => {
    expect(readLogSettings(dir)).toMatchObject({ cmdTimeoutMs: 30_000, cmdMaxInputBytes: 65_536, cmdMaxOutputBytes: 4096, cmdSlowPercent: 25 });
  });
  it('suspend settings: defaults 1000 / 5000, refuse a tick or a gap of 0 or a tick above the timeout, with the fix', () => {
    expect(readLogSettings(dir)).toMatchObject({ cmdSuspendTickMs: 1000, cmdSuspendGapMs: 5000 });
    for (const bad of [{ cmdSuspendTickMs: 0 }, { cmdSuspendGapMs: 0 }, { cmdTimeoutMs: 500, cmdSuspendTickMs: 1000 }]) {
      writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, ...bad }));
      expect(() => readLogSettings(dir)).toThrow(/cmdSuspend(Tick|Gap)Ms.*delete the file/s);
    }
  });
  it('refuses cmdSlowPercent 0 or above 100 with the fix', () => {
    for (const bad of [0, 101]) {
      writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, cmdSlowPercent: bad }));
      expect(() => readLogSettings(dir)).toThrow(/cmdSlowPercent must be a whole number from 1 to 100.*delete the file/s);
    }
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, cmdSlowPercent: 40 }));
    expect(readLogSettings(dir).cmdSlowPercent).toBe(40);
  });
  it('refuses a zero or too large limit, naming the file', () => {
    for (const bad of [{ cmdTimeoutMs: 0 }, { cmdMaxInputBytes: 0 }, { cmdMaxOutputBytes: 2 * 1024 * 1024 }, { cmdMaxInputBytes: 'x' }]) {
      writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, ...bad }));
      expect(() => readLogSettings(dir)).toThrow(/log-settings\.json cannot be used/);
    }
  });
});

describe('replicated alias command: attachments (attachments.md sections 3 and 5)', () => {
  const file = { name: 'a.txt', size: 3, sha256: 'a'.repeat(64) };
  const withFiles = (attachments: unknown, actor: string | null = 'task') => cmd('task create', { args: { text: 'task create', ...(actor === null ? {} : { actor }), attachments } });
  const wired = () => {
    const queued: unknown[] = [];
    const store = new BlobStore(dir, () => 1);
    return { queued, store, over: { blobs: store, actors: { enqueue: (_a: string, m: unknown) => void queued.push(m) } } };
  };

  it('records a ref per file and queues the message with its attachments', async () => {
    const w = wired();
    await apply(withFiles([file]), w.over);
    expect(w.queued).toMatchObject([{ id: 'pid-1', attachments: [file] }]);
    expect(w.store.entries()).toMatchObject([{ sha256: file.sha256, size: 3, refs: [{ index: 7, at: 1766620800 }] }]);
  });

  it('fails the command on an invalid descriptor, and queues and records nothing', async () => {
    const w = wired();
    await expect(apply(withFiles([file, { ...file, name: '../x' }]), w.over)).rejects.toThrow(/invalid attachment name/);
    expect(w.queued).toEqual([]);
    expect(w.store.entries()).toEqual([]);
  });

  it('refuses attachments without an actor', async () => {
    const w = wired();
    await expect(apply(withFiles([file], null), w.over)).rejects.toThrow(/actor/);
    expect(w.store.entries()).toEqual([]);
  });

  it('fails the command when a known hash is declared with another size', async () => {
    const w = wired();
    w.store.addRef(file.sha256, 4, { index: 1, at: 1 });
    const failure = await apply(withFiles([file]), w.over).catch((e: unknown) => e as ApplyFailure);
    expect(failure).toMatchObject({ detail: { code: 'applier-threw' } });
    expect((failure as ApplyFailure).message).toMatch(/declared 3 bytes.*send the message again/s);
    expect(w.queued).toEqual([]);
  });
});

describe('replicated alias command: idempotent setting (stand-in for a per-entry declaration)', () => {
  it('reads log-settings.json cmdIdempotent every time it is asked: default true', async () => {
    const a = cmdApplier(deps());
    expect(a.idempotent).toBe(true);
    idempotent = false;
    expect(a.idempotent).toBe(false);
  });
  it('log-settings.json accepts cmdIdempotent as a boolean only', () => {
    expect(DEFAULT_LOG_SETTINGS.cmdIdempotent).toBe(true);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, cmdIdempotent: false }));
    expect(readLogSettings(dir).cmdIdempotent).toBe(false);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, cmdIdempotent: 1 }));
    expect(() => readLogSettings(dir)).toThrow(/cmdIdempotent.*true or false/);
  });
});
