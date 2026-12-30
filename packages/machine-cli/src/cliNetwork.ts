import { nextBlock } from './nextBlock.js';
import { existsSync, readFileSync } from 'node:fs';
import { msysGuard } from './msysGuard.js';
import { type AdminPolicyDelivery, adminPolicySignedEntry, askFromFlags, DEFAULT_WAIT_NOTICE_DELAY_MS, defaultWaitNotice, describePolicySigned, getErrorMessage, holdLimitAdvice, type InputDeclaration, InputDeclarationError, INTRODUCTION_FIRST_PROOF_WAIT_MS, isRecord, malformedInputAdvice, MAX_DENY_REASON_LENGTH, maxEntriesCapProblem, NO_DENY_REASON_MESSAGE, notHeldWarning, parseAddress, parseInputDeclaration, POLICY_DEFAULT_MAX_ENTRIES_PER_LIST, POLICY_HARD_MAX_ENTRIES_PER_LIST, type PolicyBody, printable, PROGRESS_INTERVAL_SECONDS, progressPrinter, resolveRunWait, runStoppedByLimitText, type RunWait, type Shell, SHELLS } from '@wadeck-app/machine-core';
import { refusalListLine } from './allowedView.js';
import { runAllowed } from './cliAllowed.js';
import { clockText, NO_EXPIRY_TEXT, whenText } from './humanTime.js';
import { connectFailureAdvice, describeAddress, PeerAddressError } from './peerAddresses.js';
import { adminKeyFile, assertCanInitAdminKey, pinAdminKey, readAdminPin, signPolicyFile } from './admin.js';
import { auditSignedPolicy, deliveryFromReport, policyAuditVia, policySignedReport } from './policyAuditCli.js';
import { createSteps, trackedSay } from './steps.js';
import { createAdminKey, runJoinCommand } from './cliJoin.js';
import { readPolicyRecord, recordInstalled, recordPending, runAllow, ShellChoiceError } from './adminAllow.js';
import { runAllowSet } from './adminAllowSet.js';
import { runAllowSetAll } from './adminAllowSetAll.js';
import { enableAfterJoin } from './cliStartup.js';
import { adminLogin, runApprove } from './adminApprove.js';
import { adminLoginByConsole, AdminLoginInputError, adminLoginName } from './adminDeviceLogin.js';
import { FULL_ACCESS_WARNING } from './adminAccess.js';
import { runDistribute } from './adminDistribute.js';
import { runNotifyTo } from './adminNotifyTo.js';
import { runMessageRights, type MessageRightsAction } from './adminMessageRights.js';
import { runForgetRelayRecord } from './adminForget.js';
import { runForgetPeerRecord } from './peerForget.js';
import { adminMachineUuid, adminRelayAccess, distributePolicy, formatForCli } from './distribute.js';
import { storedWithBlocksNote } from './blockText.js';
import { runBlock } from './adminBlock.js';
import { runCmdAlias } from './adminCmdAlias.js';
import { cmdAliasWords } from './cmdAliasFlags.js';
import { actorUsage, actorWords, runAdminActor } from './adminActor.js';
import { actorTestExit, actorTestSetup } from './adminActorTestSetup.js';
import { directDeliveryFor } from './directDelivery.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { runRevoke, UnresolvedReferenceError } from './adminRevoke.js';
import { runRename } from './adminRename.js';
import { runAdminInvite } from './adminInvite.js';
import { introductionSourceVia } from './introductionSource.js';
import { runAdminKeyCommand, runAdminShareKey } from './cliAdminKey.js';
import { runPolicyRefresh } from './policyRefresh.js';
import { runPolicyOps } from './policyOps.js';
import { runPolicyReset } from './policyReset.js';
import { sessionRunnerFor } from './editAccess.js';
import { runAliasAdmin } from './adminAlias.js';
import { EXIT, editExit, parseIndex, parseIndexList, type CommandContext, type UsageProblem } from './cliTypes.js';
import { runRemoteRequests } from './cliRequestsRemote.js';
import { chooseCallShell } from './callShell.js';
import { patternAllowCommand, runExplainPattern } from './runPattern.js';
import { connectionOf, makeWakeEnv, pinnedOf, resolveTrustedPeer, runPeerConnect, stderrSinks, targetFor, wakeSettingsFor } from './cliWake.js';
import { runRefusalShort, runRefusalText } from './runRefusal.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { connectWithWake } from './wakeConnect.js';
import { writeFileAtomic } from './fsutil.js';
import { NotInitializedError } from './errors.js';
import { APPROVAL_MAX_AGE_SECONDS, classifyJoinArgument, DEFAULT_TIMEOUT_SECONDS, realTiming, runJoin } from './join.js';
import { createRelayClient, RelayError } from './relayClient.js';
import { candidacyFile, readRelayAdminConfig, readRelayConfig } from './relayStore.js';
import { exportMachineInfo, importPeer, installPolicy, installRevocation, loadNetwork, recordRevocationSeen, registerMachine, revocationState, type MachineInfo, type PeerBundle } from './network.js';
import { DEFAULT_PROMPT_TIMEOUT_SECONDS, MAX_PROMPT_TIMEOUT_SECONDS, promptHidden, promptLine, PromptTimeoutError, withPromptTimeout, type PromptLimits } from './prompt.js';
import { runOnPeer } from './peerService.js';
// run-log: every machine run is recorded in the outgoing run log (run-log.md)
import { recordRun, type RunRecorder } from './runLogRecord.js';
import { readRunDefaults } from './runDefaultsStore.js';
import { catchUpRevocations } from './revocationSync.js';
import { runPingCommand } from './cliPing.js';
import { createRunReporter, type RunReporter } from './runReport.js';
import { readStdinPayload } from './stdinSource.js';
import { inputOf } from './allowText.js';
import { pendingPolicyLine } from './pendingPolicy.js';
import { unknownSubcommandProblem } from './cliHelp.js';
import { arityProblem, invalidAddressProblem, problem, quotingProblem, unknownShellProblem, usageFail as printUsage } from './usageFail.js';
import { runPolicyModeCommand } from './cliPolicy.js';
import { failureOfError, failureOfExit, reportCliFailure, watchedAction } from './adminFailureCli.js';

// The commands that deal with the network: admin signing, peers, policy and remote execution.

const epochSeconds = () => Math.floor(Date.now() / 1000);

/** `--days` is an OPTIONAL explicit limit of a registration (decision 130): absent means no expiry. A bad value is a usage error naming the fix. */
function daysOption(raw: string | undefined, fix: string): { days: number | undefined } | { error: UsageProblem } {
  if (raw === undefined) {
    return { days: undefined };
  }
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    return { error: problem(`--days must be a whole number from 1 to 3650, got "${raw}".`, fix, 'leave --days out for a registration with no expiry') };
  }
  return { days };
}

function readJson(file: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`${what} ${file} does not exist`);
    }
    throw new Error(`cannot read ${what} ${file}: ${(e as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${what} ${file} is not valid JSON: ${(e as Error).message}`);
  }
}

/** An input file must hold a JSON object: anything else is reported by file name, never as a raw TypeError. */
function readObject(file: string, what: string): Record<string, unknown> {
  const value = readJson(file, what);
  if (!isRecord(value)) {
    throw new Error(`${what} ${file} must contain a JSON object: check that you passed the right file`);
  }
  return value;
}

// The same rules as the host of a published address record (machine-core): one definition of what an address is.
export { parseAddress };

/**
 * The remote exit code, kept in 0..254 and never turned into success: 255 is reserved for machine-level failures
 * (a command that was killed has no code at all).
 */
export function remoteExitCode(code: number | null): number {
  if (code === null) {
    return EXIT.peer;
  }
  if (code === 0) {
    return 0;
  }
  const low = code & 0xff;
  return low === 0 || low === 255 ? 254 : low;
}

/** Writing a secret or a signed document: never over an existing file by accident, never half written. */
function writeOutput(ctx: CommandContext, file: string, content: string, mode: number): number | undefined {
  if (existsSync(file) && !ctx.args.force) {
    return ctx.fail(`${file} already exists: choose another file or pass --force to overwrite it`);
  }
  writeFileAtomic(file, content, mode);
  return undefined;
}

/** What the person must know after a prompt expired: what was NOT done and how to run it again. */
function promptTimeoutAdvice(e: PromptTimeoutError, command: string, ctx: CommandContext): string {
  const [sub] = ctx.rest;
  const slower = `(\`--prompt-timeout <seconds>\`, 1 to ${MAX_PROMPT_TIMEOUT_SECONDS}, allows a slower answer)`;
  if (command === 'join' || command === 'setup') {
    return `${getErrorMessage(e)}. The admin key was NOT pinned and nothing was imported. The approval is kept for ${APPROVAL_MAX_AGE_SECONDS / 60} minutes in ${candidacyFile(ctx.configDir)}: run \`machine join --resume\` and answer in time ${slower}`;
  }
  const done: Record<string, string> = {
    approve: 'Nothing was signed or sent to the relay',
    revoke: 'Nothing was signed or revoked',
    distribute: 'Nothing was signed or sent to the relay',
    'forget-relay-record': 'Nothing was deleted',
    'sign-policy': 'Nothing was signed and no file was written',
    register: 'Nothing was signed and no file was written',
    login: 'Nothing was claimed or stored',
  };
  return `${getErrorMessage(e)}. ${done[sub ?? ''] ?? 'Nothing was done'}. Run \`machine ${[command, ...ctx.rest].join(' ')}\` again and answer in time ${slower}`;
}

