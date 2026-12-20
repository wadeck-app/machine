import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { formatFullKeyFingerprint, introductionMinutes, keyId } from '@wadeck-app/machine-core';
import { runApprove } from './adminApprove.js';
import type { Prompt } from './admin.js';
import { introductionSourceVia } from './introductionSource.js';
import { exportMachineInfo } from './network.js';
import { makeCommands } from './commands.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { clockText } from './humanTime.js';
import { realTiming } from './join.js';
import type { IntroductionOpenAnswer, IntroductionStatusAnswer } from './introductionService.js';
import { appVersion } from './version.js';

// `machine admin invite [--minutes n] [--no-wait] | --close` (relay-free.md 3.1, 3.2): a human on a machine of the network opens the introduction window of its daemon,
// the PIN (4 digits) is printed ONCE on the terminal channel (stderr, like a generated passphrase: a redirected stdout never holds it), the command stays until the window ends
// (Ctrl-C closes it). The PIN is void after 3 wrong proofs, at the first decision and at the end of the window (15 minutes at most). In the foreground (#398) the candidate that proved the PIN is shown
// and approved RIGHT HERE with the very code of `machine admin approve` (y/N with the key fingerprint to compare, then the admin passphrase): the signature is the admin's, this command only asks for it.
// With --no-wait it signs nothing: `machine admin approve` does.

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

