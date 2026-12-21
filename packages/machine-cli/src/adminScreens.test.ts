import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { unlockAdminKey, WrongPassphraseError } from './admin.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, keyId, newCandidacyRandom } from '@wadeck-app/machine-core';
import { runApprove, type IntroductionSource } from './adminApprove.js';
import { runAdminInvite, type InviteAsk, type InviteDeps } from './adminInvite.js';
import { EXIT, type CommandContext, type Parsed } from './cliTypes.js';
import { exportMachineInfo } from './network.js';
import { makeAdmin, ok, type TestAdmin } from './testing.js';

// The exact text of the screens of `machine admin invite` and `machine admin approve` (UX 2026-12-21): a change that brings the wall of text back fails here.
// NOTHING is started: no daemon, no port, no relay, no terminal. The daemon client, the introduction source, the prompts and the clock are injected fakes
// (the files of two config dirs are the only I/O: the admin key and the identity of the candidate).

let root: string;
let adminDir: string;
let cand: string;
let admin: TestAdmin;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-screens-'));
  adminDir = join(root, 'admin');
  cand = join(root, 'cand');
  mkdirSync(adminDir);
  mkdirSync(cand);
  await ok(adminDir, ['init', '--name', 'desktop']);
  await ok(cand, ['init', '--name', 'newbox']);
  admin = makeAdmin(adminDir);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const FINGERPRINT = '442A-3747-AAAA-BBBB-CCCC-DDDD-EEEE-314C';
const OPENED = { ok: true, pin: '7008', minutes: 15, expiresAt: 2_000_000_000, addresses: ['192.168.1.220:47921', '10.8.0.2:47921'] };

/** The CLI context with captured output and a fake clock that never waits. */
function screen(args: Partial<Parsed> = {}) {
  const t = { out: '', err: '' };
  const controller = new AbortController();
  const ctx = {
    args: { json: false, ...args } as Parsed,
    rest: ['invite'],
    io: {
      stdout: (x: string) => (t.out += x),
      stderr: (x: string) => (t.err += x),
      timing: { pollIntervalMs: 0, nowMs: () => 0, signal: controller.signal, sleep: async () => undefined },
    },
    configDir: adminDir,
    env: {},
    fail: (message: string, code: number = EXIT.failure) => {
      t.err += `[fail] ${message}\n`;
      return code;
    },
    emit: (_value: unknown, text: string) => {
      t.out += text;
    },
  } as unknown as CommandContext;
  return { t, ctx, controller };
}

/** A daemon that answers the scripted statuses in order (the last one repeats): no socket. */
const fakeDaemon = (statuses: unknown[], opened: unknown = OPENED): NonNullable<InviteDeps['call']> => {
  let i = 0;
  return (async (_dir: string, command: string) => {
    if (command === 'introductionOpen') return opened;
    if (command === 'introductionStatus') return statuses[Math.min(i++, statuses.length - 1)];
    if (command === 'introductionClose') return { ok: true, open: false, closedBecause: 'closed' };
    throw new Error(`unexpected daemon command ${command}`);
  }) as NonNullable<InviteDeps['call']>;
};
const forbiddenAsk: InviteAsk = {
  prompt: async () => {
    throw new Error('no prompt expected');
  },
  ask: async () => {
    throw new Error('no question expected');
  },
};

