import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin } from './admin.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import type { InboxTimer } from './inboxLoop.js';
import { installMessageRights, readMessageRights } from './messageRightsStore.js';
import { cli, cliRaw, provision } from './testing.js';

// `machine send`, `machine outbox`, `machine inbox` (distributed-mode.md plan step 7, first version): a DIRECT message to ONE machine, through the command
// line and REAL daemons (mutual TLS on loopback). A ("desktop") is the admin and the sender, B ("laptop") runs the daemon and keeps the `task` messages.

const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };

let root: string;
let a: string;
let b: string;
let passphrase: string;
const stoppers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-appmsg-cli-'));
  a = join(root, 'a');
  b = join(root, 'b');
  passphrase = await provision(root, a, b, []);
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

async function startB(): Promise<RunningDaemon> {
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
  stoppers.push(daemon.stop);
  await daemon.inbox?.ready;
  return daemon;
}

/** The admin signs K and the right on A; the manifest is copied to B by hand (no document kind distributes it yet). */
async function allowTask(topic = 'task'): Promise<void> {
  const prompt = async () => passphrase;
  expect((await cli(a, ['admin', 'message-rights', 'k', '2'], prompt)).code).toBe(0);
  expect((await cli(a, ['admin', 'message-rights', 'allow', topic, 'desktop', 'laptop'], prompt)).code).toBe(0);
  const adminKey = readAdminPin(b).adminPublicKey;
  installMessageRights(b, readMessageRights(a, adminKey)!, adminKey);
}

const send = (args: string[], extra = {}) => cli(a, ['send', ...args], undefined, { allowLoopbackPeers: true, ...extra });
const stdinOf = (text: string) => ({ readStdin: async () => Buffer.from(text), stdinIsTty: false });
const json = (text: string): any => JSON.parse(text);