export async function runNetworkCommand(command: string, ctx: CommandContext): Promise<number | undefined> {
  // A failed admin action leaves ONE line in the audit log (decision 125), whichever `machine admin` command it is: this is the one place that knows.
  const watched = watchedAction(command, ctx.rest, ctx.args);
  if (watched === undefined) {
    return runNetworkCommandAdvised(command, ctx);
  }
  let failed: string | undefined;
  let printed = '';
  const watching: CommandContext = {
    ...ctx,
    io: { ...ctx.io, stderr: (text) => ((printed += text), ctx.io.stderr(text)) },
    fail: (message, code) => ((failed = message), ctx.fail(message, code)),
  };
  let code: number | undefined;
  try {
    code = await runNetworkCommandAdvised(command, watching);
  } catch (e) {
    const facts = failureOfError(e);
    if (facts !== undefined) {
      await reportCliFailure(ctx, watched, facts);
    }
    throw e;
  }
  const facts = code === undefined ? undefined : failureOfExit(code, failed, printed);
  if (facts !== undefined) {
    await reportCliFailure(ctx, watched, facts);
  }
  return code;
}

async function runNetworkCommandAdvised(command: string, ctx: CommandContext): Promise<number | undefined> {
  try {
    return await runNetworkCommandBody(command, ctx);
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw new Error(promptTimeoutAdvice(e, command, ctx), { cause: e });
    }
    throw e;
  }
}