describe('screen: machine admin invite', () => {
  // The PIN block (title, PIN, fingerprint) is the one thing on stderr: the PIN never reaches stdout, a log or a file.
  const ERR = `\n  Introduction window open for 15 minutes\n\n      PIN           7008\n      Fingerprint   ${FINGERPRINT}\n`;
  const RUN = '\n  On the new machine, run:\n\n      machine join --via 192.168.1.220:47921\n\n  Type the PIN there only if the fingerprint it shows is identical.\n';

  it('--no-wait: the PIN block on stderr, the join instruction and the next step on stdout, nothing else', async () => {
    const { t, ctx } = screen({ noWait: true });
    const code = await runAdminInvite(ctx, forbiddenAsk, { call: fakeDaemon([]), fingerprint: () => FINGERPRINT });
    expect(code).toBe(EXIT.ok);
    expect(t.err).toBe(ERR);
    expect(t.out).toBe(RUN + '\n  Then, here:  machine admin approve\n');
    expect(t.out).not.toContain('7008');
  });

  it('waiting: the same blocks, then one waiting line, then one closing line', async () => {
    const { t, ctx } = screen();
    const code = await runAdminInvite(ctx, forbiddenAsk, { call: fakeDaemon([{ ok: true, open: false, closedBecause: 'decided' }]), fingerprint: () => FINGERPRINT });
    expect(code).toBe(EXIT.ok);
    expect(t.err).toBe(ERR);
    expect(t.out).toBe(RUN + '\n  Waiting for the new machine...   (Ctrl-C closes the window)\n\n  [ok] window closed\n');
  });

  it('no usable address: the warning of the daemon first, then a placeholder', async () => {
    const { t, ctx } = screen({ noWait: true });
    await runAdminInvite(ctx, forbiddenAsk, { call: fakeDaemon([], { ...OPENED, addresses: [], addressProblem: 'no LAN address found: pass --advertise <host:port> to the daemon' }), fingerprint: () => FINGERPRINT });
    expect(t.out).toBe(
      '\n  [warn] no LAN address found: pass --advertise <host:port> to the daemon\n' +
        '\n  On the new machine, run:\n\n      machine join --via <host:port of this machine>\n\n  Type the PIN there only if the fingerprint it shows is identical.\n' +
        '\n  Then, here:  machine admin approve\n',
    );
  });

  it('a window that ran out says so with the fix, in one line', async () => {
    const timeout = screen();
    expect(await runAdminInvite(timeout.ctx, forbiddenAsk, { call: fakeDaemon([{ ok: true, open: false, closedBecause: 'timeout' }]), fingerprint: () => FINGERPRINT })).toBe(EXIT.failure);
    expect(timeout.t.out.split('\n').at(-2)).toBe('  [warn] the window ran out after 15 minutes with no decision: nothing was enrolled. Run `machine admin invite` again when the new machine is ready');
  });
});

/** The candidate of an introduction window, as the daemon lists it. */
function introduction(random: string, seen: { decided: unknown[]; delivered: number }): IntroductionSource {
  const i = exportMachineInfo(cand);
  return {
    async list() {
      return { candidacies: [{ id: 'cand-1', name: i.name, hostname: 'newbox.lan', observedIp: '192.168.1.9', identityPublicKey: i.identityPublicKey, random, uuid: i.uuid, createdAt: 1_999_999_000, expiresAt: 2_000_000_600, status: 'pending', source: 'introduction' }] };
    },
    async decide(_id, decision) {
      seen.decided.push(decision);
    },
    async deliver() {
      seen.delivered += 1;
    },
    async finish() {},
  };
}

describe('screen: machine admin invite, what Ctrl-C loses', () => {
  const pending = (connected: boolean) => ({ ok: true, open: true, failures: 0, candidate: { id: 'cand-1', name: 'newbox', hostname: 'newbox.lan', address: '192.168.1.9', connected, fingerprint: FINGERPRINT, status: 'pending' } });
  const closed = { ok: true, open: false, closedBecause: 'decided' };

  it('Ctrl-C with a candidate that waits: ONE line says it was not approved and must join again', async () => {
    const { t, ctx, controller } = screen();
    (ctx.io.timing as unknown as { sleep: () => Promise<void> }).sleep = async () => controller.abort();
    expect(await runAdminInvite(ctx, forbiddenAsk, { call: fakeDaemon([pending(false)]), fingerprint: () => FINGERPRINT })).toBe(EXIT.ok);
    expect(t.out.endsWith('\n  Window closed. newbox was not approved: it must run `machine join` again.\n')).toBe(true);
    expect(t.out).not.toContain('[ok] the window is closed (Ctrl-C)');
  });

  it('Ctrl-C with nobody waiting keeps the plain closing line', async () => {
    const { t, ctx, controller } = screen();
    (ctx.io.timing as unknown as { sleep: () => Promise<void> }).sleep = async () => controller.abort();
    await runAdminInvite(ctx, forbiddenAsk, { call: fakeDaemon([{ ok: true, open: true, failures: 0 }]), fingerprint: () => FINGERPRINT });
    expect(t.out.endsWith('\n  [ok] the window is closed (Ctrl-C)\n')).toBe(true);
  });

  it('a refused approval in the foreground: Ctrl-C here closes the window, the commands are for ANOTHER terminal', async () => {
    const { t, ctx } = screen();
    const seen = { decided: [] as unknown[], delivered: 0 };
    const ask: InviteAsk = { prompt: async () => '', ask: forbiddenAsk.ask };
    await runAdminInvite(ctx, ask, { call: fakeDaemon([pending(true), closed]), fingerprint: () => FINGERPRINT, introduction: introduction(newCandidacyRandom(), seen) });
    expect(t.out).toContain(
      '\n  [warn] not approved: no passphrase typed. Nothing was signed or sent\n\n  Ctrl-C here closes the window and the new machine must join again; to decide later run this in ANOTHER terminal:\n\n      machine admin approve cand-1\n      machine admin approve cand-1 --reject\n',
    );
    expect(t.out).not.toContain('The window stays open');
  });
});