describe('machine send / outbox / inbox against a real daemon', () => {
  it('send --stdin is acked; the other machine lists it in its inbox, then `inbox ack` removes it; the outbox of the sender is empty', async () => {
    await allowTask();
    const daemon = await startB();
    const sent = await send(['laptop', 'task', '--stdin', '--address', `127.0.0.1:${daemon.peerPort}`, '--json'], stdinOf('{"task":"t1"}'));
    expect(sent.code, sent.err).toBe(0);
    const doc = json(sent.out);
    expect(doc).toMatchObject({ status: 'acked', delivery: 'handled', peer: 'laptop', topic: 'task', attempts: 1 });
    expect(doc.id).toMatch(/^[0-9a-f-]{36}:/);
    expect(doc.size).toBeGreaterThan(0);
    expect(doc.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(json((await cli(a, ['outbox', '--json'])).out)).toEqual({ messages: [] });

    const inbox = json((await cli(b, ['inbox', '--json'])).out);
    expect(inbox.messages).toHaveLength(1);
    expect(inbox.messages[0]).toMatchObject({ id: doc.id, peer: 'desktop', topic: 'task', status: 'received', size: 13, attempts: 0 });
    expect(Buffer.from(inbox.messages[0].payloadBase64, 'base64').toString()).toBe('{"task":"t1"}');
    expect(inbox.messages[0].expiresAt).toMatch(/^\d{4}-/);
    const text = await cli(b, ['inbox']);
    expect(text.out).toContain(doc.id);
    expect(text.out).toContain('desktop');

    expect((await cli(b, ['inbox', '--topic', 'other', '--json'])).out).toBe(`${JSON.stringify({ messages: [] }, null, 2)}\n`);
    const ack = await cli(b, ['inbox', 'ack', doc.id, '--json']);
    expect(ack.code, ack.err).toBe(0);
    expect(json(ack.out)).toEqual({ id: doc.id, removed: true });
    expect(json((await cli(b, ['inbox', '--json'])).out).messages).toEqual([]);
    const again = await cli(b, ['inbox', 'ack', doc.id]);
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/not in the inbox/);
    expect(again.err).toContain('Fix: machine inbox');
  });

  it('--file sends the content of a file; the same --key twice is a duplicate acknowledged, handled once', async () => {
    await allowTask();
    const daemon = await startB();
    writeFileSync(join(root, 'p.json'), '{"k":1}');
    const address = `127.0.0.1:${daemon.peerPort}`;
    const first = json((await send(['laptop', 'task', '--file', join(root, 'p.json'), '--key', 'job-7', '--address', address, '--json'])).out);
    expect(first).toMatchObject({ status: 'acked', delivery: 'handled' });
    // The same key again, after the first was acknowledged: the same id; the receiver already handled it, so it is a duplicate, never a second inbox entry.
    const second = json((await send(['laptop', 'task', '--file', join(root, 'p.json'), '--key', 'job-7', '--address', address, '--json'])).out);
    expect(second).toMatchObject({ status: 'acked', delivery: 'duplicate', id: first.id });
    expect(json((await cli(b, ['inbox', '--json'])).out).messages).toHaveLength(1);
  });

  it('a machine that is down: exit 1, status waiting with the cause and the fix, the message is in the outbox; `outbox flush` delivers it once the daemon is up', async () => {
    await allowTask();
    // Nothing listens on this address: nothing is woken (no --wake).
    const waiting = await send(['laptop', 'task', '--stdin', '--address', '127.0.0.1:1', '--json'], stdinOf('hello'));
    expect(waiting.code).toBe(1);
    const doc = json(waiting.out);
    expect(doc).toMatchObject({ status: 'waiting', reason: 'unreachable', peer: 'laptop', topic: 'task', attempts: 1 });
    expect(doc.message).toMatch(/nothing was woken/);
    expect(doc.fix).toContain('machine outbox flush');
    expect(waiting.err).toContain('Fix: ');

    const listed = json((await cli(a, ['outbox', '--json'])).out);
    expect(listed.messages).toHaveLength(1);
    expect(listed.messages[0]).toMatchObject({ id: doc.id, peer: 'laptop', topic: 'task', status: 'waiting', attempts: 1 });
    expect(listed.messages[0].size).toBeGreaterThan(0);
    expect(listed.messages[0].expiresAt).toMatch(/^\d{4}-/);
    expect((await cli(a, ['outbox'])).out).toContain(doc.id);

    // The retry delay (60 s) has not passed: nothing is due, and the answer says so.
    const early = await cli(a, ['outbox', 'flush', '--json'], undefined, { allowLoopbackPeers: true });
    expect(early.code, early.err).toBe(0);
    expect(json(early.out)).toEqual({ results: [], waiting: 1 });

    // The daemon is up (its address comes from the pinned connection of A) and the clock moved past the retry delay.
    const daemon = await startB();
    expect((await cli(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`])).code).toBe(0);
    const later = new Date(Date.now() + 120_000);
    const flushed = await cli(a, ['outbox', 'flush', '--json'], undefined, { allowLoopbackPeers: true, now: () => later });
    expect(flushed.code, flushed.err).toBe(0);
    expect(json(flushed.out).results).toEqual([expect.objectContaining({ id: doc.id, status: 'acked', delivery: 'handled', peer: 'laptop' })]);
    expect(json((await cli(a, ['outbox', '--json'])).out).messages).toEqual([]);
    expect(json((await cli(b, ['inbox', '--json'])).out).messages).toHaveLength(1);
  });

  it('a topic the admin did not allow stays waiting with the exact admin command as the Fix', async () => {
    await allowTask('task');
    const daemon = await startB();
    const r = await send(['laptop', 'chat', '--stdin', '--address', `127.0.0.1:${daemon.peerPort}`, '--json'], stdinOf('x'));
    expect(r.code).toBe(1);
    expect(json(r.out)).toMatchObject({ status: 'waiting', reason: 'not-allowed', fix: 'machine admin message-rights allow chat desktop laptop' });
    expect(r.err).toContain('Fix: machine admin message-rights allow chat desktop laptop');
  });

  it('the text output of an acked send is one [ok] line', async () => {
    await allowTask();
    const daemon = await startB();
    const r = await send(['laptop', 'task', '--stdin', '--address', `127.0.0.1:${daemon.peerPort}`], stdinOf('x'));
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^\[ok\] laptop acknowledged task message [0-9a-f-]{36}:\S+ \(handled\)\n$/);
  });
});

describe('machine send / outbox / inbox: usage errors name the fix', () => {
  const fail = async (args: string[], extra = {}) => {
    const r = await cli(join(root, 'never-initialized'), args, undefined, extra);
    return r;
  };

  it('send without a machine or a topic', async () => {
    const none = await fail(['send']);
    expect(none.code).toBe(2);
    expect(none.err).toContain('[fail] `machine send` needs a machine and a topic.');
    expect(none.err).toContain('Fix: machine send <machine> <topic> --stdin');
    const one = await fail(['send', 'laptop']);
    expect(one.code).toBe(2);
    expect(one.err).toContain('needs a topic');
  });

  it('send without a payload source, or with two', async () => {
    const neither = await fail(['send', 'laptop', 'task']);
    expect(neither.code).toBe(2);
    expect(neither.err).toContain('needs the payload');
    expect(neither.err).toContain('Fix: machine send laptop task --stdin');
    const both = await fail(['send', 'laptop', 'task', '--stdin', '--file', 'p.json']);
    expect(both.code).toBe(2);
    expect(both.err).toContain('--file and --stdin');
  });

  it('a topic that does not fit the pattern is refused before anything is read', async () => {
    const r = await fail(['send', 'laptop', 'Bad Topic', '--stdin'], stdinOf('x'));
    expect(r.code).toBe(2);
    expect(r.err).toContain('topic "Bad Topic"');
    expect(r.err).toContain('lower case');
  });

  it('a bad --lifetime says the accepted forms', async () => {
    const r = await fail(['send', 'laptop', 'task', '--stdin', '--lifetime', 'soon'], stdinOf('x'));
    expect(r.code).toBe(2);
    expect(r.err).toContain('--lifetime');
    expect(r.err).toContain('Fix: machine send laptop task --stdin --lifetime 2h');
  });

  it('a terminal on the standard input is refused (nothing to read)', async () => {
    const r = await fail(['send', 'laptop', 'task', '--stdin'], { stdinIsTty: true });
    expect(r.code).toBe(2);
    expect(r.err).toContain('terminal');
    expect(r.err).toContain('Fix: ');
  });

  it('a file that does not exist, and a payload above 16 KiB, are refused with nothing queued', async () => {
    const missing = await fail(['send', 'laptop', 'task', '--file', join(root, 'nope.json')]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('nope.json');
    const big = await fail(['send', 'laptop', 'task', '--stdin'], stdinOf('x'.repeat(16 * 1024 + 1)));
    expect(big.code).toBe(2);
    expect(big.err).toContain('16 KiB');
  });

  it('inbox ack needs an id; outbox and inbox know their subcommands only', async () => {
    const noId = await fail(['inbox', 'ack']);
    expect(noId.code).toBe(2);
    expect(noId.err).toContain('Fix: machine inbox ack <id>');
    const badInbox = await fail(['inbox', 'drop']);
    expect(badInbox.code).toBe(2);
    expect(badInbox.err).toContain('unknown');
    const badOutbox = await fail(['outbox', 'purge']);
    expect(badOutbox.code).toBe(2);
    expect(badOutbox.err).toContain('Fix: machine outbox flush');
  });

  it('the flags of these commands do not leak to the others', async () => {
    const key = await fail(['status', '--key', 'k']);
    expect(key.code).toBe(2);
    expect(key.err).toContain('--key only applies to `machine send`');
    const topic = await fail(['status', '--topic', 't']);
    expect(topic.code).toBe(2);
    expect(topic.err).toContain('--topic only applies to `machine inbox`');
    const lifetime = await fail(['status', '--lifetime', '2h']);
    expect(lifetime.code).toBe(2);
    expect(lifetime.err).toContain('--lifetime only applies to `machine send`');
    const file = await fail(['status', '--file', 'x']);
    expect(file.code).toBe(2);
    expect(file.err).toContain('--file only applies to `machine send`');
    const wake = await fail(['inbox', '--wake']);
    expect(wake.code).toBe(2);
    expect(wake.err).toContain('--wake');
  });

  it('--wake without a configured MAC fails before anything is queued, with the peer connect fix', async () => {
    await allowTask();
    const r = await send(['laptop', 'task', '--stdin', '--wake', '--address', '127.0.0.1:1'], stdinOf('x'));
    expect(r.code).toBe(2);
    expect(r.err).toContain('--wake needs the MAC address of "laptop"');
    expect(r.err).toContain('Fix: machine peer connect laptop --wake-mac');
    expect(JSON.parse((await cli(a, ['outbox', '--json'])).out)).toEqual({ messages: [] });
  });

  it('an unknown machine is a reference error, nothing queued', async () => {
    await allowTask();
    const r = await send(['nobody', 'task', '--stdin'], stdinOf('x'));
    expect(r.code).toBe(3);
    expect(JSON.parse((await cli(a, ['outbox', '--json'])).out)).toEqual({ messages: [] });
  });

  it('a corrupt outbox file stops the command and names the file (never replaced by an empty one)', async () => {
    await allowTask();
    writeFileSync(join(a, 'app-message-outbox.json'), '{not json');
    const r = await cli(a, ['outbox']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('app-message-outbox.json');
    expect(readFileSync(join(a, 'app-message-outbox.json'), 'utf8')).toBe('{not json');
  });
});

describe('help', () => {
  it.each(['send', 'outbox', 'inbox'])('machine help %s prints its text', async (c) => {
    const r = await cliRaw(join(root, 'never-created'), ['help', c]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`  ${c} `);
  });
});
