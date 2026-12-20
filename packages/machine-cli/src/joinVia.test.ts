import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, formatKeyFingerprint, generateSigningKeyPair, introductionPairSecret, keyId, type SigningKeyPair } from '@wadeck-app/machine-core';
import { listenForPeers, type PeerListener, type PeerSession } from '@wadeck-app/machine-transport';
import { exportMachineInfo } from './network.js';
import { runJoinVia, type JoinViaOptions } from './joinVia.js';
import { provision } from './testing.js';

// `machine join --via` / the LAN join, decision #396: the key REALLY presented is read first, its full fingerprint is shown, NOTHING is sent and the connection stays open while a human compares,
// and only the PIN typed afterwards triggers the proof, on the SAME session. No test uses the real stretch (1 s): both ends use CHEAP_KDF.

const CHEAP_KDF = { N: 1024, r: 8, p: 1 };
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
  if (init.code !== 0) throw new Error(init.err);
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
      pairSecret: introductionPairSecret(PIN, CHEAP_KDF),
      maxFrameBytes: 4096,
      maxSendBytes: 65536,
      ...(proofTimeoutMs !== undefined ? { proofTimeoutMs } : {}),
      stillOpen: () => true,
      onWaiting: () => () => undefined,
      onProofFailed: (code) => failures.push(code),
      onSession: (session) => {
        hostGuests.push(session);
        closers.push(() => session.close());
        events.push('host: proof verified');
        // The first frame is the candidacy: reject it, which ends the run with a known error.
        void session.next().then(() => session.send({ type: 'candidacy-result', status: 'rejected' }), () => undefined);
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
    kdf: CHEAP_KDF,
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
    expect(atPrompt?.said).toContain(`Its key fingerprint: ${presentedFingerprint()}`);
    expect(atPrompt?.said).toMatch(/Connected to desk 127\.0\.0\.1:\d+\./);
    expect(atPrompt?.said).toMatch(/Compare it with the one shown by `machine admin invite`\. Type the PIN only if they are identical \(Ctrl-C otherwise\)/);
    const order = events.filter((e) => e === 'prompt' || /Its key fingerprint|Connected to/.test(e) || e === 'host: proof verified');
    expect(order.indexOf('prompt')).toBeGreaterThan(order.findIndex((e) => /Connected to/.test(e)));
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
  it('before the PIN prompt, the full fingerprint of this machine key is printed with the fact that the approver must read the same one', async () => {
    const said: string[] = [];
    let atPrompt = '';
    await expect(runJoinVia(c, options({ prompt: async () => ((atPrompt = said.join('')), PIN) }, said))).rejects.toThrow(/rejected/);
    const own = formatFullKeyFingerprint(keyId(exportMachineInfo(c).identityPublicKey));
    expect(own).not.toBe(presentedFingerprint());
    expect(atPrompt).toContain(`The key fingerprint of THIS machine: ${own}`);
    expect(atPrompt).toMatch(/`machine admin invite` shows it with the new machine and asks you to compare it before answering y/);
  });
});

describe('the announce of the scan list against the key really presented', () => {
  it('a different announced fingerprint aborts BEFORE the prompt, naming the cause and the fix, and sends nothing', async () => {
    const said: string[] = [];
    let prompted = false;
    const run = runJoinVia(c, options({ announcedFingerprint: 'DEAD-BEEF', prompt: async () => ((prompted = true), PIN) }, said));
    const error = await run.then(() => new Error('joined'), (e: Error) => e);
    expect(prompted).toBe(false);
    expect(error.message).toContain('DEAD-BEEF');
    expect(error.message).toContain(formatKeyFingerprint(keyId(host.publicKey)));
    expect(error.message).toMatch(/announce|announced/);
    expect(error.message).toMatch(/machine join --via/);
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
    expect(error.message).toMatch(/no PIN was typed within/);
    expect(error.message).toMatch(/machine admin invite/);
    expect(error.message).toMatch(/machine join/);
    expect(failures).toEqual([]);
  });

  it('a host that closed while the human was comparing is named at the PIN: the window ran out, the fix is a new window', async () => {
    proofTimeoutMs = 150;
    const said: string[] = [];
    const error = await runJoinVia(c, options({ prompt: async () => (await sleep(500), PIN) }, said)).then(() => new Error('joined'), (e: Error) => e);
    expect(error.message).toMatch(/closed the connection/);
    expect(error.message).toMatch(/machine admin invite/);
    expect(failures).toEqual([]);
  });

  it('a prompt that cannot read a PIN (no terminal) fails loudly and the connection is closed, no proof sent', async () => {
    const said: string[] = [];
    const error = await runJoinVia(c, options({ prompt: async () => { throw new Error('a passphrase is only read from an interactive terminal'); } }, said)).then(() => new Error('joined'), (e: Error) => e);
    expect(error.message).toMatch(/interactive terminal/);
    await sleep(100);
    expect(failures).toEqual([]);
    expect(hostGuests).toHaveLength(0);
  });
});

describe('wording of the success line', () => {
  it('[ok] lines of this flow start with "[ok] " and none claims the machine is identified by the PIN', async () => {
    const said: string[] = [];
    await expect(runJoinVia(c, options({ prompt: async () => PIN }, said))).rejects.toThrow(/rejected/);
    const ok = said.join('').split('\n').filter((l) => l.startsWith('[ok]'));
    expect(ok.length).toBeGreaterThan(0);
    for (const line of ok) expect(line).toMatch(/^\[ok\] [a-z0-9]/);
    expect(said.join('')).not.toMatch(/so it is the machine that showed it/);
  });
});
