import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PolicyBody, Shell } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActorHost } from './actorDaemon.js';
import type { ActorHost } from './actorHost.js';
import { updateActor } from './actorStore.js';
import { cmdApplier } from './cmdApplier.js';
import { distributeCommands } from './distributeCommands.js';
import { DISTRIBUTE_PROTOCOL as protocol } from './distributeProtocol.js';
import { makeTestCluster, waitFor } from './logTestCluster.js';

// MACH-335: 64 KiB of stdin for an actor, from the daemon command to the child process, over real app-message envelopes, one machine catching up.

const SHELL: Shell = process.platform === 'win32' ? 'cmd' : 'sh';
const SIZE = 64 * 1024;
// appends "<sha256 of stdin>" of each delivered line to the file given as argument
const CHILD = `
const { appendFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
require('node:readline').createInterface({ input: process.stdin }).on('line', (text) => {
  const line = JSON.parse(text);
  appendFileSync(process.argv[2], createHash('sha256').update(line.stdin).digest('hex') + '\\n');
  process.stdout.write(JSON.stringify({ v: 1, done: line.id, result: 'applied' }) + '\\n');
});
`;
// every byte of these is escaped in JSON (the worst size for the same stdin)
const payloads = ['"', '\n', '\\'].map((ch) => ch.repeat(SIZE));
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

let dir: string;
const hosts = new Map<string, ActorHost>();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-bigactor-'));
  writeFileSync(join(dir, 'child.cjs'), CHILD);
});
afterEach(async () => {
  for (const host of hosts.values()) await host.stop();
  hosts.clear();
  rmSync(dir, { recursive: true, force: true });
});

const delivered = (id: string): string[] => (existsSync(join(dir, `${id}.txt`)) ? readFileSync(join(dir, `${id}.txt`), 'utf8').split('\n').filter(Boolean) : []);

const cluster = () => {
  const c = makeTestCluster(3, {
    reports: true,
    envelope: true,
    extraAppliers: (id) => {
      updateActor(join(dir, id), 'task', [process.execPath, join(dir, 'child.cjs'), join(dir, `${id}.txt`)]);
      const policy = () =>
        ({ v: 7, target: id, version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: 0, notBefore: 0, notAfter: 9e9, peers: {}, defaults: [{ shell: SHELL, command: 'task create', actor: 'task', input: { format: 'text', maxBytes: SIZE, chars: ['utf8-text'] } }] }) as unknown as PolicyBody;
      const usage = { count: () => 0, record: () => undefined };
      const audit = { write: () => undefined };
      let host = hosts.get(id);
      if (host === undefined) {
        host = createActorHost({ configDir: join(dir, id), self: { name: id }, policy, policyMode: () => 'admin', usage, audit, now: () => 1_000_000, settle: (p, o) => c.m(id).node.settleDeferred(p, o), log: (line) => void c.logs.push(line) });
        hosts.set(id, host);
      }
      return { cmd: cmdApplier({ configDir: join(dir, id), self: { uuid: id, name: id }, policy, policyMode: () => 'admin', usage, audit, now: () => 1_000_000, nameOf: (u) => u, isKnownMachine: () => true, idempotent: () => false, actors: host, blobs: { addRef: () => undefined } }) };
    },
  });
  const cmds = distributeCommands({ service: () => c.m('m1').node, awaits: () => c.m('m1').awaits, settings: () => c.settings, precheck: () => ({ refused: [], unknown: [] }) });
  return { c, cmds };
};

describe('64 KiB of stdin for an actor', () => {
  it('reaches the actor of every machine, also the one that catches up several of them later', async () => {
    const { c, cmds } = cluster();
    c.sleep('m3');
    for (const stdin of payloads) {
      const sub = await cmds.distributeSubmit({ protocol, text: 'task create', stdin, actor: 'task' });
      if (!sub.ok) {
        throw new Error(sub.message);
      }
      await waitFor(() => c.m('m1').node.result(sub.id).state === 'done' && c.m('m2').node.result(sub.id).state === 'done', `done on m1 and m2: ${c.logs.join('\n')}`);
    }
    expect(delivered('m1')).toEqual(payloads.map(sha));
    expect(delivered('m2')).toEqual(payloads.map(sha));
    expect(delivered('m3')).toEqual([]);

    c.asleep.delete('m3');
    c.restart('m3');
    await waitFor(() => delivered('m3').length === 3, `m3 caught up: ${c.logs.join('\n')}`);
    expect(delivered('m3')).toEqual(payloads.map(sha));
    // one entry per page: a page is filled by size, never past what one message carries
    expect(c.sent.filter((s) => s.topic === 'log-entries' && s.to === 'm3').length).toBeGreaterThanOrEqual(3);
  }, 30_000);
});
