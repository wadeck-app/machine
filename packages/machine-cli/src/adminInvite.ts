import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { formatFullKeyFingerprint, introductionMinutes, keyId, printableAscii } from '@wadeck-app/machine-core';
import { runApprove, type IntroductionSource } from './adminApprove.js';
import type { Prompt } from './admin.js';
import { introductionSourceVia } from './introductionSource.js';
import { exportMachineInfo } from './network.js';
import { makeCommands } from './commands.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { realTiming } from './join.js';
import { REFUSAL_TEXT, type IntroductionEvent, type IntroductionFailureCause, type IntroductionOpenAnswer, type IntroductionStatusAnswer } from './introductionService.js';
import { appVersion } from './version.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

// `machine admin invite [--minutes n] [--no-wait] | --close` (relay-free.md 3.1, 3.2): a human on a machine of the network opens the introduction window of its daemon,
// the PIN (4 digits) is printed ONCE on the terminal channel (stderr, like a generated passphrase: a redirected stdout never holds it), the command stays until the window ends
// (Ctrl-C closes it). The PIN is void after 3 wrong proofs, at the first decision and at the end of the window (15 minutes at most). In the foreground (#398) the candidate that proved the PIN is shown
// and approved RIGHT HERE with the very code of `machine admin approve` (the candidate with its key fingerprint, then ONLY the admin passphrase: typing it approves, an empty answer or Ctrl-C refuses): the signature is the admin's, this command only asks for it.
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

const describeEnd = (status: Extract<IntroductionStatusAnswer, { ok: true }>, minutes: number): { text: string; code: number } => {
  switch (status.closedBecause) {
    case 'decided':
      return { text: '\n  [ok] window closed\n', code: EXIT.ok };
    case 'closed':
      return { text: '\n  [ok] the window is closed\n', code: EXIT.ok };
    case 'timeout':
      return { text: `\n  [warn] the window ran out after ${minutes} minutes with no decision: nothing was enrolled. Run \`machine admin invite\` again when the new machine is ready\n`, code: EXIT.failure };
    case 'failure-cap':
      return { text: '\n  [error] the window was closed after 3 wrong proofs (a wrong PIN typed three times, or something on the network guessing): the PIN is void. See the audit log (`machine log`, introduction-failed). Run `machine admin invite` again for a new window and a new PIN\n', code: EXIT.failure };
    default:
      return { text: '\n  [warn] the window ended because the daemon stopped: nothing was enrolled. Start the daemon and run `machine admin invite` again\n', code: EXIT.failure };
  }
};

/** The hidden passphrase prompt and the visible question line of this command (already bound by the prompt time limit): the approval asked in the foreground uses them. */
export interface InviteAsk {
  prompt: Prompt;
  ask: (label: string) => Promise<string>;
}

/** What `runAdminInvite` reaches outside itself: the daemon of this machine (local socket) and the key of this machine. Tests inject fakes: the screens are tested with no daemon, no port, no terminal. */
export interface InviteDeps {
  /** One local API command of the daemon. Default: the real daemon client (`daemonCall`). */
  call?: <T>(configDir: string, command: string, payload?: unknown) => Promise<T | Refusal>;
  /** The window of the daemon as the approval reads it. Default: `introductionSourceVia`. */
  introduction?: IntroductionSource;
  /** The full fingerprint of the key this machine presents in TLS. Default: read from the identity of `configDir`. */
  fingerprint?: () => string;
}

const CAUSE_TEXT: Record<IntroductionFailureCause, string> = {
  'wrong-pin': 'wrong PIN',
  'old-introduction-version': 'the other machine runs an older version of machine',
  timeout: 'no proof within the time limit',
  malformed: 'malformed data',
  'connection-closed': 'connection closed before the proof was complete',
};