async function runNetworkCommandBody(command: string, ctx: CommandContext): Promise<number | undefined> {
  const { args, rest, io, configDir, env, fail, emit } = ctx;
  // A usage error: `[fail] cause`, `Fix: the command to type`; the whole usage line goes to the log.
  const bad = (p: UsageProblem): number => printUsage(ctx, p);
  // The clock is injectable: the age of an approval and the expiry of a candidacy are checked against it.
  const epochSeconds = () => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const now = epochSeconds();
  // Every wait for a person has a limit (--prompt-timeout, validated by the CLI before this point). Never an implicit answer.
  const limits: PromptLimits = { timeoutSeconds: args.promptTimeout === undefined ? DEFAULT_PROMPT_TIMEOUT_SECONDS : Number(args.promptTimeout), ...(io.promptTimer ? { timer: io.promptTimer } : {}) };
  const prompt = io.prompt ? withPromptTimeout(io.prompt, limits) : (label: string) => promptHidden(label, undefined, limits);
  const askLine = io.ask ? withPromptTimeout(io.ask, limits) : (label: string) => promptLine(label, undefined, limits);

  if (command === 'admin') {
    const [sub, first, second] = rest;
    for (const name of ['MACHINE_PASSPHRASE', 'MACHINE_ADMIN_PASSPHRASE']) {
      if (env[name] !== undefined) {
        io.stderr(`[warn] ${name} is set but ignored: passphrases are only read from the terminal prompt, never from the environment. Unset it\n`);
      }
    }
    if (sub === undefined) {
      // `machine admin` alone (decision 66): what waits for approval, read-only. The list of `admin approve`, without any question and without an approval.
      if (args.reject) {
        return bad(problem('--reject needs the id of the candidacy; `machine admin approve` lists them.', 'machine admin approve <id> --reject', '`machine admin` alone only lists what waits'));
      }
      if (args.days !== undefined) {
        return bad(problem('--days does not apply to `machine admin` alone: it only lists.', `machine admin approve <id> --days ${args.days}`));
      }
      const never = (what: string) => async (): Promise<string> => {
        throw new Error(`internal error: \`machine admin\` alone must not ask ${what}`);
      };
      try {
        const result = await runApprove(configDir, {
          introduction: introductionSourceVia(configDir),
          listOnly: true,
          ...(args.relay !== undefined ? { relayUrl: args.relay } : {}),
          reject: false,
          verbose: args.verbose,
          prompt: never('the passphrase'),
          ask: never('a question'),
          say: args.json ? io.stderr : io.stdout,
          now: epochSeconds,
        });
        if (result.kind !== 'list') {
          throw new Error('internal error: `machine admin` alone must only list');
        }
        emit(result.candidacies, '');
        return result.candidacies.some((c) => c.blockers.some((b) => b.startsWith('the relay sent a verification code'))) ? EXIT.failure : EXIT.ok;
      } catch (e) {
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'init') {
      if (first !== undefined) {
        return bad(arityProblem('admin init', '', undefined, first));
      }
      // The existing-key check comes before any question, and before the first header.
      assertCanInitAdminKey(configDir);
      const say = trackedSay(args.json ? io.stderr : io.stdout);
      const steps = createSteps(say, [
        { key: 'passphrase', title: 'Admin passphrase' },
        { key: 'done', title: 'Done' },
      ]);
      steps.begin('passphrase');
      const r = await createAdminKey(ctx, prompt, askLine, say);
      steps.begin('done');
      emit({ adminKeyId: r.adminKeyId, adminPublicKey: r.adminPublicKey }, `[ok] admin key created (id ${r.adminKeyId})\n` + nextBlock([['machine join <relay>', 'enrolls this machine (it approves itself)'], ['machine setup <relay>', 'does everything in one command']]));
      return EXIT.ok;
    }
    if (sub === 'allow') {
      const usage = 'usage: machine admin allow <machine> [--shell cmd|ps|bash|sh] [--times <n> | --for <duration> | --until <date>] [--renew] [--out <file>] -- <command...> | machine admin allow <machine> --remove [--shell <shell>] (-- <command...> | --index <n>[,<n>...]) | machine admin allow <machine> --list | machine admin allow <machine> --prune-expired [--out <file>] | machine admin allow <machine> --max-entries <n> [--out <file>]';
      if (first === undefined) {
        return bad(problem('`machine admin allow` needs a machine.', 'machine admin allow <machine> -- <command>', usage));
      }
      if (args.list && args.remove) {
        return bad(problem('--list and --remove cannot be combined.', `machine admin allow ${first} --list`, usage));
      }
      if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
        return bad(unknownShellProblem(args.shell, `machine admin allow ${first}`, '-- <command>'));
      }
      // The command is what follows "--", or the words after the machine; sent byte for byte like `machine run`.
      const words = args.passthrough.length > 0 ? args.passthrough : rest.slice(2);
      // One number is the entry of `machine allowed`; several, separated by commas, leave in ONE signature (MACH-256).
      const many = args.index !== undefined && args.index.includes(',');
      const parsedIndex = many ? ({ ok: true, index: undefined } as const) : parseIndex(args.index);
      const index = parsedIndex.ok ? parsedIndex.index : undefined;
      if (!parsedIndex.ok) {
        return bad(problem(`${parsedIndex.message}.`, `machine allowed ${first}`, usage));
      }
      const parsedList = many ? parseIndexList(args.index) : undefined;
      if (parsedList !== undefined && !parsedList.ok) {
        return bad(problem(`${parsedList.message}.`, `machine admin allow ${first} --list`, usage));
      }
      const indexes = parsedList?.ok === true ? parsedList.indexes : undefined;
      if (args.index !== undefined && words.length > 0) {
        return bad(problem('--index replaces the command: give one or the other.', `machine admin allow ${first} --remove --index ${args.index}`, usage));
      }
      // `--max-entries <n>` (D-257-1): the cap of one list of the policy. A value the policy could never hold is refused here, before anything is read.
      let maxEntries: number | undefined;
      if (args.maxEntries !== undefined) {
        const fix = `machine admin allow ${first} --max-entries 800`;
        if (!/^[0-9]{1,6}$/.test(args.maxEntries)) {
          return bad(problem(`--max-entries must be a whole number from 501 to ${POLICY_HARD_MAX_ENTRIES_PER_LIST} (500 puts the default back), got ${JSON.stringify(args.maxEntries)}.`, fix, usage));
        }
        maxEntries = Number(args.maxEntries);
        const capProblem = maxEntries === POLICY_DEFAULT_MAX_ENTRIES_PER_LIST ? undefined : maxEntriesCapProblem(maxEntries);
        if (capProblem !== undefined) {
          return bad(problem(`--max-entries: ${capProblem}.`, fix, usage));
        }
        if (words.length > 0) {
          return bad(problem('--max-entries takes no command.', fix, usage));
        }
      }
      // violations-suppress: shared/no-out-of-repo-path example of an MSYS rewrite in a comment, no path is used
      // Git Bash rewrote a "/path" argument into "C:/Program Files/Git/path": signing it is refused before anything is read (and before the quoting check, whose
      // message would hide the cause), unless acknowledged.
      if (!args.list && args.pruneExpired !== true && args.index === undefined && words.length > 0) {
        const msys = msysGuard(words.join(' '), { verb: 'allow', reference: first, acknowledged: args.allowMsysPaths === true });
        if (msys.kind === 'refuse') {
          return ctx.out.fail(msys.cause, msys.fix, EXIT.usage);
        }
        if (msys.kind === 'warn') {
          io.stderr(msys.text);
        }
      }
      if (args.list) {
        if (words.length > 0) {
          return bad(problem('--list takes no command.', `machine admin allow ${first} --list`, usage));
        }
      } else if (args.pruneExpired === true) {
        if (words.length > 0) {
          return bad(problem('--prune-expired takes no command.', `machine admin allow ${first} --prune-expired`, usage));
        }
      } else if (args.index === undefined && maxEntries === undefined) {
        if (words.length === 0) {
          return bad(problem('`machine admin allow` needs a command.', `machine admin allow ${first} -- <command>`, usage));
        }
        if (words.length > 1 && words.some((word) => /[\s"'`]/.test(word))) {
          return bad(quotingProblem(`machine admin allow ${first}`, 'allowed'));
        }
      }
      if (args.out && existsSync(args.out) && !args.force) {
        return fail(`${args.out} already exists: choose another file or pass --force to overwrite it`);
      }
      const mode = args.list ? 'list' : args.pruneExpired === true ? 'prune' : maxEntries !== undefined ? 'max-entries' : args.remove ? 'remove' : 'allow';
      if (args.actor !== undefined && mode !== 'allow') {
        return bad(problem('--actor names the actor of an entry you add: it cannot be combined with --remove, --list, --prune-expired or --max-entries.', `machine admin allow ${first} --actor <name> -- <command>`, usage));
      }
      let declared: ReturnType<typeof inputOf>;
      try {
        declared = inputOf(args);
      } catch (e) {
        if (e instanceof InputDeclarationError) {
          return bad(problem(`${getErrorMessage(e)}. Nothing was signed.`, `machine admin allow ${first} --stdin text --stdin-chars letters+digits+space -- <command>`));
        }
        throw e;
      }
      try {
        const r = await runAllow(configDir, {
          reference: first,
          mode,
          ...(mode !== 'list' && mode !== 'prune' && mode !== 'max-entries' && args.index === undefined ? { command: words.join(' ') } : {}),
          ...(index !== undefined ? { index } : {}),
          ...(indexes !== undefined ? { indexes } : {}),
          ...(maxEntries !== undefined ? { maxEntries } : {}),
          ...(mode === 'allow' ? { lifetime: { ...(args.times !== undefined ? { times: args.times } : {}), ...(args.for !== undefined ? { for: args.for } : {}), ...(args.until !== undefined ? { until: args.until } : {}) } } : {}),
          ...(mode === 'allow' && args.renew ? { renew: true } : {}),
          ...(mode === 'allow' && args.actor !== undefined ? { actor: args.actor } : {}),
          ...(declared !== undefined ? { input: declared.declaration, inputAdded: declared.added } : {}),
          ...(args.shell !== undefined ? { shell: args.shell as Shell } : {}),
          ...(args.out !== undefined ? { out: args.out } : {}),
          prompt,
          ask: askLine,
          withSession: sessionRunnerFor(ctx, first),
          say: args.json ? io.stderr : io.stdout,
          warn: io.stderr,
          detail: ctx.out.detail,
          now: epochSeconds,
        });
        emit(r, '');
        return editExit(r);
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof ShellChoiceError) {
          return ctx.out.fail(e.cause, e.fix, EXIT.usage);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'allow-set') {
      return await runAllowSet(ctx, prompt, askLine);
    }
    if (sub === 'allow-set-all') {
      return await runAllowSetAll(ctx, prompt, askLine);
    }
    if (sub === 'block') {
      const usage = 'usage: machine admin block <machine> [--shell cmd|ps|bash|sh] [--reason <text>] [--out <file>] -- <command...> | machine admin block <machine> --remove [--shell <shell>] (-- <command...> | --index <n>)';
      if (first === undefined) {
        return bad(problem('`machine admin block` needs a machine.', 'machine admin block <machine> -- <command>', usage));
      }
      if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
        return bad(unknownShellProblem(args.shell, `machine admin block ${first}`, '-- <command>'));
      }
      const words = args.passthrough.length > 0 ? args.passthrough : rest.slice(2);
      const parsedIndex = parseIndex(args.index);
      if (!parsedIndex.ok) {
        return bad(problem(`${parsedIndex.message}.`, `machine allowed ${first}`, usage));
      }
      const index = parsedIndex.index;
      if (index !== undefined && words.length > 0) {
        return bad(problem('--index replaces the command: give one or the other.', `machine admin block ${first} --remove --index ${index}`, usage));
      }
      // Same guard as `admin allow`: a text that Git Bash rewrote is refused before anything is read or signed (and before the quoting check, whose message would hide the cause), unless acknowledged.
      if (index === undefined && words.length > 0) {
        const msys = msysGuard(words.join(' '), { verb: 'block', reference: first, acknowledged: args.allowMsysPaths === true });
        if (msys.kind === 'refuse') {
          return ctx.out.fail(msys.cause, msys.fix, EXIT.usage);
        }
        if (msys.kind === 'warn') {
          io.stderr(msys.text);
        }
      }
      if (index === undefined) {
        if (words.length === 0) {
          return bad(problem('`machine admin block` needs a command.', `machine admin block ${first} -- <command>`, usage));
        }
        if (words.length > 1 && words.some((word) => /[\s"'`]/.test(word))) {
          return bad(quotingProblem(`machine admin block ${first}`, 'blocked'));
        }
      }
      if (args.remove && args.reason !== undefined) {
        return bad(problem('--reason is the words of a block you add: it cannot be combined with --remove.', `machine admin block ${first} --reason "<text>" -- <command>`, usage));
      }
      if (args.out && existsSync(args.out) && !args.force) {
        return fail(`${args.out} already exists: choose another file or pass --force to overwrite it`);
      }
      const mode = args.remove ? 'remove' : 'block';
      try {
        const r = await runBlock(configDir, {
          reference: first,
          mode,
          ...(index === undefined ? { command: words.join(' ') } : { index }),
          ...(args.shell !== undefined ? { shell: args.shell as Shell } : {}),
          ...(args.reason !== undefined ? { reason: args.reason } : {}),
          ...(args.out !== undefined ? { out: args.out } : {}),
          prompt,
          ask: askLine,
          withSession: sessionRunnerFor(ctx, first),
          say: args.json ? io.stderr : io.stdout,
          warn: io.stderr,
          detail: ctx.out.detail,
          now: epochSeconds,
        });
        emit(r, '');
        return editExit(r);
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof ShellChoiceError) {
          return ctx.out.fail(e.cause, e.fix, EXIT.usage);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'actor' && rest[1] === 'test-setup') {
      const machines = rest.slice(2);
      if (machines.length === 0 || args.passthrough.length > 0 || args.out !== undefined) {
        return bad(problem(machines.length === 0 ? 'a machine is missing.' : '`test-setup` takes machine names and --remove only.', 'machine admin actor test-setup <machine> [<machine>...] [--remove]', actorUsage('machine admin')));
      }
      try {
        const r = await actorTestSetup(configDir, {
          machines,
          remove: args.remove,
          prompt,
          ask: askLine,
          say: args.json ? io.stderr : io.stdout,
          warn: io.stderr,
          detail: ctx.out.detail,
          now: epochSeconds,
          sessionFor: (reference) => sessionRunnerFor(ctx, reference),
        });
        emit(r, '');
        return actorTestExit(r);
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'actor') {
      const parsed = actorWords(rest.slice(1), args.passthrough, 'machine admin');
      if (!parsed.ok) {
        return bad(parsed.problem);
      }
      if (args.out && existsSync(args.out) && !args.force) {
        return fail(`${args.out} already exists: choose another file or pass --force to overwrite it`);
      }
      try {
        const r = await runAdminActor(configDir, {
          reference: parsed.reference as string,
          mode: parsed.mode,
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.command !== undefined ? { command: parsed.command } : {}),
          ...(args.out !== undefined ? { out: args.out } : {}),
          prompt,
          ask: askLine,
          withSession: sessionRunnerFor(ctx, parsed.reference as string),
          say: args.json ? io.stderr : io.stdout,
          warn: io.stderr,
          detail: ctx.out.detail,
          now: epochSeconds,
        });
        emit(r, '');
        return editExit(r);
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'cmd-alias') {
      // Command aliases <@name> (command-aliases.md section 7): `set <machine> <name> <text>`, `rm <machine> <name>`, `list <machine>`. Not `machine admin alias`: that one names MACHINES.
      const parsed = cmdAliasWords(rest.slice(1), args.passthrough, 'machine admin');
      if (!parsed.ok) {
        return bad(parsed.problem);
      }
      if (args.out && existsSync(args.out) && !args.force) {
        return fail(`${args.out} already exists: choose another file or pass --force to overwrite it`);
      }
      try {
        const r = await runCmdAlias(configDir, {
          reference: parsed.reference as string,
          mode: parsed.mode,
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.text !== undefined ? { text: parsed.text } : {}),
          ...(args.out !== undefined ? { out: args.out } : {}),
          prompt,
          ask: askLine,
          withSession: sessionRunnerFor(ctx, parsed.reference as string),
          say: args.json ? io.stderr : io.stdout,
          warn: io.stderr,
          detail: ctx.out.detail,
          now: epochSeconds,
        });
        emit(r, '');
        return editExit(r);
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof ShellChoiceError) {
          return ctx.out.fail(e.cause, e.fix, EXIT.usage);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'pin') {
      if (first === undefined || second !== undefined) {
        return bad(arityProblem('admin pin', '<admin.json>', first === undefined ? 'the admin.json file' : undefined, second));
      }
      const pin = pinAdminKey(configDir, first);
      emit(pin, `[ok] this machine now trusts admin key ${pin.adminKeyId}\n`);
      return EXIT.ok;
    }
    if (sub === 'sign-policy') {
      if (first === undefined || second !== undefined) {
        return bad(arityProblem('admin sign-policy', '<draft.json>', first === undefined ? 'the draft.json file' : undefined, second, 'usage: machine admin sign-policy <draft.json> [--out <file>]'));
      }
      // Fail before the passphrase is typed, not after the key was unlocked.
      if (args.out && existsSync(args.out) && !args.force) {
        return fail(`${args.out} already exists: choose another file or pass --force to overwrite it`);
      }
      const { signed, privateKeyPkcs8 } = await signPolicyFile(configDir, first, {
        now,
        prompt,
        onSummary: (summary) => io.stderr(`${summary}\nThe admin passphrase signs this exact policy (Ctrl-C cancels).\n`),
        say: (line) => io.stderr(`${line}\n`),
      });
      // The policy this one is edited from, read BEFORE the new one replaces it as the record: the audit line counts what changed against it (MACH-149).
      let previous: PolicyBody | undefined;
      try {
        previous = readPolicyRecord(configDir, signed.body.target, readAdminPin(configDir).adminPublicKey)?.body;
      } catch (e) {
        io.stderr(`[warn] the policy on record for ${signed.body.target} could not be read (${(e as Error).message}): the audit line counts every entry as new. Fix: check that file, or run \`machine admin resend --policy <file>\` after repairing it\n`);
      }
      // Pending, never the base of the next `machine admin allow`: only an acknowledgement by the target makes it the cache (below).
      recordPending(configDir, signed);
      // ONE audit line and ONE log line for this signed policy, whatever happens to the delivery below; a line that cannot be written is a warning (the policy IS signed).
      const auditPolicy = async (delivery: AdminPolicyDelivery, cause?: string): Promise<void> => {
        // The name is for the reader of the log: a machine with an admin key but no identity or network yet (file mode) names the target by its uuid, said in the detail log.
        let name = signed.body.target;
        try {
          const self = exportMachineInfo(configDir);
          name = self.uuid === signed.body.target ? self.name : (loadNetwork(configDir, epochSeconds()).directory.machines().find((m) => m.uuid === signed.body.target)?.name ?? name);
        } catch (e) {
          ctx.out.detail(`the audit line names ${signed.body.target} by its uuid: ${(e as Error).message}`);
        }
        const audit = { signed, previous, target: { uuid: signed.body.target, name }, delivery, ...(cause !== undefined ? { cause } : {}) };
        ctx.out.detail(describePolicySigned(adminPolicySignedEntry(policySignedReport(audit), new Date(epochSeconds() * 1000).toISOString())));
        const warning = await auditSignedPolicy(audit, policyAuditVia({ configDir }));
        if (warning !== undefined) {
          io.stderr(`[warn] ${warning}\n`);
        }
      };
      const text = `${JSON.stringify(signed, null, 2)}\n`;
      if (args.out) {
        writeFileAtomic(args.out, text, 0o644);
        io.stderr(`[ok] signed policy written to ${args.out}\n`);
      } else {
        io.stdout(text);
      }
      // The file is written first: a distribution problem never loses the signed policy.
      const how = args.out ? `run \`machine admin resend --policy ${args.out}\`` : 'save it with --out <file>, then run `machine admin resend --policy <file>`';
      // --no-distribute: the owner asked for the file alone (offline file mode); the target is NOT told, which is said, and it is not a failure.
      if (args.noDistribute) {
        await auditPolicy('offline', 'not sent (--no-distribute): signed and recorded only');
        ctx.out.progress(`not sent (--no-distribute): ${how} to send it`);
        return EXIT.ok;
      }
      // No admin relay token: the policy goes straight to the target when it can be dialled, else it is named as offline with the command that sends it later (relay-free.md section 10).
      const access = adminRelayAccess(configDir);
      const report = await distributePolicy(signed, { client: access.client, adminPrivateKeyPkcs8: privateKeyPkcs8, adminUuid: adminMachineUuid(configDir), now: epochSeconds, configDir, direct: directDeliveryFor(configDir, { wake: currentDeliveryWake() }) });
      const formatted = formatForCli(report, 'the signed policy', args.out ? `machine admin resend --policy ${args.out}` : 'machine admin resend --policy <file>', { configDir, detail: ctx.out.detail });
      if (formatted.out) {
        io.stderr(formatted.out);
      }
      const outcome = deliveryFromReport(report, { failed: formatted.failed, toSelf: false, errText: formatted.failed ? formatted.err : '' });
      await auditPolicy(outcome.delivery, outcome.cause);
      if (outcome.delivery === 'acknowledged') {
        recordInstalled(configDir, signed);
      }
      if (formatted.failed) {
        io.stderr(formatted.err);
        return EXIT.failure;
      }
      return EXIT.ok;
    }
    if (sub === 'resend') {
      if (second !== undefined || (first === undefined) === (args.policy === undefined)) {
        const detail = 'usage: machine admin resend <machine|uuid> | machine admin resend --policy <signed-policy.json>';
        if (second !== undefined) {
          return bad(arityProblem('admin resend', '<machine|uuid>', undefined, second, detail));
        }
        if (first === undefined) {
          return bad(problem('`machine admin resend` needs a machine or --policy.', 'machine admin resend <machine|uuid>', detail));
        }
        return bad(problem('`machine admin resend` takes a machine or --policy, not both.', `machine admin resend --policy ${args.policy}`, detail));
      }
      try {
        const r = await runDistribute(configDir, {
          ...(first !== undefined ? { reference: first } : {}),
          ...(args.policy !== undefined ? { policyFile: args.policy } : {}),
          prompt,
          say: args.json ? io.stderr : io.stdout,
          detail: ctx.out.detail,
          now: epochSeconds,
        });
        io.stdout(args.json ? '' : r.formatted.out);
        if (args.json) {
          io.stdout(`${JSON.stringify({ what: r.what, ...r.report }, null, 2)}\n`);
        }
        if (r.formatted.failed) {
          io.stderr(r.formatted.err);
          return EXIT.failure;
        }
        return EXIT.ok;
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof ShellChoiceError) {
          return ctx.out.fail(e.cause, e.fix, EXIT.usage);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'notify-to') {
      // Which machines receive request notices (request-notices.md): `--list` reads, machines sign and send a new list.
      const names = rest.slice(1);
      if ((args.list && names.length > 0) || (!args.list && names.length === 0)) {
        const detail = 'usage: machine admin notify-to <machine> [<machine>...] | machine admin notify-to --list';
        if (args.list) {
          return bad(problem('--list takes no machine.', 'machine admin notify-to --list', detail));
        }
        return bad(problem('`machine admin notify-to` needs a machine or --list.', 'machine admin notify-to <machine>', detail));
      }
      try {
        const r = await runNotifyTo(configDir, { ...(args.list ? {} : { references: names }), prompt, say: args.json ? io.stderr : io.stdout, detail: ctx.out.detail, now: epochSeconds });
        io.stdout(args.json ? `${JSON.stringify({ recipients: r.recipients, ...(r.report ?? {}) }, null, 2)}
` : r.out);
        if (r.formatted?.failed) {
          io.stderr(r.formatted.err);
          return EXIT.failure;
        }
        return EXIT.ok;
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          const { message } = e;
          return fail(message, EXIT.reference);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          const { message } = e;
          return fail(message);
        }
        throw e;
      }
    }
    if (sub === 'message-rights') {
      // Who may send which topic to which machine (distributed-mode.md step 5). Stored here only: not wired to the daemon.
      const usage = 'usage: machine admin message-rights --list | allow <topic> <origin> <receiver> | remove <topic> <origin> <receiver> | set --file <manifest.json>';
      const [, verb, p1, p2, p3] = rest;
      let action: MessageRightsAction | undefined;
      if (args.list && verb === undefined) {
        action = { kind: 'list' };
      } else if ((verb === 'allow' || verb === 'remove') && p1 !== undefined && p2 !== undefined && p3 !== undefined && rest.length === 5) {
        action = { kind: verb, topic: p1, origin: p2, receiver: p3 };
      } else if (verb === 'set' && p1 === undefined && args.file !== undefined) {
        action = { kind: 'set', file: args.file };
      }
      if (action === undefined) {
        return bad(problem('`machine admin message-rights` needs --list, allow, remove or set --file with all their words.', verb === 'set' ? 'machine admin message-rights set --file manifest.json' : 'machine admin message-rights --list', usage));
      }
      try {
        const r = await runMessageRights(configDir, { action, prompt, say: args.json ? io.stderr : io.stdout, now: epochSeconds });
        io.stdout(args.json ? `${JSON.stringify({ text: r.out, ...(r.signed === undefined ? {} : { signed: r.signed }) }, null, 2)}\n` : r.out);
        return EXIT.ok;
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        // Every other cause is named and has its fix in the message (no K yet, K above the count, bad topic, no admin key).
        return fail((e as Error).message);
      }
    }
    if (sub === 'forget-relay-record') {
      if (first === undefined || second !== undefined) {
        return bad(arityProblem('admin forget-relay-record', '<machine|uuid>', first === undefined ? 'a machine or uuid' : undefined, second));
      }
      try {
        const r = await runForgetRelayRecord(configDir, { reference: first, ask: askLine, say: args.json ? io.stderr : io.stdout, now: epochSeconds });
        emit({ forgot: r.uuid, ...(r.name !== undefined ? { name: r.name } : {}) }, '');
        return EXIT.ok;
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof ShellChoiceError) {
          return ctx.out.fail(e.cause, e.fix, EXIT.usage);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'register') {
      if (first === undefined || second !== undefined) {
        return bad(arityProblem('admin register', '<info.json> --out <bundle.json>', first === undefined ? 'the info.json file' : undefined, second, 'usage: machine admin register <info.json> --out <bundle.json> [--days <n>] [--secret-from <bundle.json>]'));
      }
      // The bundle holds a pair secret: it is only ever written to a file, never to stdout or a log.
      if (!args.out) {
        return bad(problem('`machine admin register` needs --out <bundle.json>.', `machine admin register ${first} --out bundle.json`, 'the bundle contains a secret and is never printed'));
      }
      if (existsSync(args.out) && !args.force) {
        return ctx.out.fail(`${args.out} already exists.`, `machine admin register ${first} --out ${args.out} --force (or choose another file)`, EXIT.failure);
      }
      // Everything that can be checked is checked before the admin is asked to type the passphrase.
      const limit = daysOption(args.days, `machine admin register ${first} --out ${args.out} --days 30`);
      if ('error' in limit) {
        return bad(limit.error);
      }
      const days = limit.days;
      const reused = args.secretFrom ? readObject(args.secretFrom, 'bundle').pairSecret : undefined;
      if (args.secretFrom && typeof reused !== 'string') {
        return fail(`${args.secretFrom} has no pair secret: pass the bundle produced by \`machine admin register\``);
      }
      const info = readObject(first, 'machine info') as unknown as MachineInfo;
      io.stderr(`Registering "${String(info.name)}" ${days === undefined ? `with ${NO_EXPIRY_TEXT}` : `for ${days} day(s), until ${clockText(epochSeconds() + days * 86_400, epochSeconds())}`}. Enter the admin passphrase to sign, Ctrl-C to cancel.\n`);
      const bundle = await registerMachine(configDir, info, { now: epochSeconds, prompt, ...(days !== undefined ? { validForDays: days } : {}), ...(typeof reused === 'string' ? { pairSecret: reused } : {}) });
      writeFileAtomic(args.out, `${JSON.stringify(bundle, null, 2)}\n`, 0o600);
      emit({ uuid: bundle.registration.body.uuid, out: args.out }, `[ok] registration written to ${args.out}: copy it to the machine that must trust "${bundle.registration.body.name}" (it contains a secret)\n`);
      return EXIT.ok;
    }
    if (sub === 'login') {
      if (second !== undefined) {
        return bad(arityProblem('admin login', '', undefined, second, 'usage: machine admin login [<code>] [--relay <url>] [--force] [--full-access]'));
      }
      // No default relay: given with --relay, or the one of the saved admin token. Checked before a code is asked for.
      const adminRelay = args.relay ?? readRelayAdminConfig(configDir)?.relayUrl;
      if (adminRelay === undefined) {
        return bad(problem('`machine admin login` needs the relay.', 'machine admin login --relay relay.example.com', 'the relay is a host or a URL (for example --relay https://relay.example.com); it is named once, then the stored one is reused'));
      }
      // `warnFull`: the console login already said it (a [warn] line); the pairing code path says it here.
      const finish = (r: { relayUrl: string; label: string; scopes: string[] | null }, warnFull: boolean): number => {
        if (!existsSync(adminKeyFile(configDir))) {
          io.stderr('[warn] this machine has no admin key yet: run `machine admin init` before `machine admin approve`\n');
        }
        if (r.scopes === null && warnFull) {
          io.stderr(`${FULL_ACCESS_WARNING}\n`);
        }
        emit({ relayUrl: r.relayUrl, label: r.label, scopes: r.scopes }, `[ok] admin token "${r.label}" saved for ${r.relayUrl}${r.scopes === null ? '' : ' (MACHINE ADMIN: it cannot manage tokens)'}\n` + nextBlock([['machine admin approve', 'lists the pending candidacies']]));
        return EXIT.ok;
      };
      try {
        if (first !== undefined) {
          // A code: the pairing path, kept for scripts and for relays that predate the confirm-only login.
          const code = first.trim();
          if (code.length === 0 || code.length > 32) {
            return bad(problem('the pairing code is empty or longer than 32 characters.', `machine admin login <pairing-code> --relay ${adminRelay}`, 'copy the code again from the relay console'));
          }
          return finish(await adminLogin(configDir, { code, relayUrl: adminRelay, force: args.force, fullAccess: args.fullAccess }), true);
        }
        // No code: the admin confirms a request in the relay console (decision 59). Ctrl-C stops the wait cleanly.
        const controller = new AbortController();
        const onSigint = () => controller.abort();
        if (io.timing === undefined) {
          process.once('SIGINT', onSigint);
        }
        // One wait (the code, the approval in the console, the result): no step header, like the pairing-code path.
        const say = args.json ? io.stderr : io.stdout;
        try {
          const timing = io.timing ?? { ...realTiming(), signal: controller.signal };
          const r = await adminLoginByConsole(configDir, {
            relayUrl: adminRelay,
            force: args.force,
            name: adminLoginName(configDir, io.hostname),
            timing,
            say,
            askPairingCode: () => prompt('Full-access pairing code (8 digits): '),
            ...(args.fullAccess ? { access: 'full' as const } : {}),
            ...(io.now ? { now: io.now } : {}),
          });
          return finish(r, false);
        } finally {
          process.removeListener('SIGINT', onSigint);
        }
      } catch (e) {
        if (e instanceof AdminLoginInputError) {
          return bad(problem(getErrorMessage(e), e.fix, e.detail));
        }
        if (e instanceof RelayError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'approve') {
      if (second !== undefined) {
        return bad(arityProblem('admin approve', '', undefined, second, 'usage: machine admin approve [<id>] [--relay <url>] [--days <n>] [--reject]'));
      }
      // Options of `join` are refused rather than silently ignored: the comparison of the code is never skippable.
      if (args.yesFinalCode !== undefined) {
        return bad(problem('`machine admin approve` has no option to skip the comparison of the code.', 'machine admin approve', 'confirm the code at the prompt, in a terminal'));
      }
      if (args.resume || args.noWait || args.timeout !== undefined) {
        return bad(problem('--resume, --no-wait and --timeout belong to `machine join`, not to `machine admin approve`.', 'machine admin approve'));
      }
      const limit = daysOption(args.days, 'machine admin approve --days 30');
      if ('error' in limit) {
        return bad(limit.error);
      }
      const days = limit.days;
      if (args.reject && first === undefined) {
        return bad(problem('--reject needs the id of the candidacy; `machine admin approve` lists them.', 'machine admin approve <id> --reject'));
      }
      if (first !== undefined && first.trim().length === 0) {
        return bad(problem('the candidacy id is empty.', 'machine admin approve', 'the id is shown by `machine admin approve` (it lists the pending candidacies)'));
      }
      try {
        const result = await runApprove(configDir, {
          introduction: introductionSourceVia(configDir),
          ...(first !== undefined ? { id: first.trim() } : {}),
          ...(args.relay !== undefined ? { relayUrl: args.relay } : {}),
          days,
          reject: args.reject,
          verbose: args.verbose,
          headers: true,
          prompt,
          ask: askLine,
          // With --json stdout carries the final JSON only: the human text goes to stderr.
          say: args.json ? io.stderr : io.stdout,
          detail: ctx.out.detail,
          now: epochSeconds,
        });
        if (result.kind === 'list') {
          emit(result.candidacies, '');
          // A relay that contradicts itself is a failure, not a warning in a list that exits 0.
          return result.candidacies.some((c) => c.blockers.some((b) => b.startsWith('the relay sent a verification code'))) ? EXIT.failure : EXIT.ok;
        }
        if (result.kind === 'rejected') {
          emit({ id: result.candidacy.id, decision: 'reject' }, '');
        } else {
          emit({ id: result.candidacy.id, decision: 'approve', name: result.candidacy.name, uuid: result.registered.uuid, adminKeyId: result.adminKeyId, finalCode: result.finalCode, distribution: result.distribution.report ?? null }, '');
          // The approval stands whatever happened to the distribution; a failure is loud and exits 1 so that a script notices.
          if (result.distribution.formatted.err) {
            io.stderr(result.distribution.formatted.err);
          }
          if (result.distribution.formatted.failed) {
            return EXIT.failure;
          }
        }
        return EXIT.ok;
      } catch (e) {
        if (first !== undefined && args.optionLike.includes(first) && e instanceof Error && getErrorMessage(e).startsWith('no pending candidacy matches')) {
          return bad(problem(`unknown option "${first}": it is not the id of a pending candidacy either.`, 'machine --help', '`machine admin approve` lists the pending candidacies'));
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'revoke') {
      if (first === undefined || second !== undefined) {
        return bad(arityProblem('admin revoke', '<name|alias|uuid>', first === undefined ? 'a machine, alias or uuid' : undefined, second));
      }
      // A revocation has no validity period: refused rather than silently ignored.
      if (args.days !== undefined) {
        return bad(problem('--days does not apply to `machine admin revoke`: a revocation does not expire.', `machine admin revoke ${first}`, 'a revocation covers the registration serial it names'));
      }
      try {
        const r = await runRevoke(configDir, { reference: first, prompt, ask: askLine, say: args.json ? io.stderr : io.stdout, detail: ctx.out.detail, now: epochSeconds, verbose: args.verbose === true || args.json === true });
        emit({ revoked: r.uuid, name: r.name, serial: r.serial, distribution: r.distribution?.report ?? null }, '');
        if (r.distribution?.formatted.err) {
          io.stderr(r.distribution.formatted.err);
        }
        // The revocation stands; no token (the others were not told) or a distribution failure is loud and exits 1, like rename and alias.
        return r.distribution === undefined || r.distribution.formatted.failed ? EXIT.failure : EXIT.ok;
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    if (sub === 'rename') {
      // Decision 114: the admin re-issues the registration of a machine under a new name.
      if (first === undefined || second === undefined || rest[3] !== undefined) {
        return bad(first === undefined || second === undefined ? problem('`machine admin rename` needs a machine and its new name.', `machine admin rename ${first ?? '<machine>'} <new-name>`) : arityProblem('admin rename', '<machine> <new-name>', undefined, rest[3]));
      }
      // A rename keeps the expiry of the registration: refused rather than silently ignored.
      if (args.days !== undefined) {
        return bad(problem('--days does not apply to `machine admin rename`: a rename keeps the expiry of the registration.', `machine admin rename ${first} ${second}`, '`machine admin approve` renews the registration'));
      }
      try {
        const r = await runRename(configDir, { reference: first, newName: second, prompt, ask: askLine, say: args.json ? io.stderr : io.stdout, detail: ctx.out.detail, now: epochSeconds });
        emit({ renamed: r.uuid, oldName: r.oldName, name: r.newName, serial: r.serial, resent: r.resent, distribution: r.distribution?.report ?? null }, '');
        if (r.distribution === undefined) {
          return EXIT.failure;
        }
        if (r.distribution.formatted.err) {
          io.stderr(r.distribution.formatted.err);
        }
        // The rename stands; a distribution failure is loud and exits 1.
        return r.distribution.formatted.failed ? EXIT.failure : EXIT.ok;
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        if (e instanceof PromptTimeoutError) {
          throw e;
        }
        return fail((e as Error).message);
      }
    }
    if (sub === 'alias') {
      // Decision 116: the network aliases, signed by the admin and sent to every machine.
      const usage = 'usage: machine admin alias set <alias> <machine> | rm <alias> | list | send';
      const extra = rest[3];
      let options: { action: 'set'; alias: string; reference: string } | { action: 'rm'; alias: string } | { action: 'list' } | { action: 'send' };
      if (first === 'set' && second !== undefined && extra !== undefined && rest[4] === undefined) {
        options = { action: 'set', alias: second, reference: extra };
      } else if (first === 'rm' && second !== undefined && extra === undefined) {
        options = { action: 'rm', alias: second };
      } else if (first === 'list' && second === undefined) {
        options = { action: 'list' };
      } else if (first === 'send' && second === undefined) {
        options = { action: 'send' };
      } else if (first === undefined) {
        return bad(problem('`machine admin alias` needs an action: set, rm, list or send.', 'machine admin alias list', usage));
      } else if (first !== 'set' && first !== 'rm' && first !== 'list' && first !== 'send') {
        return bad(problem(`unknown alias action "${first}".`, 'machine admin alias list', usage));
      } else {
        return bad(problem(`wrong arguments for \`machine admin alias ${first}\`.`, first === 'set' ? 'machine admin alias set <alias> <machine>' : first === 'rm' ? 'machine admin alias rm <alias>' : `machine admin alias ${first}`, usage));
      }
      if (args.days !== undefined) {
        return bad(problem('--days does not apply to `machine admin alias`: an alias does not expire.', `machine admin alias ${first ?? 'list'}${second === undefined ? '' : ` ${second}`}${extra === undefined ? '' : ` ${extra}`}`));
      }
      try {
        const r = await runAliasAdmin(configDir, { ...options, prompt, ask: askLine, say: args.json ? io.stderr : io.stdout, detail: ctx.out.detail, now: epochSeconds });
        if (args.json) {
          io.stdout(`${JSON.stringify({ serial: r.serial ?? null, aliases: r.entries, signed: r.signed, distribution: r.distribution?.report ?? null }, null, 2)}\n`);
        } else {
          io.stdout(r.out);
        }
        if (r.distribution?.formatted.failed) {
          io.stderr(r.distribution.formatted.err);
          return EXIT.failure;
        }
        return EXIT.ok;
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof ShellChoiceError) {
          return ctx.out.fail(e.cause, e.fix, EXIT.usage);
        }
        if (e instanceof RelayError || e instanceof NotInitializedError) {
          return fail(getErrorMessage(e));
        }
        if (e instanceof PromptTimeoutError) {
          throw e;
        }
        return fail((e as Error).message);
      }
    }
    if (sub === 'invite') {
      return await runAdminInvite(ctx, { prompt, ask: askLine });
    }
    if (sub === 'key') {
      return await runAdminKeyCommand(ctx, { prompt, ask: askLine, now: epochSeconds });
    }
    if (sub === 'policy') {
      return rest[1] === 'ops' ? await runPolicyOps(ctx, prompt) : rest[1] === 'reset' ? await runPolicyReset(ctx, prompt, askLine) : await runPolicyRefresh(ctx, prompt);
    }
    if (sub === 'share-key') {
      return await runAdminShareKey(ctx, { prompt, ask: askLine, now: epochSeconds });
    }
    return bad(unknownSubcommandProblem('admin', sub));
  }

  if (command === 'peer') {
    const [sub, first, second] = rest;
    if (sub === 'info') {
      if (first !== undefined) {
        return bad(arityProblem('peer info', '', undefined, first));
      }
      const info = exportMachineInfo(configDir);
      const text = `${JSON.stringify(info, null, 2)}\n`;
      if (args.out) {
        const refused = writeOutput(ctx, args.out, text, 0o644);
        if (refused !== undefined) {
          return refused;
        }
        io.stderr(`[ok] machine info written to ${args.out}: give it to the admin\n`);
      } else {
        io.stdout(text);
      }
      return EXIT.ok;
    }
    if (sub === 'import') {
      if (first === undefined || second !== undefined) {
        return bad(arityProblem('peer import', '<bundle.json>', first === undefined ? 'the bundle.json file' : undefined, second));
      }
      const bundle = readObject(first, 'bundle') as unknown as PeerBundle;
      if (typeof bundle.registration !== 'object' || bundle.registration === null) {
        throw new Error(`bundle ${first} has no registration: pass the file written by \`machine admin register\``);
      }
      importPeer(configDir, bundle, { now });
      ctx.out.detail(`peer import: ${bundle.registration.body.name} is ${bundle.registration.body.uuid}`);
      emit({ imported: bundle.registration.body.uuid }, `[ok] this machine now trusts "${bundle.registration.body.name}"\n`);
      return EXIT.ok;
    }
    if (sub === 'connect') {
      return await runPeerConnect(ctx);
    }
    if (sub === 'forget-record') {
      if (first === undefined || second !== undefined) {
        return bad(arityProblem('peer forget-record', '<peer>', first === undefined ? 'a peer' : undefined, second));
      }
      try {
        const r = await runForgetPeerRecord(configDir, { reference: first, ask: askLine, say: args.json ? io.stderr : io.stdout, now: epochSeconds });
        emit({ forgot: r.uuid, ...(r.name !== undefined ? { name: r.name } : {}), hadRecord: r.hadRecord }, '');
        return EXIT.ok;
      } catch (e) {
        if (e instanceof UnresolvedReferenceError) {
          return fail(getErrorMessage(e), EXIT.reference);
        }
        if (e instanceof NotInitializedError || e instanceof PeerAddressError) {
          return fail(getErrorMessage(e));
        }
        throw e;
      }
    }
    return bad(unknownSubcommandProblem('peer', sub));
  }

  if (command === 'policy') {
    const [sub, first, second] = rest;
    if (sub === 'local' || sub === 'delegate' || sub === 'allow' || sub === 'block' || sub === 'cmd-alias' || sub === 'actor' || sub === 'allow-set' || sub === 'deny-set') {
      return await runPolicyModeCommand(ctx, { prompt, ask: askLine });
    }
    if (sub !== 'install') {
      return bad(unknownSubcommandProblem('policy', sub));
    }
    if (first === undefined || second !== undefined) {
      return bad(arityProblem('policy install', '<signed-policy.json>', first === undefined ? 'the signed-policy.json file' : undefined, second));
    }
    const body = installPolicy(configDir, readObject(first, 'policy') as never, { now });
    emit({ version: body.version }, `[ok] policy version ${body.version} installed (${body.defaults.length} default entries, ${Object.keys(body.peers).length} peer-specific lists)\n${storedWithBlocksNote(configDir, body)}`);
    return EXIT.ok;
  }

  if (command === 'join' || command === 'setup') {
    // The introduction PIN is typed after a human compared a fingerprint (decision #396): the other machine keeps the idle connection 5 minutes, so this prompt waits that long unless --prompt-timeout says otherwise.
    const pinLimits: PromptLimits = { ...limits, timeoutSeconds: args.promptTimeout === undefined ? INTRODUCTION_FIRST_PROOF_WAIT_MS / 1000 : limits.timeoutSeconds };
    // The PIN is a temporary code (single use, 15 minutes, 3 tries), not a password: a VISIBLE prompt, so that a typo is seen before it costs one of the 3 tries.
    const pinPrompt = io.ask ? withPromptTimeout(io.ask, pinLimits) : (label: string) => promptLine(label, undefined, pinLimits);
    return await runJoinCommand(ctx, { setup: command === 'setup', prompt, pinPrompt, ask: askLine });
  }

  if (command === 'ping') {
    return await runPingCommand(ctx);
  }

  // `machine requests <machine>` and `--all` (decision 74); `machine requests` alone is handled by cli.ts (this machine's own log).
  if (command === 'requests') {
    return await runRemoteRequests(ctx, prompt);
  }

  if (command === 'allowed') {
    return runAllowed(ctx);
  }

  if (command === 'run') {
    // Offline discovery (allow-set-request.md, phase P1): not a run, so no run log, no connection, no key.
    if (ctx.args.explainPattern !== undefined) {
      return runExplainPattern(ctx);
    }
    // Every failure of `run` that is not the remote command's own exit code is 255, usage errors included.
    // With --json every outcome is exactly ONE document on stdout (decision 114, D5): the reporter prints the first and ignores the rest.
    const reporter = createRunReporter(args.json, io.stdout);
    const reported: CommandContext = { ...ctx, fail: (message, code) => (reporter.failure(message), ctx.fail(message, code)) };
    try {
      const code = await recordRun({ configDir: ctx.configDir, stderr: ctx.io.stderr }, (recorder) => runRemote(reported, recorder, reporter)); // run-log
      reporter.ensure();
      return code;
    } catch (e) {
      reporter.thrown(e);
      // No address answered: the cause, the fix and the log on the screen; the --json document above kept the whole sentence.
      const advice = connectFailureAdvice(e);
      return advice !== undefined ? ctx.out.fail(advice.cause, advice.fix, EXIT.peer) : fail((e as Error).message, EXIT.peer);
    }
  }

  return undefined;
}

/** A declaration of the stdin payload that is valid: the fix of a refused one. */
const STDIN_DECLARATION = '--stdin-format text --stdin-chars letters+digits+space';

async function runRemote(ctx: CommandContext, recorder: RunRecorder, reporter: RunReporter): Promise<number> { // run-log
  const { args, rest, io, configDir } = ctx;
  // The command line of this run with one flag changed: the fix of a refused flag.
  const runLine = (flags: string): string => `machine run ${ref ?? '<machine>'} ${flags} -- <command>`;
  // The usage error of the command line itself: `[fail] cause`, `Fix: command`; the --json document carries "<cause> Fix: <fix>".
  const usageProblemFail = (p: UsageProblem): number => (reporter.as('usage'), reporter.failure(`${p.cause} Fix: ${p.fix}`), printUsage(ctx, p, EXIT.peer));
  const fail = ctx.fail;
  const ref = rest[0];
  if (ref === undefined || rest.length > 1 || args.passthrough.length === 0) {
    const detail = 'usage: machine run <machine> [--address <host:port>] [--shell cmd|ps|bash|sh] [--stdin <file|-> [--stdin-format text|json --stdin-chars <families> [--stdin-max <n>k]]] [--no-wait | --wait <10s..60m> | --on-refusal wait|fail] [--times <n> | --for <duration>|permanent] [--why <text>] -- <command...>';
    if (ref === undefined) {
      return usageProblemFail(problem('`machine run` needs a machine and a command.', 'machine run <machine> -- <command>', detail));
    }
    if (rest.length > 1) {
      return usageProblemFail(problem(`unexpected argument "${rest[1]}" for \`machine run\`: the command goes after "--".`, `machine run ${ref} -- <command>`, detail));
    }
    return usageProblemFail(problem('`machine run` needs a command after "--".', `machine run ${ref} -- <command>`, detail));
  }
  // What to do when the target does not allow the command yet: flags, then the machine setting, then the built-in default (wait 10m). A bad flag, a contradiction and a damaged setting are refused before anything is read or sent.
  let wait: RunWait;
  try {
    wait = resolveRunWait({ ...(args.onRefusal !== undefined ? { onRefusal: args.onRefusal } : {}), ...(args.wait !== undefined ? { wait: args.wait } : {}), ...(args.noWait ? { noWait: true } : {}) }, readRunDefaults(configDir));
  } catch (e) {
    const fixFlags = args.onRefusal !== undefined ? '--on-refusal wait' : args.noWait ? '--no-wait' : '--wait 10m';
    return usageProblemFail(problem(`${(e as Error).message.replace(/\.?$/, '.')}`, runLine(fixFlags)));
  }
  const waitSeconds = wait.onRefusal === 'wait' ? wait.seconds : undefined;
  // What you ask the OWNER for: checked here with the parser of `machine admin allow` before anything is read or sent; the owner decides, the target validates again.
  const asked = askFromFlags({ times: args.times, for: args.for, why: args.why });
  if (!asked.ok) {
    const askFix = args.times !== undefined && args.for !== undefined ? '--for 1h' : args.why !== undefined && askFromFlags({ why: args.why }).ok === false ? '--why "<reason>"' : args.for !== undefined ? '--for 1h' : '--times 1';
    return usageProblemFail(problem(`${asked.message.replace(/\.?$/, '.')}`, runLine(askFix)));
  }
  if (asked.ask !== undefined && waitSeconds === undefined) {
    const typed = [args.times !== undefined && `--times ${args.times}`, args.for !== undefined && `--for ${args.for}`, args.why !== undefined && `--why ${JSON.stringify(args.why)}`].filter((x): x is string => typeof x === 'string').join(' ');
    return usageProblemFail(problem('--times, --for and --why are what you ask the OWNER of the target, who only sees a request that is HELD: this run does not wait (--no-wait, --on-refusal fail or the machine setting `machine run-defaults`), so nobody would read them.', runLine(`--wait 10m ${typed}`), 'remove --times, --for and --why, or run with the wait (the default) or --wait <10s..60m>'));
  }
  // An unknown --shell is refused before anything is read or sent; the shell itself is chosen below, once the connections.json of the peer is read.
  if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
    return usageProblemFail(unknownShellProblem(args.shell, `machine run ${ref}`, '-- <command>'));
  }
  if (args.address !== undefined && !parseAddress(args.address)) {
    return usageProblemFail(invalidAddressProblem(args.address, `machine run ${ref}`, '-- <command>'));
  }
  // The command is sent byte for byte. Several words are joined with single spaces, which is only faithful when no word
  // holds spaces or quotes: otherwise the user must quote the whole command as one argument.
  // violations-suppress: shared/no-out-of-repo-path example of an MSYS rewrite in a comment, no path is used
  // Git Bash rewrote a "/path" argument into "C:/Program Files/Git/path": said loudly BEFORE the quoting check (its message would hide the cause); the command is still sent (it may be meant).
  const msys = msysGuard(args.passthrough.join(' '), { verb: 'run', reference: ref, acknowledged: false });
  if (msys.kind === 'warn') {
    io.stderr(msys.text);
  }
  if (args.passthrough.length > 1 && args.passthrough.some((word) => /[\s"'`]/.test(word))) {
    return usageProblemFail(quotingProblem(`machine run ${ref}`, 'sent'));
  }
  const command = args.passthrough.join(' ');

  // The rule the CALLER declares for its payload (D-stdin-caller-declared): optional when the command is already allowed, needed when it is not. Validated here with the parser of
  // `machine admin allow` before anything is read or sent; the target validates it again (it is untrusted input there).
  let declared: InputDeclaration | undefined;
  if (args.stdinFormat !== undefined || args.stdinChars !== undefined || args.stdinMax !== undefined) {
    if (args.stdin === undefined) {
      return usageProblemFail(problem('--stdin-format, --stdin-chars and --stdin-max declare the rule of the payload: they need --stdin.', `machine run ${ref} --stdin <file|-> -- <command>`, 'add --stdin <file|-> (the payload), or remove the declaration flags'));
    }
    if (args.stdinFormat === undefined) {
      return usageProblemFail(problem('--stdin-chars and --stdin-max belong to a declaration: they need --stdin-format.', `machine run ${ref} --stdin ${args.stdin} ${STDIN_DECLARATION} -- <command>`, 'the declaration is the format (--stdin-format text|json), the characters (--stdin-chars <families>) and optionally --stdin-max <n>k'));
    }
    if (args.stdinChars === undefined) {
      return usageProblemFail(problem('--stdin-format needs --stdin-chars <families>.', `machine run ${ref} --stdin ${args.stdin} ${STDIN_DECLARATION} -- <command>`, 'the characters your payload may contain are a whitelist you choose, there is no implicit set (letters+digits+space is a start; utf8-text allows any text; the list: machine admin allow --help)'));
    }
    try {
      declared = parseInputDeclaration({ format: args.stdinFormat, chars: args.stdinChars, ...(args.stdinMax !== undefined ? { max: args.stdinMax } : {}) }, '--stdin-format').declaration;
    } catch (e) {
      if (e instanceof InputDeclarationError) {
        return usageProblemFail(problem(`${getErrorMessage(e)}. Nothing was sent.`, `machine run ${ref} --stdin ${args.stdin} ${STDIN_DECLARATION} -- <command>`));
      }
      throw e;
    }
  }
  // The payload for the stdin of the command (decision 114): read before anything is connected, so a missing file or a terminal costs nothing.
  let payload: Buffer | undefined;
  if (args.stdin !== undefined) {
    const read = await readStdinPayload(args.stdin, io);
    if (!read.ok) {
      if (read.kind === 'too-large') {
        reporter.refusal({ type: 'refused', reason: 'input-too-large', message: read.message }, read.message, { sentInput: false });
        return ctx.fail(read.message, EXIT.peer);
      }
      return usageProblemFail(problem(read.message, read.fix.replaceAll('<machine>', ref), read.detail));
    }
    payload = read.payload;
  }
  const trusted = resolveTrustedPeer({ ...ctx, fail: (message, code) => (reporter.as(message.startsWith('that is this machine') ? 'usage' : 'unknown-machine'), ctx.fail(message, code)) }, ref, { reference: EXIT.peer, failure: EXIT.peer }, SELF_ADVICE.allow);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  const { self, peer } = trusted;
  // How this machine reaches the peer (decision 62): pinned addresses win over the relay record, and the type or --wake / --no-wake decides whether a peer that cannot be reached is woken.
  const read = connectionOf(ctx, peer);
  if (!read.ok) {
    return EXIT.peer;
  }
  // The shell is part of the exact entry: --shell, else the default of this peer on this machine (`machine peer connect <peer> --shell`), else the shell of the entry signed for the peer (MACH-248),
  // else the platform of this machine, said as an assumption (and repeated if the run is then refused as not-listed).
  const chosen = chooseCallShell(configDir, self.uuid, { uuid: peer.peerId, name: peer.name, reference: ref }, { explicit: args.shell, peerDefault: read.connection?.shell, command }, (w) => io.stderr(`[warn] ${w}\n`));
  if (!chosen.ok) {
    return usageProblemFail(problem(chosen.cause, chosen.fix, 'nothing was sent: the shell is part of the exact entry'));
  }
  const shell: Shell = chosen.shell;
  if (chosen.source === 'peer-default') {
    ctx.out.detail(`shell ${shell}: the default of ${peer.name} (machine peer connect ${peer.name} --shell; --shell overrides it)`);
  } else if (chosen.source !== 'explicit') {
    ctx.out.detail(`shell ${shell}: ${chosen.why}`);
  }
  const assumedShell = chosen.source === 'assumed' ? `the shell ${shell} was ${chosen.why}` : undefined;
  const wakeSettings = wakeSettingsFor(ctx, peer, read.connection, (flag) => `machine run ${ref} ${flag} -- <command>`);
  if (!wakeSettings.ok) {
    return usageProblemFail(problem(wakeSettings.message, wakeSettings.fix));
  }
  // run-log: from here the run is recorded, whatever its end
  recorder.target({ self: { name: self.name, uuid: self.uuid }, peer: { name: peer.name, uuid: peer.peerId }, shell, command, wait });
  // The same resolution and connection as `machine ping` (peerConnect.ts): the address override, the pinned addresses, or the verified record of the relay.
  const sinks = stderrSinks(ctx);
  const target = await targetFor(ctx, peer, read.connection, sinks.warn);
  const { connected } = await connectWithWake(makeWakeEnv(ctx, trusted, { requestedBy: 'run', sinks, pinned: pinnedOf(read.connection) }), target, wakeSettings.settings);
  // An address that failed while another answered is a fact for the log, not something to act on.
  for (const failure of connected.failures) ctx.out.detail(`${failure}; connected through ${describeAddress(connected.address)}`);
  const session = connected.session;
  // Said once: a wait nobody typed must never be a surprise (stderr only, --json keeps stdout one document). Only when the answer is not
  // immediate, so that an allowed command keeps a clean stderr (the target sends no "held" frame, and an older caller would not understand one).
  const notice = defaultWaitNotice(peer.name, wait);
  // Discovery (allow-set-request.md, phase P1), computed from this command only (nothing travels): a typed pattern that covers every value becomes the Fix of a refusal.
  const patternAllow = patternAllowCommand(peer.name, shell, command);
  let answer;
  try {
    // Before any request: exchange the revocation lists (a revocation the relay never delivered still reaches whoever meets a peer that has it).
    const catchUp = await catchUpRevocations(session, {
      state: () => revocationState(configDir),
      install: (signed) => installRevocation(configDir, signed, { now: epochSeconds() }),
      seen: (peerUuid, announced) => recordRevocationSeen(configDir, peerUuid, announced, epochSeconds(), (warning) => io.stderr(`[warn] ${warning}
`)),
      peerId: peer.peerId,
      peerLabel: peer.name,
      peerTrusted: () => loadNetwork(configDir, epochSeconds()).directory.find(peer.peerId) !== undefined,
    });
    for (const warning of catchUp.warnings) io.stderr(`[warn] ${warning}
`);
    if (catchUp.installed) {
      ctx.out.detail(`${peer.name} handed over revocations this machine did not have yet: they are installed`);
    }
    // The request is dated now, after the connection exists: a slow connection must not age it.
    recorder.sending(); // run-log
    // One line per minute: the tick is every 30 s but the text changes once a minute (a repeated line is not printed).
    const nextProgress = progressPrinter(peer.name);
    answer = await runOnPeer(session, {
      identity: self.identity,
      source: self.uuid,
      target: peer.peerId,
      shell: shell as Shell,
      command,
      now: epochSeconds(),
      ...(asked.ask !== undefined ? { ask: asked.ask } : {}),
      ...(payload !== undefined ? { input: payload } : {}),
      ...(payload !== undefined && declared !== undefined ? { inputDecl: declared } : {}),
      ...(waitSeconds !== undefined
        ? {
            waitSeconds,
            ...(notice !== undefined ? { notice: { afterMs: io.waitNoticeMs ?? DEFAULT_WAIT_NOTICE_DELAY_MS, onNotice: () => ctx.out.progress(notice) } } : {}),
            // stderr only: --json keeps stdout one document.
            progress: { everyMs: io.waitProgressMs ?? PROGRESS_INTERVAL_SECONDS * 1000, onTick: (left: number) => {
              const line = nextProgress(left);
              if (line !== undefined) {
                ctx.out.progress(line);
              }
            } },
          }
        : {}),
    });
  } finally {
    session.close();
  }
  recorder.answered(answer); // run-log
  if (answer.type === 'refused') {
    // The fix is the command to run on the admin machine, with this exact command (an exact match is the only rule).
    // A peer that manages its own list (policy mode local) cannot be changed from here: its refusal message names the owner (the caller does not know the mode).
    const quoted = /[\s"'`]/.test(command) ? `"${command}"` : command;
    // When the target says the same command is allowed under another shell, adding it under this one would widen the list for nothing: its hint is the whole advice.
    const otherShell = answer.allowedShells !== undefined && answer.allowedShells.length > 0;
    // The owner (or the deadline) already answered a held request: the fix is to ask again, with a longer wait or after the owner is ready.
    const notHeld = waitSeconds !== undefined && answer.held === undefined && (answer.reason === 'not-listed' || answer.reason === 'no-policy') && !otherShell;
    const allow = answer.reason === 'not-listed' && !otherShell ? { shell, quoted, reason: answer.reason, message: answer.message } : undefined;
    // Decision 70: a policy signed here a moment ago and not installed yet explains no-policy / not-listed: say so (one line).
    const pending = pendingPolicyLine(configDir, { uuid: peer.peerId, name: peer.name }, { reason: answer.reason, shell, command, selfUuid: self.uuid }, epochSeconds(), (w) => io.stderr(`[warn] ${w}\n`));
    // What the policy signed HERE allows for this machine (local knowledge: the target never sends its list, T-03).
    const listed = answer.reason === 'not-listed' ? refusalListLine(configDir, { uuid: peer.peerId, name: peer.name }, self.uuid, (w) => io.stderr(`[warn] ${w}\n`)) : undefined;
    // A not-listed refusal under a shell that was only assumed (nothing known of the target): the likely cause, with the exact fix.
    if (answer.reason === 'not-listed' && assumedShell !== undefined) {
      io.stderr(`[warn] ${assumedShell}\n`);
    }
    const notHeldText = notHeld ? notHeldWarning(peer.name, wait) : undefined;
    const heldNote = notHeldText !== undefined ? [`[warn] ${notHeldText}`] : [];
    // A target older than the ask refuses the 10-key body as malformed (fail closed): say what to do, not just that it is malformed.
    // A target older than the input refuses the signed body with an input as malformed (fail closed): nothing was run, say what to do.
    const inputText = payload !== undefined && answer.reason === 'malformed' ? malformedInputAdvice(peer.name) : undefined;
    const askText = asked.ask !== undefined && answer.reason === 'malformed' ? `${peer.name} may be too old to read what you ask (--times, --for and --why travel in the signed request): run \`machine cli update\` ON ${peer.name}, or run without them` : undefined;
    const inputAdvice = inputText !== undefined ? [`[warn] ${inputText}`] : [];
    const askAdvice = askText !== undefined ? [`[warn] ${askText}`] : [];
    // The hold limits of the target now apply to every default run: say what to do.
    const limitAdvice = waitSeconds !== undefined ? holdLimitAdvice(answer.reason, peer.name) : undefined;
    // A Deny: the text is the owner's (a peer's text reaches this terminal: control characters become `?`, T-42), and the fixed no-reason sentence already says "denied".
    const why = answer.reason === 'denied' ? (answer.message === NO_DENY_REASON_MESSAGE ? answer.message : `denied: ${printable(answer.message, MAX_DENY_REASON_LENGTH + 3)}`) : `${answer.reason}: ${answer.message}`;
    const refusedText = runRefusalText({ peerName: peer.name, why, ...(allow !== undefined ? { allow } : {}), notes: [...(limitAdvice !== undefined ? [limitAdvice] : []), ...heldNote, ...askAdvice, ...inputAdvice, ...(pending !== undefined ? [pending] : []), ...(listed !== undefined ? [listed] : [])] });
    reporter.refusal(answer, refusedText, { sentInput: payload !== undefined });
    // The first advice that applies is the Fix of a refusal that is not an Allow; the others and what the policy allows go to the log.
    const advised = [limitAdvice, askText, inputText, notHeldText, pending].filter((x): x is string => x !== undefined);
    const adviceText = advised[0];
    const detailNotes = [...advised.slice(1), ...(listed !== undefined ? [listed] : [])];
    // The terminal gets the cause, one Fix and the log path; the long text is the message of the --json document (above).
    const short = runRefusalShort({
      peerName: peer.name,
      why,
      ...(allow !== undefined ? { allow } : {}),
      ...(otherShell ? { otherShell } : {}),
      // The pattern covers this command and every other value: only when an Allow is the fix, and only a refusal that a pattern could have avoided.
      ...(allow !== undefined && patternAllow !== undefined ? { patternAllow } : {}),
      ...(adviceText !== undefined ? { advice: adviceText } : {}),
      notes: detailNotes,
    });
    for (const line of short.detail) ctx.out.detail(line);
    return ctx.out.fail(short.cause, short.fix, EXIT.peer);
  }
  if (args.json) {
    reporter.result(answer, peer.name);
  } else {
    if (answer.stdout) {
      io.stdout(answer.stdout);
    }
    if (answer.stderr) {
      io.stderr(answer.stderr);
    }
  }
  if (answer.timedOut) {
    io.stderr(`[warn] ${runStoppedByLimitText(peer.name)}\n`);
  }
  if (answer.truncated) {
    io.stderr('[warn] the output was cut: it exceeded the output limit of the peer\n');
  }
  // A peer older than decision 70 never sends it. The value comes from the peer: only a plain code page name is shown.
  if (typeof answer.decodedFrom === 'string' && /^cp\d{3,5}$/.test(answer.decodedFrom)) {
    ctx.out.progress(`output decoded from the target's code page ${answer.decodedFrom}`);
  }
  if (answer.outputNotUtf8) {
    io.stderr('[warn] the output is not valid UTF-8 (probably an OEM code page): accented characters may be wrong\n');
  }
  return remoteExitCode(answer.exitCode);
}
