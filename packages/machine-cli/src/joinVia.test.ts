import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, formatKeyFingerprint, generateSigningKeyPair, introductionPairSecret, keyId, type SigningKeyPair, getErrorMessage } from '@wadeck-app/machine-core';
import { listenForPeers, type PeerListener, type PeerSession } from '@wadeck-app/machine-transport';
import { exportMachineInfo } from './network.js';
import { runJoinVia, type JoinViaOptions } from './joinVia.js';
import { provision } from './testing.js';

// `machine join --via` / the LAN join, decision #396: the key REALLY presented is read first, its full fingerprint is shown, NOTHING is sent and the connection stays open while a human compares,
// and only the PIN typed afterwards triggers the proof, on the SAME session.

let root: string;
let c: string;
let host: SigningKeyPair;
let listener: PeerListener;
let events: string[];
let hostGuests: PeerSession[];
let failures: string[];
let rejections: string[];
let proofTimeoutMs: number | undefined;
const PIN = '4821';
const closers: Array<() => void> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-joinvia-'));
  const a = join(root, 'a');
  const b = join(root, 'b');
  c = join(root, 'c');
  for (const d of [a, b, c]) mkdirSync(d);
  await provision(root, a, b, []);
  const { cliRaw } = await import('./testing.js');
  const init = await cliRaw(c, ['init', '--name', 'newbox']);
  if (init.code !== 0) {
    throw new Error(init.err);
  }
  host = generateSigningKeyPair();
  events = [];
  hostGuests = [];
  failures = [];
  rejections = [];
  proofTimeoutMs = undefined;
  listener = await listenForPeers({
    identity: host,
    host: '127.0.0.1',
    port: 0,
    resolvePeer: () => undefined,
    onSession: () => undefined,
    onRejected: (r) => rejections.push(r),
    onUnknownPeer: () => ({
      pairSecret: introductionPairSecret(PIN),
      maxFrameBytes: 4096,
      maxSendBytes: 65536,
      ...(proofTimeoutMs !== undefined ? { proofTimeoutMs } : {}),
      stillOpen: () => true,
      onWaiting: () => () => undefined,
      onProofFailed: (code) => failures.push(code),
      onRefused: () => undefined,
      onSession: (session) => {
        hostGuests.push(session);
        closers.push(() => session.close());
        events.push('host: proof verified');
        // The first frame is the candidacy: reject it, which ends the run with a known error.
        // `pending` first (the joiner then prints what the approver reads), then the refusal.
        void session.next().then(() => (session.send({ type: 'candidacy-result', status: 'pending' }), session.send({ type: 'candidacy-result', status: 'rejected' })), () => undefined);
      },
    }),
  });
});
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
  listener.close();
  rmSync(root, { recursive: true, force: true });
});

const presentedFingerprint = (): string => formatFullKeyFingerprint(keyId(host.publicKey));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function options(over: Partial<JoinViaOptions> & { prompt: JoinViaOptions['prompt'] }, said: string[]): JoinViaOptions {
  return {
    address: { host: '127.0.0.1', port: listener.port },
    ask: async () => {
      throw new Error('no other question may be asked');
    },
    say: (t) => {
      said.push(t);
      events.push(`say: ${t.trim().slice(0, 40)}`);
    },
    timeoutMs: 5000,
    ...over,
  };
}

describe('the fingerprint comes BEFORE the PIN prompt, and nothing is sent before the PIN', () => {
  it('prints the FULL fingerprint of the presented key and the instruction, then asks the PIN; at that moment the host has seen no proof, no failure, and the connection is open', async () => {
    const said: string[] = [];
    let atPrompt: { guests: number; failures: number; said: string } | undefined;
    const run = runJoinVia(
      c,
      options(
        {
          name: 'desk',
          prompt: async (label) => {
            events.push('prompt');
            await sleep(300);
            atPrompt = { guests: hostGuests.length, failures: failures.length, said: said.join('') };
            return PIN;
          },
        },
        said,
      ),
    );
    await expect(run).rejects.toThrow(/rejected/);
    expect(atPrompt?.guests).toBe(0);
    expect(atPrompt?.failures).toBe(0);
    expect(atPrompt?.said).toContain(`  Fingerprint   ${presentedFingerprint()}`);
    expect(atPrompt?.said).toMatch(/Connected to desk 127\.0\.0\.1:\d+/);
    const order = events.filter((e) => e === 'prompt' || /Fingerprint |Connected to/.test(e) || e === 'host: proof verified');
    expect(order.indexOf('prompt')).toBeGreaterThan(order.findIndex((e) => /Fingerprint /.test(e)));
    expect(order.indexOf('host: proof verified')).toBeGreaterThan(order.indexOf('prompt'));
    expect(rejections).toEqual([]);
  });

  it('the proof rides the SAME session whose key was shown: the host sees ONE connection', async () => {
    const said: string[] = [];
    const seen: string[] = [];
    const l2 = listener;
    await expect(runJoinVia(c, options({ prompt: async () => PIN }, said))).rejects.toThrow(/rejected/);
    expect(hostGuests).toHaveLength(1);
    expect(l2.port).toBe(listener.port);
    seen.push('x');
  });

  it('no other question is ever asked (ask throws if it is)', async () => {
    const said: string[] = [];
    await expect(runJoinVia(c, options({ prompt: async () => PIN }, said))).rejects.toThrow(/rejected/);
  });
});

