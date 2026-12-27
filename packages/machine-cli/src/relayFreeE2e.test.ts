import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatFullKeyFingerprint, keyId, newCandidacyRandom } from '@wadeck-app/machine-core';
import { adminPinFile, readAdminPin } from './admin.js';
import { daemonCall } from './adminInvite.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { readConnections } from './connectionsStore.js';
import { readMachine } from './identity.js';
import { buildApproval, cliRaw, makeAdmin, provision } from './testing.js';
import { completeDraft } from './approvalDraft.js';
import { loadNetwork } from './network.js';
import { readNoticeRecipients } from './noticeRecipientsStore.js';
import type { IntroductionCandidacy } from './introductionService.js';

// Relay-free enrollment end to end (relay-free.md 7, TDD item 4): a machine of the network opens the window, a new machine joins through it, the approver signs, the
// new machine compares the code and pins. No relay exists in any of these tests: no relay.json anywhere, and `fetch` (the only way this code reaches a relay) throws.

let root: string;
let a: string;
let b: string;
let c: string;
let daemon: RunningDaemon | undefined;
let passphrase: string;

/** The PIN as a word of its own (not a piece of a longer number, a date, a version or an encoded value): 4 digits may otherwise appear by chance in a file. */
const lonely = (pin: string): RegExp => new RegExp(`(?<![0-9A-Za-z.\\-])${pin}(?![0-9A-Za-z.\\-])`);
const SECURITY_CODE = /\b(\d{5} \d{5} \d{5} \d{5} \d{5})\b/;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-relayfree-'));
  a = join(root, 'a');
  b = join(root, 'b');
  c = join(root, 'c');
  for (const d of [a, b, c]) mkdirSync(d);
  passphrase = await provision(root, a, b, []);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('the relay was called: nothing in the relay-free flow may reach a relay');
    }),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await daemon?.stop();
  daemon = undefined;
  rmSync(root, { recursive: true, force: true });
});

const startDaemon = async (dir = a) => (daemon = await startMachineDaemon(dir, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'relay-free-test', advertise: [{ host: '127.0.0.1' }] }));
async function invite(dir = a): Promise<{ pin: string; address: string; out: string; err: string }> {
  const r = await cliRaw(dir, ['admin', 'invite', '--no-wait']);
  expect(r.code, r.err).toBe(0);
  return { pin: /^ +PIN +(\d{4})\b/m.exec(r.err)?.[1] ?? '', address: /--via (\S+)/.exec(r.out)?.[1] ?? '', out: r.out, err: r.err };
}
async function until<T>(read: () => Promise<T | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + 8000;
  for (;;) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for: ${label}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}
const waitingCandidacy = (dir = a): Promise<IntroductionCandidacy> =>
  until(async () => {
    const answer = await daemonCall<{ ok: true; candidacies: IntroductionCandidacy[] }>(dir, 'introductionCandidacies');
    return answer.ok && answer.candidacies.length > 0 ? answer.candidacies[0] : undefined;
  }, 'a candidacy in the window');

/** `machine join --via` on the new machine: the PIN is a VISIBLE prompt (labelled `PIN (4 digits)`), any other question is answered `y`. `pins` are typed in order (the last one repeats). */
function joinVia(pin: string | string[], address: string, options: { answer?: string; extra?: string[]; /** The machine already has its identity (an earlier try): `--name` only applies when it is created. */ again?: boolean } = {}) {
  const labels: { hidden: string[]; visible: string[] } = { hidden: [], visible: [] };
  const done = cliRaw(c, ['join', '--via', address, ...(options.again === true ? [] : ['--name', 'newbox']), '--policy', 'admin', ...(options.extra ?? [])], undefined, {
    ask: async (label) => {
      if (/PIN \(4 digits\)/.test(label)) {
        labels.hidden.push(label);
        // a person takes a moment: the other machine may close an idle connection meanwhile (a closed window), and it is seen
        await new Promise((r) => setTimeout(r, 60));
        const pins = Array.isArray(pin) ? pin : [pin];
        return pins[Math.min(labels.hidden.length - 1, pins.length - 1)] as string;
      }
      labels.visible.push(label);
      return options.answer ?? 'y';
    },
    hostname: () => 'newbox.lan',
  });
  return { done, labels };
}
const approve = (extra: string[] = [], dir = a) => cliRaw(dir, ['admin', 'approve', ...extra], async () => passphrase, { ask: async () => 'y' });