/** One line per event of the window: the time, the address, what happened. Never a PIN: the daemon does not know the ones typed. */
export function eventLine(e: IntroductionEvent): string {
  const attempt = e.attempt !== undefined ? ` (attempt ${e.attempt} of 3)` : '';
  const what =
    e.kind === 'scan' ? 'looked for this machine on the network'
    : e.kind === 'connected' ? 'connected'
    : e.kind === 'wrong-pin' ? `wrong PIN${attempt}`
    : e.kind === 'accepted' ? `PIN accepted: ${e.name ?? 'unnamed'}`
    : e.kind === 'refused' ? `refused: ${REFUSAL_TEXT[e.refusal ?? 'closed']}`
    : `proof failed: ${CAUSE_TEXT[e.cause ?? 'connection-closed']}${attempt}`;
  return `  ${new Date(e.atMs).toTimeString().slice(0, 8)}   ${e.address}   ${what}\n`;
}

export async function runAdminInvite(ctx: CommandContext, asking: InviteAsk, deps: InviteDeps = {}): Promise<number> {
  const call = deps.call ?? daemonCall;
  const { args, rest, io, configDir, fail, emit } = ctx;
  if (rest[1] !== undefined) {
    return usageFail(ctx, arityProblem('admin invite', '', undefined, rest[1], 'usage: machine admin invite [--minutes <1..15>] [--no-wait] | machine admin invite --close'));
  }
  const say = args.json ? io.stderr : io.stdout;

  if (args.closeWindow === true) {
    if (args.minutes !== undefined || args.noWait) {
      return usageFail(ctx, problem('--close takes no other option: it closes the window that is open.', 'machine admin invite --close'));
    }
    const closed = await call<IntroductionStatusAnswer>(configDir, 'introductionClose');
    if (!closed.ok) {
      return fail(closed.message);
    }
    emit({ open: false }, closed.closedBecause === 'closed' ? '[ok] the introduction window is closed\n' : '[info] no introduction window was open: nothing to close\n');
    return EXIT.ok;
  }

  let minutes: number | undefined;
  if (args.minutes !== undefined) {
    minutes = /^\d+$/.test(args.minutes) ? Number(args.minutes) : Number.NaN;
    const checked = introductionMinutes(minutes);
    if (!checked.ok) {
      return usageFail(ctx, problem(checked.message.replace(/\.?$/, '.'), 'machine admin invite --minutes 10'));
    }
  }
  const opened = await call<IntroductionOpenAnswer>(configDir, 'introductionOpen', minutes === undefined ? {} : { minutes });
  if (!opened.ok) {
    return fail(opened.message);
  }

  const first = opened.addresses[0];
  // The FULL fingerprint of the key this daemon presents in TLS (decision #396): the joining machine shows the key it really received, and the human compares the two before typing the PIN.
  const fingerprint = (deps.fingerprint ?? (() => formatFullKeyFingerprint(keyId(exportMachineInfo(configDir).identityPublicKey))))();
  // The PIN goes to stderr only (never stdout, never a log, never a file): it is the one thing that lets a stranger knock. The block that holds it (title, PIN, fingerprint) stays together on stderr;
  // the rest is on stdout. The two values to act on sit alone on their line (the safety rules are in `machine admin invite --help` and relay-free.md).
  io.stderr(`\n  Introduction window open for ${opened.minutes} minute${opened.minutes === 1 ? '' : 's'}\n\n      PIN           ${opened.pin}\n      Fingerprint   ${fingerprint}\n`);
  emit(
    { open: true, fingerprint, minutes: opened.minutes, expiresAt: opened.expiresAt, addresses: opened.addresses, ...(opened.addressProblem !== undefined ? { addressProblem: opened.addressProblem } : {}), ...(opened.discoveryNote !== undefined ? { discoveryNote: opened.discoveryNote } : {}) },
    (opened.addressProblem !== undefined ? `\n  [warn] ${opened.addressProblem}\n` : '') +
      (opened.discoveryNote !== undefined ? `\n  [warn] ${opened.discoveryNote}\n` : '') +
      `\n  On the new machine, run:\n\n      machine join --via ${first ?? '<host:port of this machine>'}\n\n  Type the PIN there only if the fingerprint it shows is identical.\n` +
      (args.noWait ? '\n  Then, here:  machine admin approve\n' : ''),
  );
  if (args.noWait) {
    return EXIT.ok;
  }

  // Stay until the window ends: Ctrl-C closes it, never leaves it open behind the person's back.
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  const timing = io.timing ?? { ...realTiming(), signal: controller.signal, pollIntervalMs: 1000 };
  if (io.timing === undefined) {
    process.once('SIGINT', onSigint);
  }
  say('\n  Waiting for the new machine...   (Ctrl-C closes the window)\n');
  // The candidate already offered for approval (never asked twice: a refusal, a timeout or an error is final for that candidate, `machine admin approve` stays for it).
  let offered: string | undefined;
  let distributionFailed = false;
  // The name of the candidate that waits for a decision (cleared once decided): what Ctrl-C would lose.
  let undecided: string | undefined;
  let cursor = 0;
  let eventsShown = false;
  try {
    for (;;) {
      if (timing.signal?.aborted) {
        await call(configDir, 'introductionClose');
        // A candidate that was still waiting for a decision is lost with the window: said in one line, with what to do.
        say(undecided !== undefined ? `\n  Window closed. ${undecided} was not approved: it must run \`machine join\` again.\n` : '\n  [ok] the window is closed (Ctrl-C)\n');
        return EXIT.ok;
      }
      const status = await call<IntroductionStatusAnswer>(configDir, 'introductionStatus', { since: cursor });
      if (!status.ok) {
        return fail(`${status.message}. The window may still be open: \`machine admin invite --close\` closes it`);
      }
      // One short line per event (a connection, a scan answered, a wrong PIN, the PIN accepted): the person sees a joiner that hesitates and tells it from a stranger.
      for (const e of status.events ?? []) {
        if (!eventsShown) {
          say('\n');
        }
        eventsShown = true;
        say(eventLine(e));
      }
      cursor = status.lastEvent ?? cursor;
      undecided = status.open && status.candidate?.status === 'pending' ? printableAscii(status.candidate.name) : undefined;
      if (status.open && status.candidate !== undefined && status.candidate.status === 'pending' && status.candidate.connected && offered !== status.candidate.id) {
        offered = status.candidate.id;
        const outcome = await offerApproval(ctx, asking, deps, status.candidate.id, timing.signal);
        if (outcome !== 'not-approved') {
          undecided = undefined;
        }
        if (outcome === 'distribution-failed') {
          distributionFailed = true;
        }
        continue;
      }
      if (!status.open) {
        const end = describeEnd(status, opened.minutes);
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
 * The approval of the candidate in the foreground (#398): the very code of `machine admin approve <id>` (details with the key fingerprint,
 * the admin passphrase (the only question), the signature, the security code, the documents for the other machines). Any failure (an empty passphrase, no terminal, a time-out, a wrong passphrase, a candidate that left)
 * is printed with its cause and its way out and does NOT close the window: `machine admin approve` stays for that candidate.
 */
async function offerApproval(ctx: CommandContext, asking: InviteAsk, deps: InviteDeps, id: string, signal: AbortSignal | undefined): Promise<Offer> {
  const { args, io, configDir } = ctx;
  const say = args.json ? io.stderr : io.stdout;
  const clock = () => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const approval = runApprove(configDir, {
    introduction: deps.introduction ?? introductionSourceVia(configDir),
    id,
    ...(args.relay !== undefined ? { relayUrl: args.relay } : {}),
    reject: false,
    verbose: args.verbose,
    // No step headers: the approval in the foreground is a few lines, not a procedure.
    headers: false,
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
    if (result.kind !== 'approved') {
      return 'not-approved';
    }
    if (result.distribution.formatted.err) {
      io.stderr(result.distribution.formatted.err);
    }
    return result.distribution.formatted.failed ? 'distribution-failed' : 'approved';
  } catch (e) {
    say(`\n  [warn] ${(e as Error).message}\n\n  Ctrl-C here closes the window and the new machine must join again; to decide later run this in ANOTHER terminal:\n\n      machine admin approve ${id}\n      machine admin approve ${id} --reject\n`);
    return 'not-approved';
  }
}
