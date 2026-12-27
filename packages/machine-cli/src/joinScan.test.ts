import { mkdirSync, mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatFullKeyFingerprint, formatKeyFingerprint, keyId, type Candidate } from '@wadeck-app/machine-core';
import { adminPinFile } from './admin.js';
import { daemonCall } from './adminInvite.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import { cliRaw, provision } from './testing.js';
import type { IntroductionCandidacy } from './introductionService.js';

// `machine join` with no --via and no relay: scan the LAN, list what answered, the user picks (never auto-picked), then the 4-digit PIN of decision 179.
// The scan is injected: no test sends a datagram. `--via <host:port>` stays a fully supported option (no scan).

let root: string;
let a: string;
let b: string;
let c: string;
let daemon: RunningDaemon | undefined;
let passphrase: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-joinscan-'));
  a = join(root, 'a');
  b = join(root, 'b');
  c = join(root, 'c');
  for (const d of [a, b, c]) mkdirSync(d);
  passphrase = await provision(root, a, b, []);
  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('the relay was called'))));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await daemon?.stop();
  daemon = undefined;
  rmSync(root, { recursive: true, force: true });
});

const startDaemon = async () => (daemon = await startMachineDaemon(a, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'scan-test', advertise: [{ host: '127.0.0.1' }] }));
const fingerprintOfA = (): string => formatKeyFingerprint(keyId(readMachine(a).identity.publicKey));
async function invite(): Promise<{ pin: string; host: string; port: number }> {
  const r = await cliRaw(a, ['admin', 'invite', '--no-wait']);
  expect(r.code, r.err).toBe(0);
  const m = /--via (127\.0\.0\.1):(\d+)/.exec(r.out);
  return { pin: /^ +PIN +(\d{4})\b/m.exec(r.err)?.[1] ?? '', host: m?.[1] ?? '', port: Number(m?.[2]) };
}
async function waiting(): Promise<IntroductionCandidacy> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const answer = await daemonCall<{ ok: true; candidacies: IntroductionCandidacy[] }>(a, 'introductionCandidacies');
    if (answer.ok && answer.candidacies[0] !== undefined) {
      return answer.candidacies[0];
    }
    if (Date.now() > deadline) {
      throw new Error('no candidacy');
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}
const fullFingerprintOfA = (): string => formatFullKeyFingerprint(keyId(readMachine(a).identity.publicKey));
const candidate = (o: Partial<Candidate> & { host: string; port: number }): Candidate => ({ name: 'desktop', fingerprint: fingerprintOfA(), ...o });

function join_(pin: string, scan: () => Promise<{ candidates: Candidate[]; omitted: number }>, pick: string) {
  const asked: string[] = [];
  const hidden: string[] = [];
  // The PIN is a VISIBLE prompt now: it goes through `ask`, with its own label.
  const done = cliRaw(c, ['join', '--name', 'newbox', '--policy', 'admin'], undefined, {
    ask: async (label) => (/PIN \(4 digits\)/.test(label) ? (hidden.push(label), pin) : (asked.push(label), /Machine to join|Join it\?/.test(label) ? pick : 'y')),
    hostname: () => 'newbox.lan',
    discoveryScan: scan,
  });
  return { done, asked, hidden };
}

