import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { makeCommands } from './commands.js';
import { updateConnection } from './connectionsStore.js';
import { startMachineDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import type { InboxTimer } from './inboxLoop.js';
import { signNoticeRecipientsFor } from './noticeRecipientsStore.js';
import { cli, provision } from './testing.js';

// `requests-peek` through two real daemons on loopback (D-requests-peek): the machine that the target lists as a notice recipient reads the requests WITHOUT the admin key.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };

let root: string;
let a: string;
let b: string;
let passphrase: string;
let addressA: string;
let addressB: string;
const stoppers: Array<() => Promise<void>> = [];

async function startDaemon(dir: string) {
  const daemon = await startMachineDaemon(dir, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, notices: { allowLocal: true }, log: () => undefined });
  stoppers.push(daemon.stop);
  return daemon;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-peek-e2e-'));
  a = join(root, 'a');
  b = join(root, 'b');
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  const daemonA = await startDaemon(a);
  const daemonB = await startDaemon(b);
  addressA = `127.0.0.1:${daemonA.peerPort}`;
  addressB = `127.0.0.1:${daemonB.peerPort}`;
  updateConnection(b, readMachine(a).uuid, () => ({ type: 'direct', addresses: [{ host: '127.0.0.1', port: daemonA.peerPort }] }));
  updateConnection(a, readMachine(b).uuid, () => ({ type: 'direct', addresses: [{ host: '127.0.0.1', port: daemonB.peerPort }] }));
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

/** The admin machine signs, for `target`, the list of the machines that may read its requests (it reaches the target through the relay or the page in real use). */
async function listFor(target: string, recipients: string[]): Promise<void> {
  const key = await unlockAdminKey(a, async () => passphrase);
  signNoticeRecipientsFor(target, { adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminPublicKey: readAdminPin(a).adminPublicKey, selfUuid: readMachine(a).uuid, now: Math.floor(Date.now() / 1000), recipients });
}

const refuseOnce = (command: string[]) => cli(a, ['run', 'laptop', '--no-wait', '--address', addressB, '--shell', SHELL, '--', ...command], undefined, { allowLoopbackPeers: true });
const noPassphrase = async (): Promise<string> => {
  throw new Error('the passphrase was asked: a peek needs none');
};
const eventsOf = (dir: string) =>
  readFileSync(join(dir, 'audit.log'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => (JSON.parse(l) as { entry: Record<string, unknown> }).entry);
/** Without what the two daemons send each other on their own, at any moment: the log catch-up, allow-sync and the outbox flush. */
const eventsNotBackground = (dir: string) => eventsOf(dir).filter((e) => e['event'] !== 'app-message-flush' && !/^(log-|allow-sync$)/.test(String(e['topic'] ?? '')));

describe('requests-peek between two daemons', () => {
  it('machine requests <machine> lists the pending requests of a machine that lists this one as a recipient, WITHOUT asking the passphrase; the target audits a peek, not a signed list', async () => {
    await listFor(b, [readMachine(a).uuid]);
    await refuseOnce(['echo', 'something']);
    const r = await cli(a, ['requests', 'laptop', '--address', addressB], noPassphrase, { allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect(r.err).not.toMatch(/Signing|passphrase/);
    expect(r.out).toMatch(new RegExp(`desktop +${SHELL} +1 +now +echo something$`, 'm'));
    const events = eventsOf(b).map((e) => e['event']);
    expect(events).toContain('requests-peek');
    expect(events).not.toContain('requests-list');
  });

  it('a machine WITHOUT the admin key reads the requests of the admin machine when that one lists it', async () => {
    await listFor(a, [readMachine(b).uuid]);
    const r = await cli(b, ['requests', 'desktop', '--address', addressA], noPassphrase, { allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^desktop \(admin mode\)/);
  });

  it('a machine that is NOT a recipient and holds no admin key is refused with the fix, nothing is read', async () => {
    const r = await cli(b, ['requests', 'desktop', '--address', addressA], noPassphrase, { allowLoopbackPeers: true });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not-a-recipient/);
    expect(r.err).toMatch(/machine admin notify-to/);
    expect(eventsOf(a).map((e) => e['event'])).not.toContain('requests-peek');
  });

  it('the admin machine that is not a recipient falls back to the signed list, explained, and asks the passphrase only then', async () => {
    await listFor(b, []);
    await refuseOnce(['echo', 'something']);
    const r = await cli(a, ['requests', 'laptop', '--address', addressB], async () => passphrase, { allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/^\[info\] Asking laptop\.\.\.\nSigning\.\.\.\n/);
    expect(r.out).toMatch(/echo something/);
    expect(eventsOf(b).map((e) => e['event'])).toContain('requests-list');
  });

  it('the page path (daemon command) lists the requests with the admin key locked, then refuses once the admin removed this machine from the list', async () => {
    await listFor(b, [readMachine(a).uuid]);
    await refuseOnce(['echo', 'something']);
    await cli(a, ['peer', 'connect', 'laptop', '--address', addressB], undefined, { allowLoopbackPeers: true });
    const commands = makeCommands(a, 'e2e');
    const first = await commands.remoteRequestsPeek({ peer: 'laptop' });
    expect(first.ok, JSON.stringify(first)).toBe(true);
    if (first.ok) {
      expect(first.answer.pending.map((g) => g.command)).toEqual(['echo something']);
    }
    await listFor(b, [readMachine(b).uuid]);
    expect(await commands.remoteRequestsPeek({ peer: 'laptop' })).toMatchObject({ ok: false, reason: 'not-a-recipient' });
  });

  it('a peek writes nothing but its audit line: the held requests and the policy are untouched, and a peek cannot allow or deny', async () => {
    await listFor(b, [readMachine(a).uuid]);
    await refuseOnce(['echo', 'something']);
    const before = eventsNotBackground(b).length;
    await cli(a, ['requests', 'laptop', '--address', addressB], noPassphrase, { allowLoopbackPeers: true });
    const after = eventsNotBackground(b);
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)).toMatchObject({ event: 'requests-peek' });
  });
});