describe('the joiner shows ITS OWN key fingerprint (review M1)', () => {
  it('once the PIN is accepted, the full fingerprint of this machine key is printed with the fact that the admin machine shows it too', async () => {
    const said: string[] = [];
    let atPrompt = '';
    await expect(runJoinVia(c, options({ prompt: async () => ((atPrompt = said.join('')), PIN) }, said))).rejects.toThrow(/rejected/);
    const own = formatFullKeyFingerprint(keyId(exportMachineInfo(c).identityPublicKey));
    expect(own).not.toBe(presentedFingerprint());
    expect(said.join('')).toContain(`This machine: ${own} (the admin machine shows it too)`);
    // Concise: connected, the fingerprint, the one question, nothing else before the prompt.
    expect(atPrompt.split('\n').filter((l) => l.trim() !== '')).toHaveLength(3);
  });
});

describe('the announce of the scan list against the key really presented', () => {
  it('a different announced fingerprint aborts BEFORE the prompt, naming the cause and the fix, and sends nothing', async () => {
    const said: string[] = [];
    let prompted = false;
    const run = runJoinVia(c, options({ announcedFingerprint: 'DEAD-BEEF', prompt: async () => ((prompted = true), PIN) }, said));
    const error = await run.then(() => new Error('joined'), (e: Error) => e);
    expect(prompted).toBe(false);
    expect(getErrorMessage(error)).toContain('DEAD-BEEF');
    expect(getErrorMessage(error)).toContain(formatKeyFingerprint(keyId(host.publicKey)));
    expect(getErrorMessage(error)).toMatch(/announce|announced/);
    expect(getErrorMessage(error)).toMatch(/machine join --via/);
    await sleep(100);
    expect(failures).toEqual([]);
    expect(hostGuests).toHaveLength(0);
  });

  it('the same announced fingerprint goes on to the prompt', async () => {
    const said: string[] = [];
    await expect(runJoinVia(c, options({ announcedFingerprint: formatKeyFingerprint(keyId(host.publicKey)), prompt: async () => PIN }, said))).rejects.toThrow(/rejected/);
    expect(hostGuests).toHaveLength(1);
  });
});

describe('time limits', () => {
  it('the PIN prompt waits at most pinWaitMs, then fails loudly with the fix, and nothing was sent', async () => {
    const said: string[] = [];
    const error = await runJoinVia(c, options({ pinWaitMs: 200, prompt: () => new Promise<string>(() => undefined) }, said)).then(() => new Error('joined'), (e: Error) => e);
    expect(getErrorMessage(error)).toMatch(/no PIN was typed within/);
    expect(getErrorMessage(error)).toMatch(/machine admin invite/);
    expect(getErrorMessage(error)).toMatch(/machine join/);
    expect(failures).toEqual([]);
  });

  it('a host that closed while the human was comparing is named at the PIN: the window ran out, the fix is a new window', async () => {
    proofTimeoutMs = 150;
    const said: string[] = [];
    const error = await runJoinVia(c, options({ prompt: async () => (await sleep(500), PIN) }, said)).then(() => new Error('joined'), (e: Error) => e);
    expect(getErrorMessage(error)).toMatch(/closed the connection/);
    expect(getErrorMessage(error)).toMatch(/machine admin invite/);
    expect(failures).toEqual([]);
  });

  it('a prompt that cannot read a PIN (no terminal) fails loudly and the connection is closed, no proof sent', async () => {
    const said: string[] = [];
    const error = await runJoinVia(c, options({ prompt: async () => { throw new Error('a passphrase is only read from an interactive terminal'); } }, said)).then(() => new Error('joined'), (e: Error) => e);
    expect(getErrorMessage(error)).toMatch(/interactive terminal/);
    await sleep(100);
    expect(failures).toEqual([]);
    expect(hostGuests).toHaveLength(0);
  });
});

describe('wording of the success line', () => {
  it('the PIN line says it was accepted and nothing claims the machine is identified by the PIN', async () => {
    const said: string[] = [];
    await expect(runJoinVia(c, options({ prompt: async () => PIN }, said))).rejects.toThrow(/rejected/);
    expect(said.join('').split('\n')).toContain('PIN accepted.');
    expect(said.join('')).not.toMatch(/so it is the machine that showed it/);
  });
});