describe('screen: the approval (admin approve and the foreground of admin invite)', () => {
  const run = async (passphrase: () => Promise<string>) => {
    const said: string[] = [];
    const prompts: string[] = [];
    const seen = { decided: [] as unknown[], delivered: 0 };
    const random = newCandidacyRandom();
    const outcome = await runApprove(adminDir, {
      introduction: introduction(random, seen),
      reject: false,
      prompt: async (label) => (prompts.push(label), passphrase()),
      say: (x) => said.push(x),
      now: () => 1_999_999_100,
    }).then(
      (r) => r,
      (e: Error) => e,
    );
    return { text: said.join(''), prompts, seen, outcome, random };
  };
  const fingerprint = (): string => formatFullKeyFingerprint(keyId(exportMachineInfo(cand).identityPublicKey));

  const DETAIL = (fp: string): string => `\n  New machine   newbox   (192.168.1.9)\n\n      Fingerprint   ${fp}\n\n  It must read the same on "newbox".\n\n`;

  it('before the passphrase: who, the fingerprint on its own line, what to check, ONE prompt; no y/N', async () => {
    const r = await run(async () => '');
    expect(r.text).toBe(DETAIL(fingerprint()));
    // The only question is the hidden passphrase prompt of the key itself.
    expect(r.prompts).toEqual(['  Admin passphrase (Enter alone cancels): ']);
  });

  it('empty answer: refused with one line, nothing decided', async () => {
    const r = await run(async () => '');
    expect(r.outcome).toBeInstanceOf(Error);
    expect((r.outcome as Error).message).toBe('not approved: no passphrase typed. Nothing was signed or sent');
    expect(r.seen.decided).toEqual([]);
  });

  it('Ctrl-C: refused with one line, nothing decided', async () => {
    const r = await run(async () => {
      throw new Error('cancelled: no passphrase was entered');
    });
    expect((r.outcome as Error).message).toBe('not approved: cancelled. Nothing was signed or sent');
    expect(r.seen.decided).toEqual([]);
  });

  // User principle 2026-11-15: a wrong confirmation asks again, it never ends the command (3 attempts in all).
  const answers = (...list: string[]) => {
    let i = 0;
    return async () => list[Math.min(i++, list.length - 1)] as string;
  };

  it('wrong passphrase: ONE short line, the same question again, then the approval goes through', async () => {
    const r = await run(answers('not the passphrase at all', admin.passphrase));
    expect(r.outcome).toMatchObject({ kind: 'approved' });
    expect(r.prompts).toHaveLength(2);
    expect(r.prompts[1]).toBe(r.prompts[0]);
    expect(r.text).toBe(DETAIL(fingerprint()) + '  Wrong passphrase (attempt 1 of 3).\n' + '\n  Approved: "newbox"\n' + '\n  Delivering to newbox...\n' + '\n  [ok] no other peer to inform\n  [ok] request notices list delivered directly to newbox\n');
  });

  it('wrong passphrase 3 times: two retry lines, then the error (the caller prints the later instructions), nothing decided', async () => {
    const r = await run(answers('wrong one', 'wrong two', 'wrong three'));
    expect(r.prompts).toHaveLength(3);
    expect(r.text).toBe(DETAIL(fingerprint()) + '  Wrong passphrase (attempt 1 of 3).\n  Wrong passphrase (attempt 2 of 3).\n');
    expect((r.outcome as Error).message).toMatch(/^admin key file: wrong passphrase or damaged key file \(.*admin\.key\.json\)$/);
    expect(r.seen.decided).toEqual([]);
  });

  it('Enter alone at the second attempt still cancels', async () => {
    const r = await run(answers('wrong one', ''));
    expect(r.prompts).toHaveLength(2);
    expect((r.outcome as Error).message).toBe('not approved: no passphrase typed. Nothing was signed or sent');
  });

  it('an id the window no longer lists: the window is closed, with the fix in 2 short lines', async () => {
    const seen = { decided: [] as unknown[], delivered: 0 };
    const intro = { ...introduction(newCandidacyRandom(), seen), list: async () => ({ candidacies: [] }) };
    const e = await runApprove(adminDir, { introduction: intro, id: 'cand-1', reject: false, prompt: async () => 'x', say: () => undefined, now: () => 1_999_999_100 }).catch((x: Error) => x);
    expect((e as Error).message).toBe('the window is closed (Ctrl-C or timeout).\nRun `machine admin invite` again, then `machine join` on the new machine.');
  });

  it('a damaged key file is not a wrong passphrase: no retry, the file error as is', async () => {
    const file = join(adminDir, '_secrets_', 'admin.key.json');
    const envelope = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...envelope, v: 9 }));
    const r = await run(answers('whatever'));
    expect(r.prompts.length).toBeLessThanOrEqual(1);
    expect(r.text).not.toContain('Wrong passphrase');
    expect((r.outcome as Error).message).toMatch(/unsupported format version 9/);
    // The unlock itself tells the two causes apart.
    const damaged = await unlockAdminKey(adminDir, async () => 'whatever').catch((e: Error) => e);
    expect(damaged).not.toBeInstanceOf(WrongPassphraseError);
    writeFileSync(file, JSON.stringify(envelope));
    expect(await unlockAdminKey(adminDir, async () => 'not the passphrase at all').catch((e: Error) => e)).toBeInstanceOf(WrongPassphraseError);
  });

  it('correct passphrase (introduction): ONE approval line and no security code (user decision 2026-12-21), then the delivery report', async () => {
    const r = await run(async () => admin.passphrase);
    expect(r.outcome).toMatchObject({ kind: 'approved' });
    expect(r.seen.decided).toHaveLength(1);
    expect(r.text).toBe(
      DETAIL(fingerprint()) +
        '\n  Approved: "newbox"\n' +
        // The report of what was sent to the other machines (not part of the approval prompt).
        '\n  Delivering to newbox...\n' +
        '\n  [ok] no other peer to inform\n  [ok] request notices list delivered directly to newbox\n',
    );
  });

  it('the progress line is printed BEFORE the delivery starts (a wait longer than 1 s shows feedback at once)', async () => {
    const log: string[] = [];
    const seen = { decided: [] as unknown[], delivered: 0 };
    const base = introduction(newCandidacyRandom(), seen);
    const intro: IntroductionSource = {
      ...base,
      async deliver() {
        log.push('<delivery starts>');
        await new Promise((resolve) => setTimeout(resolve, 20));
        log.push('<delivery done>');
      },
    };
    await runApprove(adminDir, { introduction: intro, reject: false, prompt: async () => admin.passphrase, say: (x) => log.push(x), now: () => 1_999_999_100 });
    const text = log.join('');
    expect(text.indexOf('  Delivering to newbox...\n')).toBeGreaterThan(text.indexOf('  Approved: "newbox"'));
    expect(text.indexOf('  Delivering to newbox...\n')).toBeLessThan(text.indexOf('<delivery starts>'));
    expect(text.indexOf('<delivery done>')).toBeLessThan(text.indexOf('[ok] no other peer to inform'));
  });
});
