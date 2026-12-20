import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, generateSigningKeyPair, keyId } from '@wadeck-app/machine-core';
import { openGuestChannel } from '@wadeck-app/machine-transport';
import { daemonCall } from './adminInvite.js';
import { runCli } from './cli.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import { cliRaw, provision } from './testing.js';

// #398: `machine admin invite` stays in the foreground, shows the candidate (name, hostname, address, key fingerprint) and asks the approval right there (y/N, then the admin passphrase).
// `machine admin approve` keeps working for every other case. The signature is still the admin's (hard rule 4).

let root: string;
let a: string;
let b: string;
let c: string;
let daemon: RunningDaemon | undefined;
let passphrase: string;
const SECURITY_CODE = /\b(\d{5} \d{5} \d{5} \d{5} \d{5})\b/;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-invite-fg-'));
  a = join(root, 'a');
  b = join(root, 'b');
  c = join(root, 'c');
  for (const d of [a, b, c]) mkdirSync(d);
  passphrase = await provision(root, a, b, []);
  daemon = await startMachineDaemon(a, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'invite-fg-test', advertise: [{ host: '127.0.0.1' }] });
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function until<T>(read: () => T | undefined, label: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** `machine admin invite` left running in the foreground, its output read while it runs. */
function foregroundInvite(answers: { ask?: (label: string) => Promise<string>; prompt?: (label: string) => Promise<string> } = {}) {
  const controller = new AbortController();
  const state = { out: '', err: '', asked: [] as string[], prompted: [] as string[] };
  const timing = {
    pollIntervalMs: 30,
    nowMs: () => Date.now(),
    signal: controller.signal,
    sleep: (_ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 30);
        signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
      }),
  };
  const done = runCli(
    ['admin', 'invite', '--minutes', '5', '--config-dir', a],
    {
      stdout: (t) => (state.out += t),
      stderr: (t) => (state.err += t),
      timing,
      prompt: async (label) => (state.prompted.push(label), answers.prompt !== undefined ? answers.prompt(label) : passphrase),
      ask: async (label) => (state.asked.push(label), answers.ask !== undefined ? answers.ask(label) : 'y'),
      discoveryScan: () => Promise.reject(new Error('no scan in this test')),
      discoveryEnv: { platform: 'linux', interfaces: () => ({}), categories: async () => ({ kind: 'undetectable' }) },
    },
    {},
  );
  return { state, done, stop: () => controller.abort(), pin: () => /^\s+(\d{4})\s*$/m.exec(state.err)?.[1], address: () => /--via (\S+)/.exec(state.out)?.[1] };
}

function joinVia(pin: string, address: string) {
  return cliRaw(c, ['join', '--via', address, '--name', 'newbox', '--policy', 'admin'], async () => pin, { ask: async () => 'y', hostname: () => 'newbox.lan' });
}

describe('machine admin invite asks the approval in the foreground', () => {
  it('shows the candidate with its key fingerprint, asks y/N and the passphrase right there, prints the security code that the new machine shows; no `admin approve` was run', async () => {
    const invite = foregroundInvite();
    const pin = await until(invite.pin, 'the PIN');
    const address = await until(invite.address, 'the address');
    const joining = joinVia(pin, address);
    const ended = await invite.done;
    const joined = await joining;

    const fingerprint = formatFullKeyFingerprint(keyId(readMachine(c).identity.publicKey));
    expect(invite.state.out).toContain('"newbox"');
    expect(invite.state.out).toContain('newbox.lan');
    expect(invite.state.out).toMatch(/127\.0\.0\.1/);
    expect(invite.state.out).toContain(fingerprint);
    expect(invite.state.asked).toHaveLength(1);
    expect(invite.state.asked[0]).toContain(fingerprint);
    expect(invite.state.asked[0]).toMatch(/compare/i);
    expect(invite.state.prompted.join('\n')).toMatch(/passphrase/i);
    // The joiner printed ITS OWN fingerprint before the PIN: the same text the approver read.
    expect(joined.out).toContain(`The key fingerprint of THIS machine: ${fingerprint}`);
    expect(ended, invite.state.err).toBe(0);
    const adminCode = SECURITY_CODE.exec(invite.state.out)?.[1];
    expect(adminCode).toBeDefined();
    expect(SECURITY_CODE.exec(joined.out)?.[1]).toBe(adminCode);
    expect(joined.code, joined.err).toBe(0);
    // The old sentence that sent the person to another command is gone from the flow.
    expect(invite.state.out).not.toMatch(/knocked from [^\n]*: run `machine admin approve` here/);
    expect(await daemonCall(a, 'introductionStatus')).toMatchObject({ open: false, closedBecause: 'decided' });
  });

  it('answering n signs nothing, asks only once for that candidate, keeps the window open and says how to reject or approve later; Ctrl-C then closes the window', async () => {
    const invite = foregroundInvite({ ask: async () => 'n' });
    const pin = await until(invite.pin, 'the PIN');
    const address = await until(invite.address, 'the address');
    const joining = joinVia(pin, address);
    await until(() => (invite.state.asked.length > 0 && /not approved/i.test(invite.state.out + invite.state.err) ? true : undefined), 'the refusal');
    await new Promise((r) => setTimeout(r, 300));
    expect(invite.state.asked).toHaveLength(1);
    expect(invite.state.prompted.filter((l) => /passphrase/i.test(l))).toEqual([]);
    expect(await daemonCall(a, 'introductionStatus')).toMatchObject({ open: true });
    expect(invite.state.out + invite.state.err).toMatch(/machine admin approve .*--reject|machine admin approve/);
    invite.stop();
    expect(await invite.done).toBe(0);
    expect(invite.state.out).toMatch(/closed \(Ctrl-C\)/);
    expect(await daemonCall(a, 'introductionStatus')).toMatchObject({ open: false });
    expect((await joining).code).not.toBe(0);
  });

  it('no terminal for the question: the cause and the fallback (`machine admin approve` in a terminal) are printed, the window stays open', async () => {
    const invite = foregroundInvite({
      ask: async () => {
        throw new Error('no tty');
      },
    });
    const pin = await until(invite.pin, 'the PIN');
    const address = await until(invite.address, 'the address');
    const joining = joinVia(pin, address);
    await until(() => (/no terminal/i.test(invite.state.out + invite.state.err) ? true : undefined), 'the no-terminal message');
    expect(invite.state.out + invite.state.err).toMatch(/machine admin approve/);
    expect(await daemonCall(a, 'introductionStatus')).toMatchObject({ open: true });
    invite.stop();
    await invite.done;
    await joining;
  });
});

describe('idle connections of the window (review L3)', () => {
  it('the invite prints how many connections wait for a PIN, and the line goes away from the count once they are gone', async () => {
    const invite = foregroundInvite();
    await until(invite.pin, 'the PIN');
    const address = await until(invite.address, 'the address');
    const port = Number(address.split(':').at(-1));
    const channel = await openGuestChannel({ identity: generateSigningKeyPair(), host: '127.0.0.1', port });
    await until(() => (/1 connection waiting for a PIN/.test(invite.state.out + invite.state.err) ? true : undefined), 'the idle count line');
    channel.close();
    await until(() => (/0 connections? waiting for a PIN|no connection waiting for a PIN/.test(invite.state.out + invite.state.err) ? true : undefined), 'the count back to zero');
    invite.stop();
    await invite.done;
  });
});
