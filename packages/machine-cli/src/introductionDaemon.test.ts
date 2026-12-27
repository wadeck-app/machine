import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateSigningKeyPair, introductionPairSecret, newCandidacyRandom } from '@wadeck-app/machine-core';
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

const api = async (command: string, payload?: unknown): Promise<any> => (await (createDaemonClient({ configDir: a, commands: makeCommands(a, 'test') }) as unknown as { send(c: string, p?: unknown): Promise<unknown> }).send(command, payload)) as any;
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
    const session = await connectAsGuest({ identity: stranger, host: '127.0.0.1', port: d.peerPort, introductionSecret: introductionPairSecret(opened.pin) });
    session.send({ type: 'candidacy', name: 'newbox', hostname: 'newbox.lan', identityPublicKey: stranger.publicKey, random: newCandidacyRandom(), uuid: '3f2b8c1e-7a4d-4e6f-9b0a-1c2d3e4f5a6b' });
    expect(await session.next()).toMatchObject({ status: 'pending' });
    const listed = await api('introductionCandidacies');
    expect(listed.candidacies).toHaveLength(1);
    expect(await api('introductionDecide', { id: listed.candidacies[0].id, approval: { v: 1, sealed: 'x' } })).toEqual({ ok: true });
    expect(await session.next()).toEqual({ type: 'candidacy-result', status: 'approved', approval: { v: 1, sealed: 'x' } });
    session.close();
    const log = readFileSync(join(a, 'audit.log'), 'utf8');
    for (const event of ['introduction-opened', 'introduction-accepted', 'introduction-closed']) expect(log).toContain(event);
    expect(opened).not.toHaveProperty('key');
    expect(opened.pin).toMatch(/^[0-9]{4}$/);
    expect(log).not.toMatch(new RegExp(`(?<![0-9A-Za-z.\\-])${opened.pin}(?![0-9A-Za-z.\\-])`));
  });

  it('a restart closes the window (memory only): the same PIN is refused afterwards', async () => {
    let d = await start();
    const opened = await api('introductionOpen', {});
    await d.stop();
    d = await start();
    expect(await api('introductionStatus')).toMatchObject({ ok: true, open: false });
    await expect(connectAsGuest({ identity: stranger, host: '127.0.0.1', port: d.peerPort, introductionSecret: introductionPairSecret(opened.pin) })).rejects.toThrow();
  });
});
