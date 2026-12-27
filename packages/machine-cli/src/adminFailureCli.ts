import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { SHELLS, type AdminAction, type AdminStage } from '@wadeck-app/machine-core';
import { makeCommands } from './commands.js';
import { EXIT, UsageError, type CommandContext } from './cliTypes.js';
import { MachineNameError } from './errors.js';
import { PromptTimeoutError } from './prompt.js';
import { RelayError } from './relayClient.js';
import { appVersion } from './version.js';

// Where the CLI reports a FAILED admin action (decision 125): ONE central place for `machine admin allow | revoke | rename | alias | approve | notify-to | resend | sign-policy`,
// so that no command repeats it. The audit log is the daemon's: the report goes to the running daemon (the only writer that holds the chain head), or is appended in-process
// when none runs (adminFailureAudit.ts). A usage error is not reported (nothing was derived, signed or sent), nor is a read-only `--list`.

export interface WatchedAction {
  action: AdminAction;
  /** The machine as typed (the uuid is not known when the reference did not resolve). */
  targetName?: string;
  shell?: string;
  command?: string;
}

/** The admin action a command line is, or undefined for one that is not reported (read-only, usage, not an admin signing). */
export function watchedAction(command: string, rest: string[], args: { list: boolean; remove: boolean; shell?: string | undefined; passthrough: string[]; reject: boolean }): WatchedAction | undefined {
  if (command !== 'admin') {
    return undefined;
  }
  const [sub, first, second] = rest;
  const named = first === undefined ? {} : { targetName: first };
  switch (sub) {
    case 'allow': {
      if (args.list) {
        return undefined;
      }
      const words = args.passthrough.length > 0 ? args.passthrough : rest.slice(2);
      const shell = args.shell !== undefined && (SHELLS as readonly string[]).includes(args.shell) ? { shell: args.shell } : {};
      return { action: args.remove ? 'unallow' : 'allow', ...named, ...shell, ...(words.length > 0 ? { command: words.join(' ') } : {}) };
    }
    case 'revoke':
      return { action: 'revoke', ...named };
    case 'rename':
      return { action: 'rename', ...named };
    case 'alias':
      if (first === 'set') {
        return { action: 'alias-set', ...(second === undefined ? {} : { targetName: rest[3] ?? second }) };
      }
      if (first === 'rm') {
        return { action: 'alias-remove', ...(second === undefined ? {} : { targetName: second }) };
      }
      return first === 'send' ? { action: 'alias' } : undefined;
    case 'approve':
      return args.reject ? undefined : { action: 'approve', ...named };
    case 'notify-to':
      return args.list ? undefined : { action: 'notice-recipients' };
    case 'resend':
      return { action: 'distribute', ...named };
    case 'sign-policy':
      return { action: 'sign-policy' };
    default:
      return undefined;
  }
}

export interface FailureFacts {
  stage: AdminStage;
  reason: string;
  message: string;
}

/** What went wrong, from a thrown error. A usage error is not a failure of the action: undefined. */
export function failureOfError(e: unknown): FailureFacts | undefined {
  if (e instanceof UsageError || e instanceof MachineNameError) {
    return undefined;
  }
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof PromptTimeoutError || (e instanceof Error && e.cause instanceof PromptTimeoutError)) {
    return { stage: 'sign', reason: 'prompt-timeout', message };
  }
  if (e instanceof RelayError) {
    return { stage: 'send', reason: 'relay-error', message };
  }
  if (/wrong passphrase|passphrase.*(wrong|incorrect)|could not decrypt|decrypt/i.test(message)) {
    return { stage: 'sign', reason: 'wrong-passphrase', message };
  }
  if (/Nothing was signed/i.test(message)) {
    return { stage: 'derive', reason: 'refused-before-signing', message };
  }
  // The CLI cannot tell any further from the error alone: said as such, never guessed.
  return { stage: 'unknown', reason: 'failed', message };
}

/** What went wrong, from the exit code a command returned without throwing (`fail(...)` prints and returns, or a distribution that failed). Undefined: not a failure to report. */
export function failureOfExit(code: number, failed: string | undefined, printed: string): FailureFacts | undefined {
  if (code === EXIT.ok || code === EXIT.usage) {
    return undefined;
  }
  if (code === EXIT.reference) {
    return { stage: 'derive', reason: 'unresolved-reference', message: failed ?? 'the machine reference did not resolve' };
  }
  if (failed !== undefined) {
    return { stage: 'unknown', reason: 'failed', message: failed };
  }
  // No [fail] line, a non-zero exit: the documents were signed and the delivery to a machine failed; the text printed names the machines (the CLI does not give them per machine).
  const text = printed.replace(/\s+/g, ' ').trim();
  return { stage: 'send', reason: 'delivery-failed', message: text === '' ? `the command ended with exit code ${code} and printed no reason: read its output above` : text };
}

/**
 * Sends the report and tells the person on stderr, in one line either way: recorded, or NOT recorded with the cause. Never throws: a failure to report must not hide the
 * failure that is being reported.
 */
export async function reportCliFailure(ctx: Pick<CommandContext, 'configDir' | 'io'>, watched: WatchedAction, facts: FailureFacts): Promise<void> {
  const payload = {
    action: watched.action,
    via: 'cli',
    stage: facts.stage,
    reason: facts.reason,
    message: facts.message,
    ...(watched.targetName !== undefined ? { target: { name: watched.targetName } } : {}),
    ...(watched.shell !== undefined ? { shell: watched.shell } : {}),
    ...(watched.command !== undefined ? { command: watched.command } : {}),
  };
  try {
    const client = createDaemonClient({ configDir: ctx.configDir, commands: makeCommands(ctx.configDir, appVersion) });
    const answer = (await (client as unknown as { send(command: string, payload?: unknown): Promise<unknown> }).send('adminActionFailed', payload)) as { ok?: boolean; message?: string };
    if (answer.ok === true) {
      ctx.io.stderr('[info] this failure was recorded in the audit log of this machine (`machine log --outcome admin-failed`)\n');
      return;
    }
    ctx.io.stderr(`[warn] this failure could not be recorded in the audit log: ${answer.message ?? 'the daemon refused the report'}\n`);
  } catch (e) {
    const hint = /Unknown command/.test((e as Error).message) ? ': the running daemon is older than this CLI, run `machine cli update` and restart it' : '';
    ctx.io.stderr(`[warn] this failure could not be recorded in the audit log: ${(e as Error).message}${hint}\n`);
  }
}