const describeEnd = (status: Extract<IntroductionStatusAnswer, { ok: true }>, minutes: number, approvedHere: boolean): { text: string; code: number } => {
  switch (status.closedBecause) {
    case 'decided':
      return { text: '[ok] the window is closed: the new machine was answered. It now shows a security code: compare it with the one ' + (approvedHere ? 'printed above' : '`machine admin approve` printed here') + '\n', code: EXIT.ok };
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

/** The hidden passphrase prompt and the visible y/N question of this command (already bound by the prompt time limit): the approval asked in the foreground uses them. */
export interface InviteAsk {
  prompt: Prompt;
  ask: (label: string) => Promise<string>;
}

const connectionsText = (n: number): string => `${n} connection${n === 1 ? '' : 's'}`;

export async function runAdminInvite(ctx: CommandContext, asking: InviteAsk): Promise<number> {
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
    { open: true, fingerprint, minutes: opened.minutes, expiresAt: opened.expiresAt, addresses: opened.addresses, ...(opened.addressProblem !== undefined ? { addressProblem: opened.addressProblem } : {}), ...(opened.discoveryNote !== undefined ? { discoveryNote: opened.discoveryNote } : {}) },
    `[ok] introduction window open for ${opened.minutes} minutes (until ${clockText(opened.expiresAt, now)}); it closes at the first decision, at the end of the time, or with \`machine admin invite --close\`\n` +
      (opened.addresses.length > 0 ? `this machine can be reached at: ${opened.addresses.join(', ')}\n` : '') +
      `key fingerprint: ${fingerprint}\n  the new machine shows the fingerprint of the key it received: type the PIN there only if it reads exactly the same (otherwise another machine answered: Ctrl-C)\n` +
      (opened.addressProblem !== undefined ? `[warn] ${opened.addressProblem}\n` : '') +
      (opened.discoveryNote !== undefined ? `[warn] ${opened.discoveryNote}\n` : '') +
      `on the NEW machine run: machine join --via ${first ?? '<host:port of this machine>'}\n` +
      (args.noWait ? 'then, here, run: machine admin approve (it asks the admin passphrase and shows the security code to compare)\n' : 'when the new machine has proven the PIN it is shown here, with its key fingerprint: answer here (y/N, then the admin passphrase)\n'),
  );
  if (args.noWait) return EXIT.ok;

  // Stay until the window ends: Ctrl-C closes it, never leaves it open behind the person's back.
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  const timing = io.timing ?? { ...realTiming(), signal: controller.signal, pollIntervalMs: 1000 };
  if (io.timing === undefined) process.once('SIGINT', onSigint);
  say('waiting for the new machine (Ctrl-C closes the window)...\n');
  // The candidate already offered for approval (never asked twice: a refusal, a timeout or an error is final for that candidate, `machine admin approve` stays for it).
  let offered: string | undefined;
  let approvedHere = false;
  let distributionFailed = false;
  let idle = 0;
  try {
    for (;;) {
      if (timing.signal?.aborted) {
        await daemonCall(configDir, 'introductionClose');
        say('[ok] the window is closed (Ctrl-C)\n');
        return EXIT.ok;
      }
      const status = await daemonCall<IntroductionStatusAnswer>(configDir, 'introductionStatus');
      if (!status.ok) return fail(`${status.message}. The window may still be open: \`machine admin invite --close\` closes it`);
      // Review L3: connections that reached the window and wait for a PIN hold a slot of a small pool: the person sees them, and can tell a joiner that hesitates from a stranger.
      const waiting = status.idleGuests ?? 0;
      if (waiting !== idle) {
        if (waiting > 0) say(`[info] ${connectionsText(waiting)} waiting for a PIN (a new machine shows the fingerprint above and waits for the PIN to be typed; anything else that is not yours: \`machine admin invite --close\`)\n`);
        else if (status.candidate === undefined) say('[info] no connection waiting for a PIN\n');
        idle = waiting;
      }
      if (status.open && status.candidate !== undefined && status.candidate.status === 'pending' && status.candidate.connected && offered !== status.candidate.id) {
        offered = status.candidate.id;
        say('\n[info] a new machine proved the PIN: compare what follows with what it printed\n');
        const outcome = await offerApproval(ctx, asking, status.candidate.id, timing.signal);
        if (outcome === 'approved') approvedHere = true;
        else if (outcome === 'distribution-failed') {
          approvedHere = true;
          distributionFailed = true;
        }
        continue;
      }
      if (!status.open) {
        const end = describeEnd(status, opened.minutes, approvedHere);
        say(end.text);
        return distributionFailed && end.code === EXIT.ok ? EXIT.failure : end.code;
      }
      await timing.sleep(timing.pollIntervalMs, timing.signal);
    }
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}

type Offer = 'approved' | 'distribution-failed' | 'not-approved';

/** Resolves when the signal fires (Ctrl-C), whatever a question that was open says afterwards. */
const abortedOf = (signal: AbortSignal | undefined): Promise<'aborted'> => new Promise((resolve) => (signal === undefined ? undefined : signal.aborted ? resolve('aborted') : signal.addEventListener('abort', () => resolve('aborted'), { once: true })));

/**
 * The approval of the candidate in the foreground (#398): the very code of `machine admin approve <id>` (details with the key fingerprint, the y/N question that repeats it,
 * the admin passphrase, the signature, the security code, the documents for the other machines). Any failure (an answer n, no terminal, a time-out, a wrong passphrase, a candidate that left)
 * is printed with its cause and its way out and does NOT close the window: `machine admin approve` stays for that candidate.
 */
async function offerApproval(ctx: CommandContext, asking: InviteAsk, id: string, signal: AbortSignal | undefined): Promise<Offer> {
  const { args, io, configDir } = ctx;
  const say = args.json ? io.stderr : io.stdout;
  const clock = () => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const approval = runApprove(configDir, {
    introduction: introductionSourceVia(configDir),
    id,
    ...(args.relay !== undefined ? { relayUrl: args.relay } : {}),
    reject: false,
    verbose: args.verbose,
    headers: true,
    prompt: asking.prompt,
    ask: asking.ask,
    say,
    now: clock,
  });
  try {
    const result = await Promise.race([approval, abortedOf(signal)]);
    if (result === 'aborted') {
      // The question may still be open on the terminal: the window is closed by the caller, so a late answer is refused by the daemon (no window).
      approval.catch(() => undefined);
      return 'not-approved';
    }
    if (result.kind !== 'approved') return 'not-approved';
    if (result.distribution.formatted.err) io.stderr(result.distribution.formatted.err);
    return result.distribution.formatted.failed ? 'distribution-failed' : 'approved';
  } catch (e) {
    say(`[warn] ${(e as Error).message}\nThe window stays open (Ctrl-C closes it): \`machine admin approve ${id}\` approves this machine later in a terminal, \`machine admin approve ${id} --reject\` rejects it\n`);
    return 'not-approved';
  }
}
