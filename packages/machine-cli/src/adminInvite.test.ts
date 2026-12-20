import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, keyId, parseIntroductionPin } from '@wadeck-app/machine-core';
import { readMachine } from './identity.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { cliRaw, provision } from './testing.js';

// `machine admin invite` (relay-free.md 3.1): opens the window of the daemon, prints the PIN ONCE on the terminal channel, closes it with --close.

let root: string;
let a: string;
let b: string;
let daemon: RunningDaemon | undefined;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-invite-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, []);
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  rmSync(root, { recursive: true, force: true });
});
const start = async (dir = a) => (daemon = await startMachineDaemon(dir, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'invite-test', advertise: [{ host: '127.0.0.1' }] }));
const pinIn = (text: string): string => /^\s+(\d{4})\s*$/m.exec(text)?.[1] ?? '';
/** The PIN as a word of its own: 4 digits may otherwise appear by chance in a number, a date or a version. */
const lonely = (pin: string): RegExp => new RegExp(`(?<![0-9A-Za-z.\\-])${pin}(?![0-9A-Za-z.\\-])`);

describe('machine admin invite', () => {
  it('without a daemon: fails loudly, says where the window lives and how to start the daemon', async () => {
    const r = await cliRaw(a, ['admin', 'invite', '--no-wait']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/daemon/);
    expect(r.err).toMatch(/machine daemon|machine startup enable/);
  });

  it('on a machine without the encrypted admin key: stops before opening, names the fix', async () => {
    await start(b);
    const r = await cliRaw(b, ['admin', 'invite', '--no-wait']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/admin key/);
    expect(r.err).toMatch(/Nothing was opened/);
    expect(existsSync(join(b, 'audit.log')) ? readFileSync(join(b, 'audit.log'), 'utf8') : '').not.toContain('introduction-opened');
  });

  it('--no-wait opens: the PIN (4 digits) goes to stderr only, once, with its lifetime and the rules; stdout and the audit log never carry it, the address and the next step are given', async () => {
    const d = await start();
    const r = await cliRaw(a, ['admin', 'invite', '--no-wait', '--minutes', '5']);
    expect(r.code).toBe(0);
    const pin = pinIn(r.err);
    expect(parseIntroductionPin(pin)).toEqual({ ok: true, pin });
    expect(r.err.match(lonely(pin))).toHaveLength(1);
    expect(r.err).toMatch(/PIN/);
    expect(r.err).toMatch(/5 minutes/);
    expect(r.err).toMatch(/3 wrong/);
    expect(r.err).not.toMatch(/introduction key/i);
    expect(r.out).not.toMatch(lonely(pin));
    expect(r.out).toMatch(/127\.0\.0\.1:\d+/);
    expect(r.out).toMatch(/machine join --via 127\.0\.0\.1:\d+/);
    expect(r.out).toMatch(/machine admin approve/);
    expect(r.out).toMatch(/5 minutes/);
    // The FULL fingerprint of the key the daemon presents in TLS (decision #396), same formatter as the joiner's line: the human compares the two before typing the PIN.
    const fingerprint = formatFullKeyFingerprint(keyId(readMachine(a).identity.publicKey));
    expect(fingerprint).toMatch(/^([0-9A-F]{4}-){7}[0-9A-F]{4}$/);
    expect(r.out).toContain(`key fingerprint: ${fingerprint}`);
    expect(r.out).toMatch(/type the PIN there only if it reads exactly the same/);
    expect(r.err).not.toContain(fingerprint);
    // `--via` stays a fully supported way to join: the exact command is still printed.
    expect(r.out).toMatch(/machine join --via 127\.0\.0\.1:\d+/);
    expect(readFileSync(join(a, 'audit.log'), 'utf8')).not.toMatch(lonely(pin));
    expect(d.peerPort).toBeGreaterThan(0);
  });

  it('without --minutes the window lasts 15 minutes, the longest a PIN lives', async () => {
    await start();
    const r = await cliRaw(a, ['admin', 'invite', '--no-wait']);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/15 minutes/);
    expect(r.out).toMatch(/15 minutes/);
  });

  it('--minutes can only shorten it: 16 is refused with the bounds, before the daemon is asked', async () => {
    await start();
    const r = await cliRaw(a, ['admin', 'invite', '--no-wait', '--minutes', '16']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/1 to 15/);
    expect(r.err).toMatch(/only shorten/);
    expect(pinIn(r.err)).toBe('');
  });

  it('--json: one document on stdout without the PIN (it is on stderr)', async () => {
    await start();
    const r = await cliRaw(a, ['admin', 'invite', '--no-wait', '--json']);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out);
    expect(doc).toMatchObject({ open: true, minutes: 15 });
    expect(r.out).not.toMatch(lonely(pinIn(r.err)));
    expect(doc.pin).toBeUndefined();
    expect(doc.key).toBeUndefined();
  });

  it('a second invite says the window is open and how to close it; --close closes it and says so', async () => {
    await start();
    expect((await cliRaw(a, ['admin', 'invite', '--no-wait'])).code).toBe(0);
    const again = await cliRaw(a, ['admin', 'invite', '--no-wait']);
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/machine admin invite --close/);
    const closed = await cliRaw(a, ['admin', 'invite', '--close']);
    expect(closed.code).toBe(0);
    expect(closed.out).toMatch(/closed/);
    expect((await cliRaw(a, ['admin', 'invite', '--no-wait'])).code).toBe(0);
  });

  it('a wrong number of minutes is a usage error with the bounds', async () => {
    await start();
    const r = await cliRaw(a, ['admin', 'invite', '--no-wait', '--minutes', '99']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/1 to 15/);
  });

  it('--close with no daemon or nothing open is not an error that hides: it says the window is not open', async () => {
    await start();
    const r = await cliRaw(a, ['admin', 'invite', '--close']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/no introduction window was open/);
  });

  it('--via and --close are refused where they do not belong', async () => {
    expect((await cliRaw(a, ['status', '--close'])).err).toMatch(/--close only applies to `machine admin invite/);
    expect((await cliRaw(a, ['status', '--via', '1.2.3.4:1'])).err).toMatch(/--via only applies to `machine join/);
  });
});
