import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateSigningKeyPair, introductionPairSecret, isRecord, newCandidacyRandom } from '@wadeck-app/machine-core';
import { connectAsGuest } from '@wadeck-app/machine-transport';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { makeCommands } from './commands.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { provision } from './testing.js';

// The window through the REAL daemon (isolated config dir, loopback, ephemeral ports): the local API opens it, a guest knocks on the peer port, the audit log has no key.

let root: string;
let a: string;
let daemon: RunningDaemon | undefined;
const stranger = generateSigningKeyPair();

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-intro-daemon-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, []);
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  rmSync(root, { recursive: true, force: true });
});

const daemonClient = () => createDaemonClient({ configDir: a, commands: makeCommands(a, 'test') });
// The answer of a daemon command as an object (fails loudly otherwise).
const api = async (command: Parameters<ReturnType<typeof daemonClient>['send']>[0], payload?: unknown): Promise<Record<string, unknown>> => {
  const answer: unknown = await daemonClient().send(command, payload);
  if (!isRecord(answer)) {
    throw new Error(`The daemon answer to ${command} is not an object: ${JSON.stringify(answer)}`);
  }
  return answer;
};
// A string field of a daemon answer (fails loudly when missing).
const stringField = (answer: Record<string, unknown>, field: string): string => {
  const value = answer[field];
  if (typeof value !== 'string') {
    throw new Error(`The daemon answer has no string field "${field}": ${JSON.stringify(answer)}`);
  }
  return value;
};
// The id of the first candidacy of an introductionCandidacies answer (fails loudly when there is none).
const firstCandidacyId = (answer: Record<string, unknown>): string => {
  const list = answer.candidacies;
  const first = Array.isArray(list) ? list[0] : undefined;
  if (!isRecord(first)) {
    throw new Error(`The answer lists no candidacy: ${JSON.stringify(answer)}`);
  }
  return stringField(first, 'id');
};
const start = async (): Promise<RunningDaemon> => (daemon = await startMachineDaemon(a, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'intro-test' }));

describe('introduction window through the daemon', () => {
  it('without a daemon the commands say where the window lives and how to start it', async () => {
    const r = await makeCommands(a, 'test').introductionOpen({});
    expect(r).toMatchObject({ ok: false, reason: 'no-daemon' });
    if (!r.ok) {
      expect(r.message).toMatch(/machine daemon/);
    }
  });

  it('closed by default: the peer port refuses the stranger as an unregistered key', async () => {
    const d = await start();
    expect(await api('introductionStatus')).toMatchObject({ ok: true, open: false });
    await expect(connectAsGuest({ identity: stranger, host: '127.0.0.1', port: d.peerPort, introductionSecret: introductionPairSecret('4821') })).rejects.toThrow(/closed the connection/);
  });

  it('open, knock, list, approve: the candidate gets the approval, the audit log has the four lines and no PIN', async () => {
    const d = await start();
    const opened = await api('introductionOpen', { minutes: 5 });
    expect(opened).toMatchObject({ ok: true, minutes: 5 });
    const session = await connectAsGuest({ identity: stranger, host: '127.0.0.1', port: d.peerPort, introductionSecret: introductionPairSecret(stringField(opened, 'pin')) });
    session.send({ type: 'candidacy', name: 'newbox', hostname: 'newbox.lan', identityPublicKey: stranger.publicKey, random: newCandidacyRandom(), uuid: '3f2b8c1e-7a4d-4e6f-9b0a-1c2d3e4f5a6b' });
    expect(await session.next()).toMatchObject({ status: 'pending' });
    const listed = await api('introductionCandidacies');
    expect(listed.candidacies).toHaveLength(1);
    expect(await api('introductionDecide', { id: firstCandidacyId(listed), approval: { v: 1, sealed: 'x' } })).toEqual({ ok: true });
    expect(await session.next()).toEqual({ type: 'candidacy-result', status: 'approved', approval: { v: 1, sealed: 'x' } });
    session.close();
    const log = readFileSync(join(a, 'audit.log'), 'utf8');
    for (const event of ['introduction-opened', 'introduction-accepted', 'introduction-closed']) expect(log).toContain(event);
    expect(opened).not.toHaveProperty('key');
    expect(stringField(opened, 'pin')).toMatch(/^[0-9]{4}$/);
    expect(log).not.toMatch(new RegExp(`(?<![0-9A-Za-z.\\-])${stringField(opened, 'pin')}(?![0-9A-Za-z.\\-])`));
  });

  it('a restart closes the window (memory only): the same PIN is refused afterwards', async () => {
    let d = await start();
    const opened = await api('introductionOpen', {});
    await d.stop();
    d = await start();
    expect(await api('introductionStatus')).toMatchObject({ ok: true, open: false });
    await expect(connectAsGuest({ identity: stranger, host: '127.0.0.1', port: d.peerPort, introductionSecret: introductionPairSecret(stringField(opened, 'pin')) })).rejects.toThrow();
  });
});