describe('machine join --via: the whole flow with no relay', () => {
  it('invite, join, approve, NO security code on either screen (user decision 2026-12-21), the admin key is pinned, the key never appears', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    const joining = joinVia(pin, address);
    const waiting = await waitingCandidacy();
    expect(waiting).toMatchObject({ name: 'newbox', hostname: 'newbox.lan', source: 'introduction' });
    const approved = await approve();
    const joined = await joining.done;

    // the approval stands; the other peer (b has no daemon here) is offline: named with the retry command, and the command exits 0 (nothing failed)
    expect(approved.code, approved.err).toBe(0);
    expect(approved.out).toMatch(/Approved: "newbox"/);
    expect(approved.out).not.toMatch(SECURITY_CODE);
    expect(approved.out).toMatch(/handed over/);
    expect(approved.out).toMatch(/not told yet: \w+/);
    expect(approved.out).toMatch(/machine admin resend/);
    expect(approved.err).toBe('');
    // the documents for the NEW machine came over the introduction session: b is known there (peer document), with the notice list
    expect(loadNetwork(c, Math.floor(Date.now() / 1000)).directory.find(readMachine(b).uuid)).toBeDefined();
    expect(readNoticeRecipients(c, readAdminPin(c).adminPublicKey)).toBeDefined();
    expect(approved.out).toMatch(/newbox +handed over: it installs it once its security code is confirmed/);
    expect(joined.code, joined.err).toBe(0);
    // The PIN proves only that the other end knows it: no claim of identity (a machine picked from a LAN scan may be any host); the person compares the two fingerprints.
    expect(joined.out).not.toMatch(/so it is the machine that showed it/);
    // The key REALLY presented is shown in full BEFORE the PIN prompt (decision #396): it is the one `admin invite` printed.
    expect(joined.out).toContain(`Fingerprint   ${formatFullKeyFingerprint(keyId(readMachine(a).identity.publicKey))}`);
    expect(joined.out).toMatch(/Fingerprint .*PIN accepted/s);
    // No security code is shown or asked on this path: the admin key is pinned at once.
    expect(joined.out).not.toMatch(SECURITY_CODE);
    expect(joining.labels.visible.join('\n')).not.toMatch(/security code|Same code/i);

    // pinned, and the PIN prompt (never a flag) took the PIN
    expect(existsSync(adminPinFile(c))).toBe(true);
    expect(readAdminPin(c).adminKeyId).toBe(readAdminPin(a).adminKeyId);
    expect(joining.labels.hidden.join('\n')).toMatch(/PIN \(4 digits\): /);
    expect(joining.labels.visible.join('\n')).not.toMatch(lonely(pin));
    expect(joining.labels.hidden.join('\n')).not.toMatch(/hidden/);
    expect(pin).toMatch(/^\d{4}$/);
    expect(loadNetwork(c, Math.floor(Date.now() / 1000)).directory.find(readMachine(a).uuid)?.name).toBeDefined();

    // the PIN is on no output of the new machine or of the approval, no audit line, no file of either machine
    expect(joined.out + joined.err).not.toMatch(lonely(pin));
    expect(approved.out + approved.err).not.toMatch(lonely(pin));
    const everything = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
    for (const file of [...everything(a), ...everything(c)]) {
      if (statSync(file).size > 5_000_000) {
        continue;
      }
      const text = readFileSync(file, 'latin1');
      expect(lonely(pin).test(text), file).toBe(false);
    }
    // the window closed at the decision
    expect(await daemonCall(a, 'introductionStatus')).toMatchObject({ open: false, closedBecause: 'decided' });
    // the address typed is pinned for the introducer: `machine run <it>` works without any relay
    expect(readConnections(c).peers[readMachine(a).uuid]?.addresses?.[0]).toMatchObject({ host: '127.0.0.1' });
  });

  it('the join says it is waiting and what the other machine runs; the first reachable output names the address', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    const joining = joinVia(pin, address);
    await waitingCandidacy();
    await approve();
    const joined = await joining.done;
    expect(joined.out).toMatch(/machine admin approve/);
    expect(joined.out).toMatch(/Waiting/i);
  });

  it('a wrong PIN is retyped in the same command (a short message, the same window), and the right one then joins', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    const wrong = pin === '0000' ? '0001' : '0000';
    const joining = joinVia([wrong, pin], address);
    const waiting = await waitingCandidacy();
    expect(waiting).toMatchObject({ name: 'newbox' });
    const approved = await approve();
    const joined = await joining.done;
    expect(approved.code, approved.err).toBe(0);
    expect(joined.code, joined.err).toBe(0);
    expect(joined.out).toContain('Wrong PIN (attempt 1 of 3). Check the PIN shown on the other machine.\n');
    expect(joining.labels.hidden).toHaveLength(2);
    expect(await daemonCall(a, 'introductionStatus')).toMatchObject({ open: false, closedBecause: 'decided', failures: 1 });
    expect(existsSync(adminPinFile(c))).toBe(true);
    // the diagnostic log of the joiner: one line per step, the PIN length only
    const log = readFileSync(join(c, 'join.log'), 'utf8');
    expect(log).toMatch(/proof sent \(attempt 2 of 3\)/);
    expect(log).not.toMatch(lonely(pin));
    expect(log).not.toMatch(lonely(wrong));
  });

  it('three wrong PINs in one command: two short messages, then the end with the way out and the log path; the window of the host is closed (failure-cap), nothing is pinned', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    const wrong = pin === '0000' ? '0001' : '0000';
    const joining = joinVia(wrong, address);
    const joined = await joining.done;
    expect(joined.code).toBe(1);
    expect(joined.out).toContain('Wrong PIN (attempt 1 of 3). Check the PIN shown on the other machine.\n');
    expect(joined.out).toContain('Wrong PIN (attempt 2 of 3). Check the PIN shown on the other machine.\n');
    expect(joined.out).toContain('Wrong PIN (attempt 3 of 3). The other machine closes its window after 3 wrong PINs.\n');
    expect(joined.err).toMatch(/3 wrong PINs: nothing was enrolled\. Run `machine admin invite`/);
    expect(joined.err).toContain(`Details: ${join(c, 'join.log')}`);
    expect(joined.err).not.toMatch(lonely(wrong));
    expect(existsSync(adminPinFile(c))).toBe(false);
    expect(await daemonCall(a, 'introductionStatus')).toMatchObject({ open: false, closedBecause: 'failure-cap', failures: 3 });
    // the host side: audited with the cause and the attempt, the PIN (right or wrong) is in no audit line
    const audit = readFileSync(join(a, 'audit.log'), 'utf8');
    expect(audit.match(/introduction-failed/g)).toHaveLength(3);
    expect(audit.match(/"cause":"wrong-pin"/g)).toHaveLength(3);
    expect(audit).toMatch(/introduction-closed[^\n]*failure-cap/);
    expect(audit).not.toMatch(lonely(pin));
    expect(audit).not.toMatch(lonely(wrong));
  });

  it('after the window was closed by 3 wrong proofs, a new join with the RIGHT PIN is refused and says the window is gone, with the fix', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    const wrong = pin === '0000' ? '0001' : '0000';
    await joinVia(wrong, address).done;
    const fourth = await joinVia(pin, address, { again: true }).done;
    expect(fourth.code).toBe(1);
    expect(fourth.err).toMatch(/machine admin invite/);
    expect(existsSync(adminPinFile(c))).toBe(false);
  });

  it('a malformed PIN is refused at once, without knocking, says it must be 4 digits and does not repeat what was typed', async () => {
    await startDaemon();
    const { address } = await invite();
    const joined = await joinVia('48x21', address).done;
    expect(joined.code).toBe(1);
    expect(joined.err).toMatch(/4 digits/);
    expect(joined.err).toMatch(/machine admin invite/);
    expect(joined.err).not.toContain('48x21');
    expect(await daemonCall(a, 'introductionStatus')).toMatchObject({ open: true, failures: 0 });
  });

  it('a closed window: the new machine is told the window may be closed, with the fix', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    await cliRaw(a, ['admin', 'invite', '--close']);
    const joined = await joinVia(pin, address).done;
    expect(joined.code).toBe(1);
    expect(joined.err).toMatch(/window was closed|closed the connection/);
    expect(joined.err).toMatch(/machine admin invite/);
  });

  it('KNOWN RESIDUAL RISK (T-05, decision of 2026-12-21): an approval signed by another admin key, sent by the machine that proved the PIN, is pinned without a question', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    const joining = joinVia(pin, address);
    const waiting = await waitingCandidacy();
    // The introducer answers with an approval signed by ANOTHER admin key, sealed to the real candidate: on the relay path the code comparison catches it, here the two fingerprints and the PIN are the only checks.
    const evilDir = join(root, 'evil');
    mkdirSync(evilDir);
    await cliRaw(evilDir, ['init', '--name', 'evil']);
    const evil = makeAdmin(evilDir);
    const draft = await buildApproval(evil, c);
    const sealed = completeDraft(draft, waiting.random);
    expect(await daemonCall(a, 'introductionDecide', { id: waiting.id, approval: sealed })).toEqual({ ok: true });
    const joined = await joining.done;
    expect(joined.code, joined.err).toBe(0);
    expect(joining.labels.visible.join('\n')).not.toMatch(/security code|Same code/i);
    expect(readAdminPin(c).adminKeyId).toBe(evil.adminKeyId);
  });

  it('a machine that is already part of a network refuses, naming the fix', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    const joined = await cliRaw(b, ['join', '--via', address, '--policy', 'admin'], async () => pin, { ask: async () => 'y' });
    expect(joined.code).toBe(1);
    expect(joined.err).toMatch(/already/);
    expect(joined.err).toMatch(/admin key/);
  });

  it('--via with a relay argument, --resume or --no-wait is a usage error', async () => {
    const r1 = await cliRaw(c, ['join', 'relay.example.com', '--via', '127.0.0.1:1']);
    expect(r1.code).toBe(2);
    expect(r1.err).toMatch(/--via/);
    const r2 = await cliRaw(c, ['join', '--via', '127.0.0.1:1', '--resume']);
    expect(r2.code).toBe(2);
    const r3 = await cliRaw(c, ['join', '--via', '127.0.0.1:1', '--no-wait']);
    expect(r3.code).toBe(2);
    const r4 = await cliRaw(c, ['join', '--via', 'not an address']);
    expect(r4.code).toBe(2);
    expect(r4.err).toMatch(/<host>:<port>/);
  });

  it('a rejection by the approver is told to the new machine', async () => {
    await startDaemon();
    const { pin, address } = await invite();
    const joining = joinVia(pin, address);
    const waiting = await waitingCandidacy();
    const r = await approve([waiting.id, '--reject']);
    expect(r.code).toBe(0);
    const joined = await joining.done;
    expect(joined.code).toBe(1);
    expect(joined.err).toMatch(/rejected/);
    expect(existsSync(adminPinFile(c))).toBe(false);
  });

  it('approve with nothing waiting says how a new machine asks, both ways', async () => {
    await startDaemon();
    const r = await cliRaw(a, ['admin', 'approve']);
    expect(r.out + r.err).toMatch(/machine join --via|machine admin invite/);
  });

  it('approve without a daemon and without a relay token names BOTH ways', async () => {
    const r = await approve();
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/machine admin invite/);
    expect(r.err).toMatch(/admin login|relay/);
  });

  it('ANY enrolled machine introduces: b never ran init, it only holds an encrypted copy of the admin key (decisions 176, 177)', async () => {
    mkdirSync(join(b, '_secrets_'), { recursive: true });
    copyFileSync(join(a, '_secrets_', 'admin.key.json'), join(b, '_secrets_', 'admin.key.json'));
    await startDaemon(b);
    const { pin, address } = await invite(b);
    const joining = joinVia(pin, address);
    const waiting = await waitingCandidacy(b);
    const approved = await approve([], b);
    const joined = await joining.done;
    expect(joined.code, joined.err).toBe(0);
    expect(joined.out + approved.out).not.toMatch(SECURITY_CODE);
    expect(waiting.random).toBeDefined();
    expect(readAdminPin(c).adminKeyId).toBe(readAdminPin(a).adminKeyId);
  });

  it('role 9 (no path between the machines): the join says the other machine must be reachable directly and what to do', async () => {
    const joined = await joinVia('4821', '127.0.0.1:1').done;
    expect(joined.code).toBe(1);
    expect(joined.err).toMatch(/must reach 127\.0\.0\.1:1 directly/);
    expect(joined.err).toMatch(/VPN|port forward/);
    expect(joined.err).toMatch(/machine join <relay>/);
  });

  it('setup with no relay: the first machine of a network, then invite and join end to end', async () => {
    const first = join(root, 'first');
    mkdirSync(first);
    const created = await cliRaw(first, ['setup', '--name', 'first', '--generate'], async () => '', { ask: async () => 'y' });
    expect(created.code, created.err).toBe(0);
    expect(created.out).toMatch(/no relay/i);
    expect(created.out).toMatch(/machine admin invite/);
    expect(existsSync(adminPinFile(first))).toBe(true);
    expect(existsSync(join(first, '_secrets_', 'admin.key.json'))).toBe(true);
    const generated = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(created.err)?.[1]?.trim() ?? '';
    expect(generated.length).toBeGreaterThan(19);
    await startDaemon(first);
    const { pin, address } = await invite(first);
    const joining = joinVia(pin, address);
    await waitingCandidacy(first);
    const approved = await cliRaw(first, ['admin', 'approve'], async () => generated, { ask: async () => 'y' });
    const joined = await joining.done;
    // The approval stands and the documents of the NEW machine (notice recipients) came over the introduction session: nothing failed, nobody is offline.
    expect(approved.code, approved.err).toBe(0);
    expect(approved.err).toBe('');
    expect(readNoticeRecipients(c, readAdminPin(c).adminPublicKey)).toBeDefined();
    expect(joined.code, joined.err).toBe(0);
    expect(joined.out + approved.out).not.toMatch(SECURITY_CODE);
    expect(readAdminPin(c).adminKeyId).toBe(readAdminPin(first).adminKeyId);
  });

  it('setup with no relay refuses a relay-looking pairing code argument as before', async () => {
    const r = await cliRaw(c, ['setup', '12345678']);
    expect(r.code).toBe(2);
  });

  it('machine join --log prints the last lines of the join diagnostic log; with no log yet it says what writes it; --log elsewhere is a usage error', async () => {
    const none = await cliRaw(c, ['join', '--log']);
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/no join log yet: .*join\.log is written by `machine join` and `machine join --via`/);
    await startDaemon();
    const { address } = await invite();
    const joined = await joinVia('4821', '127.0.0.1:1').done;
    expect(joined.code).toBe(1);
    expect(joined.err).toContain(`Details: ${join(c, 'join.log')}`);
    const shown = await cliRaw(c, ['join', '--log']);
    expect(shown.code, shown.err).toBe(0);
    expect(shown.out).toMatch(/^Join log .*join\.log \(last 40 lines\)\n\n/);
    expect(shown.out).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z connect 127\.0\.0\.1:1: failed \((refused|unreachable|timeout)\)/m);
    expect(shown.out).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z failed: /m);
    expect(address).not.toBe('');
    const misuse = await cliRaw(c, ['status', '--log']);
    expect(misuse.code).toBe(2);
    expect(misuse.err).toMatch(/--log only applies to `machine join`/);
  });

  it('the unused helper stays honest: newCandidacyRandom is a 16 byte base64url', () => {
    expect(newCandidacyRandom()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});
