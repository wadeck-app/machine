import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { formatFullKeyFingerprint, introductionMinutes, keyId } from '@wadeck-app/machine-core';
import { exportMachineInfo } from './network.js';
import { makeCommands } from './commands.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { clockText } from './humanTime.js';
import { realTiming } from './join.js';
import type { IntroductionOpenAnswer, IntroductionStatusAnswer } from './introductionService.js';
import { appVersion } from './version.js';

// `machine admin invite [--minutes n] [--no-wait] | --close` (relay-free.md 3.1, 3.2): a human on a machine of the network opens the introduction window of its daemon,
// the PIN (4 digits) is printed ONCE on the terminal channel (stderr, like a generated passphrase: a redirected stdout never holds it), the command stays until the window ends
// (Ctrl-C closes it). The PIN is void after 3 wrong proofs, at the first decision and at the end of the window (15 minutes at most). The command signs nothing and creates no right: `machine admin approve` does, with the admin passphrase.

type Refusal = { ok: false; reason: string; message: string };

/** One local API command of the daemon of this machine. A daemon older than this CLI is named as such. */
export async function daemonCall<T>(configDir: string, command: string, payload?: unknown): Promise<T | Refusal> {
  try {
    const client = createDaemonClient({ configDir, commands: makeCommands(configDir, appVersion) }) as unknown as { send(command: string, payload?: unknown): Promise<unknown> };
    return (await client.send(command, payload)) as T;
  } catch (e) {
    const old = /Unknown command/.test((e as Error).message) ? ': the running daemon is older than this CLI, run `machine cli update` and restart it (`machine stop`, then `machine daemon`)' : '';
    return { ok: false, reason: 'daemon-error', message: `the daemon of this machine could not answer \`${command}\` (${(e as Error).message})${old}` };
  }
}

const describeEnd = (status: Extract<IntroductionStatusAnswer, { ok: true }>, minutes: number): { text: string; code: number } => {
  switch (status.closedBecause) {
    case 'decided':
      return { text: '[ok] the window is closed: the new machine was answered. It now shows a security code: compare it with the one `machine admin approve` printed here\n', code: EXIT.ok };
    case 'closed':
      return { text: '[ok] the window is closed\n', code: EXIT.ok };
    case 'timeout':
      return { text: `[warn] the window ran out after ${minutes} minutes with no decision: nothing was enrolled. Run \`machine admin invite\` again when the new machine is ready\n`, code: EXIT.failure };
    case 'failure-cap':
      return { text: '[error] the window was closed after 3 wrong proofs (a wrong PIN typed three times, or something on the network guessing): the PIN is void. See the audit log (`machine log`, introduction-failed). Run `machine admin invite` again for a new window and a new PIN\n', code: EXIT.failure };
    default:
      return { text: '[warn] the window ended because the daemon stopped: nothing was enrolled. Start the daemon and run `machine admin invite` again\n', code: EXIT.failure };
  }
};

export async function runAdminInvite(ctx: CommandContext): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  if (rest[1] !== undefined) return fail(`unexpected argument "${rest[1]}" for \`machine admin invite\`: usage: machine admin invite [--minutes <1..15>] [--no-wait] | machine admin invite --close`, EXIT.usage);
  const say = args.json ? io.stderr : io.stdout;

  if (args.closeWindow === true) {
    if (args.minutes !== undefined || args.noWait) return fail('--close takes no other option: it closes the window that is open', EXIT.usage);
    const closed = await daemonCall<IntroductionStatusAnswer>(configDir, 'introductionClose');
    if (!closed.ok) return fail(closed.message);
    emit({ open: false }, closed.closedBecause === 'closed' ? '[ok] the introduction window is closed\n' : '[info] no introduction window was open: nothing to close\n');
    return EXIT.ok;
  }

  let minutes: number | undefined;
  if (args.minutes !== undefined) {
    minutes = /^\d+$/.test(args.minutes) ? Number(args.minutes) : Number.NaN;
    const checked = introductionMinutes(minutes);
    if (!checked.ok) return fail(checked.message, EXIT.usage);
  }
  const opened = await daemonCall<IntroductionOpenAnswer>(configDir, 'introductionOpen', minutes === undefined ? {} : { minutes });
  if (!opened.ok) return fail(opened.message);

  const now = Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const first = opened.addresses[0];
  // The FULL fingerprint of the key this daemon presents in TLS (decision #396): the joining machine shows the key it really received, and the human compares the two before typing the PIN.
  const fingerprint = formatFullKeyFingerprint(keyId(exportMachineInfo(configDir).identityPublicKey));
  // The PIN goes to stderr only (never stdout, never a log, never a file): it is the one thing that lets a stranger knock.
  io.stderr(`\nIntroduction PIN (shown once; valid ${opened.minutes} minutes at most, for ONE new machine, void after 3 wrong tries; type it on the new machine when it asks):\n\n  ${opened.pin}\n\n`);
  emit(
    { open: true, fingerprint, minutes: opened.minutes, expiresAt: opened.expiresAt, addresses: opened.addresses, ...(opened.addressProblem !== undefined ? { addressProblem: opened.addressProblem } : {}) },
    `[ok] introduction window open for ${opened.minutes} minutes (until ${clockText(opened.expiresAt, now)}); it closes at the first decision, at the end of the time, or with \`machine admin invite --close\`\n` +
      (opened.addresses.length > 0 ? `this machine can be reached at: ${opened.addresses.join(', ')}\n` : '') +
      `key fingerprint: ${fingerprint}\n  the new machine shows the fingerprint of the key it received: type the PIN there only if it reads exactly the same (otherwise another machine answered: Ctrl-C)\n` +
      (opened.addressProblem !== undefined ? `[warn] ${opened.addressProblem}\n` : '') +
      `on the NEW machine run: machine join --via ${first ?? '<host:port of this machine>'}\n` +
      'then, here, run: machine admin approve (it asks the admin passphrase and shows the security code to compare)\n',
  );
  if (args.noWait) return EXIT.ok;

  // Stay until the window ends: Ctrl-C closes it, never leaves it open behind the person's back.
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  const timing = io.timing ?? { ...realTiming(), signal: controller.signal, pollIntervalMs: 1000 };
  if (io.timing === undefined) process.once('SIGINT', onSigint);
  say('waiting for the new machine (Ctrl-C closes the window)...\n');
  let announced: string | undefined;
  try {
    for (;;) {
      if (timing.signal?.aborted) {
        await daemonCall(configDir, 'introductionClose');
        say('[ok] the window is closed (Ctrl-C)\n');
        return EXIT.ok;
      }
      const status = await daemonCall<IntroductionStatusAnswer>(configDir, 'introductionStatus');
      if (!status.ok) return fail(`${status.message}. The window may still be open: \`machine admin invite --close\` closes it`);
      if (status.candidate !== undefined && announced !== status.candidate.id) {
        announced = status.candidate.id;
        say(`[info] "${status.candidate.name}" (${status.candidate.hostname}) knocked from ${status.candidate.address}: run \`machine admin approve\` here\n`);
      }
      if (!status.open) {
        const end = describeEnd(status, opened.minutes);
        say(end.text);
        return end.code;
      }
      await timing.sleep(timing.pollIntervalMs, timing.signal);
    }
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}
