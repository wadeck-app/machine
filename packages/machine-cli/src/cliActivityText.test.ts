import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRunLogLine } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliLog } from './cliLog.js';
import { readMachine } from './identity.js';
import { appendRunLog } from './runLogStore.js';
import { FileAuditLog } from './stores.js';
import { cliRaw, provision } from './testing.js';

// The words of `machine log`: one line per event, ONE legend line, a broken chain says cause + Fix and keeps the rest for the log. Files in a temp folder only.

let root: string;
let a: string;
let b: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-logtext-'));
  a = join(root, 'a');
  b = join(root, 'b');
  await provision(root, a, b, [{ shell: 'sh', command: 'ls' }]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function send(minutesAgo: number): void {
  const to = { name: 'laptop', uuid: readMachine(b).uuid };
  const line = buildRunLogLine({ now: Date.now() - minutesAgo * 60_000, runId: `00000000-0000-4000-8000-${String(minutesAgo).padStart(12, '0')}`, from: { name: 'desktop', uuid: readMachine(a).uuid }, to, shell: 'sh', command: 'ls -l', waitMode: 'default', onRefusal: 'wait', waitSeconds: 600, waitedSeconds: 0, outcome: { outcome: 'ran', exitCode: 0 }, durationMs: 20 });
  appendRunLog(a, line);
}

async function run(dir: string, args: string[]) {
  const details: string[] = [];
  const log: CliLog = { output: () => undefined, detail: (t) => void details.push(t), path: join(root, 'logs', 'fake.ndjson'), finish: () => undefined };
  const r = await cliRaw(dir, args, undefined, { log });
  return { ...r, details: details.join('\n'), logPath: log.path };
}

describe('machine log', () => {
  it('one header, one line per event, ONE legend line (5 lines for 2 events plus the table header)', async () => {
    send(5);
    send(4);
    const r = await run(a, ['log']);
    const l = r.out.split(/\r?\n/).filter((x) => x !== '');
    expect(l).toHaveLength(5);
    expect(l[0]).toMatch(/^Activity of desktop: 2 entries \(2 sent, 0 received\), newest first, showing 1-2$/);
    expect(l[1]).toMatch(/^TIME +FROM -> TO +SHELL +COMMAND +RESULT +EXIT +RAN +WAITED$/);
    expect(l.at(-1)).toBe('=> sent, <= received. RAN: run time on the target. WAITED: time held for its owner (~ estimated)');
    expect(Math.max(...l.map((x) => x.length))).toBeLessThanOrEqual(100);
  });

  it('a message applied by an actor: ran with its log index, and no exit (never "killed")', async () => {
    const log = new FileAuditLog(join(b, 'audit.log'));
    log.write({ ts: new Date().toISOString(), source: readMachine(a).uuid, event: 'accepted', id: 'm1', shell: 'sh', command: 'task create', actor: 'task', via: 'ordered-log', index: 995 });
    log.write({ ts: new Date().toISOString(), event: 'actor-done', id: 'm1', actor: 'task', result: 'applied' });
    const r = await run(b, ['log']);
    expect(r.out).toMatch(/task create +ran #995 +- +- +-/);
  });

  it('a broken audit chain: [warn] cause, Fix with the file, the rest in the log', async () => {
    const log = new FileAuditLog(join(b, 'audit.log'));
    for (const id of ['r1', 'r2']) {
      log.write({ ts: new Date().toISOString(), source: readMachine(a).uuid, event: 'accepted', id, shell: 'sh', command: id });
      log.write({ ts: new Date().toISOString(), source: readMachine(a).uuid, event: 'completed', id, exitCode: 0, timedOut: false, truncated: false, durationMs: 1 });
    }
    const file = join(b, 'audit.log');
    const text = (await import('node:fs')).readFileSync(file, 'utf8').split('\n');
    text[1] = (text[1] as string).replace('"exitCode":0', '"exitCode":7');
    writeFileSync(file, text.join('\n'));
    const r = await run(b, ['log']);
    const warn = r.err.split(/\r?\n/).filter((x) => x !== '');
    expect(warn).toHaveLength(2);
    expect(warn[0]).toMatch(/^\[warn\] the audit log is broken at line 2: .+; the received entries from there on are shown as \[UNVERIFIED\]$/);
    expect(warn[1]).toBe(`Fix: keep a copy of ${file} for the investigation, then move it away to start a new log (the daemon refuses to start on a broken log)`);
    expect(r.details).toMatch(/checked on the \d+ lines read for this page/);
  });
});