describe('machine join with no --via: scan, list, pick, PIN', () => {
  it('one machine answered: no number to type, one [Y/n] question with name, address and the announced fingerprint, then the PIN, and enrols', async () => {
    await startDaemon();
    const { pin, host, port } = await invite();
    const scan = vi.fn(async () => ({ candidates: [candidate({ host, port })], omitted: 0 }));
    const joining = join_(pin, scan, '');
    const candidacy = await waiting();
    expect(candidacy).toMatchObject({ name: 'newbox', source: 'introduction' });
    const approved = await cliRaw(a, ['admin', 'approve'], async () => passphrase, { ask: async () => 'y' });
    expect(approved.code, approved.err).toBe(0);
    const joined = await joining.done;
    expect(joined.code, joined.err).toBe(0);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(joining.asked).toContain(`Found "desktop" at ${host}:${port} (announced fingerprint ${fingerprintOfA()}-...). Join it? [Y/n] `);
    // After the pick: the machine is connected to, the FULL fingerprint of the key it presented is shown (the one `admin invite` printed), and only then the PIN is asked.
    expect(joined.out).toContain(`Connected to desktop ${host}:${port}`);
    expect(joined.out).toContain(`  Fingerprint   ${fullFingerprintOfA()}`);
    expect(joined.out).toContain('Does it read the same on the admin machine? If not, press Ctrl-C.');
    expect(joined.out).not.toMatch(/prints the same one/);
    // one candidate, one question, no number
    expect(joining.asked.filter((l) => /Join it\?/.test(l))).toHaveLength(1);
    expect(joining.asked.filter((l) => /Machine to join/.test(l))).toHaveLength(0);
    expect(joining.hidden.join('\n')).toMatch(/PIN \(4 digits\): /);
    expect(existsSync(adminPinFile(c))).toBe(true);
  });

  it('an announce whose fingerprint differs from the key really presented aborts before the PIN prompt, naming the cause and the fix (spoofed announce)', async () => {
    await startDaemon();
    const { pin, host, port } = await invite();
    const joining = join_(pin, async () => ({ candidates: [candidate({ host, port, fingerprint: 'DEAD-BEEF' })], omitted: 0 }), '');
    const r = await joining.done;
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/not the one announced/);
    expect(r.err).toContain('DEAD-BEEF');
    expect(r.err).toMatch(/machine join --via/);
    expect(joining.hidden).toHaveLength(0);
    expect(existsSync(adminPinFile(c))).toBe(false);
  });

  it('one machine: an answer that is neither y nor n is asked again; five of them end the command and nothing is sent', async () => {
    await startDaemon();
    const { pin, host, port } = await invite();
    const joining = join_(pin, async () => ({ candidates: [candidate({ host, port })], omitted: 0 }), 'maybe');
    const r = await joining.done;
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/no valid answer after 5 tries: nothing was sent/);
    expect(r.err).toContain('Details: ');
    expect(joining.asked.filter((l) => /Join it\?/.test(l))).toHaveLength(5);
    expect(joining.hidden).toHaveLength(0);
    expect((await daemonCall<{ ok: true; candidacies: unknown[] }>(a, 'introductionCandidacies'))).toMatchObject({ candidacies: [] });
    expect(existsSync(adminPinFile(c))).toBe(false);
  });

  it('a number out of the list is asked again with the valid range, nothing is sent', async () => {
    const joining = join_('0000', async () => ({ candidates: [candidate({ host: '127.0.0.1', port: 1 }), candidate({ name: 'nas', host: '127.0.0.1', port: 2 })], omitted: 0 }), '7');
    const r = await joining.done;
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('Type a number from 1 to 2.\n');
    expect(joining.hidden).toHaveLength(0);
  });

  it('nobody answered: three short lines (what was searched, invite there, --via) and the log path', async () => {
    const r = await join_('0000', async () => ({ candidates: [], omitted: 0 }), '').done;
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/no machine answered/i);
    expect(r.err).toMatch(/machine admin invite/);
    expect(r.err).toMatch(/--via <host:port>/);
    expect(r.err).toMatch(/\nDetails: .*join\.log\n$/);
    expect(readFileSync(join(c, 'join.log'), 'utf8')).toMatch(/scan: nothing answered \(UDP 47921/);
    expect(existsSync(adminPinFile(c))).toBe(false);
  });

  it('says how many more answered when the list was cut', async () => {
    const joining = join_('0000', async () => ({ candidates: [candidate({ host: '127.0.0.1', port: 1 })], omitted: 3 }), 'maybe');
    const r = await joining.done;
    expect(r.out).toMatch(/3 more answered/);
  });

  it('a scan that cannot run (no interface) is the error of the scan, with the --via fix', async () => {
    const r = await join_('0000', async () => Promise.reject(new Error('no network interface can be scanned (none is up)')), '1').done;
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/no network interface can be scanned/);
    expect(r.err).toMatch(/--via <host:port>/);
  });

  it('without a terminal the question cannot be asked: the error names --via', async () => {
    const r = await cliRaw(c, ['join', '--name', 'newbox'], undefined, { ask: async () => Promise.reject(new Error('no terminal')), discoveryScan: async () => ({ candidates: [candidate({ host: '127.0.0.1', port: 1 })], omitted: 0 }) });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/terminal/);
    expect(r.err).toMatch(/--via <host:port>/);
  });

  it('--via is a fully supported option: it never scans', async () => {
    await startDaemon();
    const { pin, host, port } = await invite();
    const scan = vi.fn(async () => ({ candidates: [], omitted: 0 }));
    const done = cliRaw(c, ['join', '--via', `${host}:${port}`, '--name', 'newbox', '--policy', 'admin'], undefined, { ask: async (label) => (/PIN/.test(label) ? pin : 'y'), hostname: () => 'newbox.lan', discoveryScan: scan });
    await waiting();
    const approved = await cliRaw(a, ['admin', 'approve'], async () => passphrase, { ask: async () => 'y' });
    expect(approved.code, approved.err).toBe(0);
    expect((await done).code).toBe(0);
    expect(scan).not.toHaveBeenCalled();
  });

  it('a stored or named relay is still used (the scan is only for a machine with no relay)', async () => {
    const scan = vi.fn(async () => ({ candidates: [], omitted: 0 }));
    const r = await cliRaw(c, ['join', 'relay.example.invalid'], undefined, { discoveryScan: scan, ask: async () => 'y' });
    expect(scan).not.toHaveBeenCalled();
    expect(r.code).not.toBe(0);
  });
});
