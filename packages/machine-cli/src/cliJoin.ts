import { AdminLoginInputError, adminLoginByConsole } from './adminDeviceLogin.js';
import { adminLoginFix } from './adminAccess.js';
import { existsSync } from 'node:fs';
import { adminInit, adminKeyFile, adminPinFile, askAdminPassphrase, assertCanInitAdminKey, type Prompt } from './admin.js';
import { missingAdminTokenMessage, runApprove } from './adminApprove.js';
import { enableAfterJoin } from './cliStartup.js';
import { expiryText } from './humanTime.js';
import { EXIT, type CommandContext, type UsageProblem } from './cliTypes.js';
import { problem, usageFail as printUsage } from './usageFail.js';
import { NotInitializedError } from './errors.js';
import { ensureMachine, machineExists, readMachine } from './identity.js';
import { alreadyJoinedFailure, enrolledDetails, enrolledScreen, joinedLine, postedNext, setupDoneScreen, shortCopyText } from './joinScreens.js';
import { createSteps, MIN_NUMBERED_STEPS, trackedSay, type StepDef } from './steps.js';
import { classifyJoinArgument, DEFAULT_TIMEOUT_SECONDS, realTiming, runJoin, type FlowResult } from './join.js';
import { runJoinVia } from './joinVia.js';
import { createJoinLog, readJoinLogTail } from './joinLog.js';
import { pickFromScan, realScan } from './joinScan.js';
import { describeAddress } from './peerAddresses.js';
import { parseAddress, type AddressEntry, getErrorMessage } from '@wadeck-app/machine-core';
import { PromptTimeoutError } from './prompt.js';
import { chooseAllowList, type AllowListHow, type AllowListMode } from './allowListStep.js';
import { readPolicyMode } from './policyMode.js';
import { runLocalEnable } from './policyLocal.js';
import { AccessLoginUnsupportedError, normalizeRelayUrl, RelayError } from './relayClient.js';
import { readCandidacy, readRelayAdminConfig, readRelayConfig } from './relayStore.js';

// `machine join` and `machine setup` (decision 53): one command per machine. The identity is created on the way; the machine that
// holds the admin key approves its own enrollment; `setup` also creates the admin key and does ONE login in the relay console (decision 59): the
// token of the machine-admin scope is the relay token of this machine AND its admin token (one confirmation, nothing to copy).

/**
 * Create the admin key (decision 51): the passphrase is chosen at the hidden prompt (typed twice) or generated. The
 * existing-key check comes before any question. Nothing secret reaches stdout: a generated passphrase goes to stderr once.
 */
export async function createAdminKey(
  ctx: CommandContext,
  prompt: Prompt,
  ask: (label: string) => Promise<string>,
  /** The output of the prose (default: stdout, or stderr with --json); the caller passes its tracked one so that the step headers see it. */
  say: (text: string) => void = ctx.args.json ? ctx.io.stderr : ctx.io.stdout,
): Promise<ReturnType<typeof adminInit>> {
  const { args, io, configDir } = ctx;
  assertCanInitAdminKey(configDir);
  const { chosen, advice, hint } = await askAdminPassphrase(prompt, {
    generate: args.generate,
    ...(args.hint !== undefined ? { hint: args.hint } : {}),
    say,
    warn: io.stderr,
    ask,
  });
  const r = adminInit(configDir, chosen, hint);
  if (r.generated) {
    // The passphrase goes to the terminal channel only: stdout may be redirected or captured in a log.
    io.stderr(`Admin passphrase (shown once, write it down: it cannot be recovered):\n  ${r.passphrase}\n`);
  } else {
    io.stderr('[info] admin passphrase set: it cannot be recovered, if you forget it no machine can sign or approve any more\n');
    if (advice !== undefined) {
      io.stderr(`[warn] ${advice}\n`);
    }
  }
  return r;
}

export interface JoinCommandOptions {
  setup: boolean;
  /** Hidden passphrase prompt. */
  prompt: Prompt;
  /** Visible prompt of the introduction PIN (waits as long as the other machine keeps the idle connection). Default: `ask`. */
  pinPrompt?: Prompt;
  /** Visible question. */
  ask: (label: string) => Promise<string>;
}

export async function runJoinCommand(ctx: CommandContext, o: JoinCommandOptions): Promise<number> {
  const { args, rest, io, configDir, fail, emit, out } = ctx;
  const epochSeconds = () => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  // With --json stdout carries the final JSON only: the human progress goes to stderr.
  const say = trackedSay(args.json ? io.stderr : io.stdout);
  const verb = o.setup ? 'setup' : 'join';
  // A usage error: `[fail] cause`, `Fix: the command to type`; the longer explanation goes to the command log.
  const bad = (p: UsageProblem): number => printUsage(ctx, p);
  // `machine join --log`: the last lines of the diagnostic log, nothing else.
  if (args.log) {
    if (rest[0] !== undefined || args.via !== undefined) {
      return bad(problem('`machine join --log` takes no other argument.', 'machine join --log', '`machine join --log` prints the last lines of the join diagnostic log'));
    }
    const tail = readJoinLogTail(configDir, 40);
    if (!tail.ok) {
      return fail(tail.message);
    }
    io.stdout(`Join log ${tail.path} (last 40 lines)\n\n${tail.text}`);
    return EXIT.ok;
  }
  // One timestamped line per step in <config dir>/join.log (never a PIN, a key or a passphrase): a failure is diagnosed from the file, and every failure message ends with its path.
  const jlog = createJoinLog({ configDir, now: () => io.now?.() ?? new Date(), onError: (m) => io.stderr(`[warn] ${m}\n`) });
  const detailed = (message: string): string => `${message}\n  Details: ${jlog.path}`;
  // `[fail] cause`, `Fix: ...`, `Details: <join log>` (the join channel keeps its own log, D-out-api).
  const jfail = (cause: string, fix: string, exit: number = EXIT.failure): number => {
    jlog.line(`failed: ${cause}`);
    io.stderr(`[fail] ${cause}\nFix: ${fix}\nDetails: ${jlog.path}\n`);
    return exit;
  };
  jlog.line(`${verb} started: ${args.via !== undefined ? `--via ${args.via}` : rest[0] !== undefined ? 'relay or code given' : args.resume ? '--resume' : 'no argument'}`);

  let code: string | undefined;
  let relayUrl = args.relay;
  // `--via <host:port>` (relay-free.md): the new machine knocks at a machine of the network instead of a relay.
  let viaAddress: AddressEntry | undefined;
  // What the LAN scan list showed for the chosen machine (an announce, not verified): checked against the key really presented before the PIN prompt.
  let scanned: { name: string; fingerprint: string } | undefined;
  if (args.via !== undefined) {
    const joinVia = 'machine join --via <host:port>';
    if (o.setup) {
      return bad(problem('`machine setup` has no --via.', joinVia, 'the first machine of a network creates it (`machine setup`); every other machine joins with `machine join --via <host:port>` (or `machine join <relay>`)'));
    }
    if (rest[0] !== undefined || args.relay !== undefined) {
      return bad(problem('--via replaces the relay: it cannot be combined with a relay argument or --relay.', joinVia, 'give either `machine join <relay>` or `machine join --via <host:port>`, not both'));
    }
    if (args.resume) {
      return bad(problem('--via has no --resume.', joinVia, 'the introduction window of the other machine closes at the first decision and keeps nothing: run `machine admin invite` there again, then `machine join --via <host:port>`'));
    }
    if (args.noWait) {
      return bad(problem('--via needs the wait: it cannot be combined with --no-wait.', joinVia, 'the introduction PIN opens a connection that must stay up until the approver answers (a no-wait join would leave nothing to resume)'));
    }
    if (args.yesFinalCode !== undefined) {
      return bad(problem('--yes-final-code does not apply to `machine join --via`.', joinVia, 'no security code is compared on this path, the PIN and the two fingerprints already authenticate both machines'));
    }
    viaAddress = parseAddress(args.via);
    if (viaAddress === undefined) {
      return bad(problem(`invalid --via "${args.via}": expected <host>:<port>.`, 'machine join --via 192.168.1.20:47921', `invalid --via "${args.via}": expected <host>:<port>, for example 192.168.1.20:47921 or [fe80::1]:47921 (the address \`machine admin invite\` prints)`));
    }
  }
  if (o.setup) {
    if (args.resume) {
      return bad(problem('`machine setup` has no --resume.', 'machine join --resume', 'to continue an enrollment that was interrupted run `machine join --resume`'));
    }
    if (args.noWait) {
      return bad(problem('--no-wait does not apply to `machine setup`.', 'machine setup', 'this machine approves its own enrollment, there is nothing to wait for'));
    }
    if (args.yesFinalCode !== undefined) {
      return bad(problem('--yes-final-code does not apply to `machine setup`.', 'machine setup', 'this machine created the admin key, there is no code to compare'));
    }
    if (rest[0] !== undefined) {
      const given = classifyJoinArgument(rest[0]);
      if (given.kind === 'code') {
        return bad(problem('`machine setup` takes the relay, not a pairing code.', 'machine setup <relay-host>', '`machine setup` asks for the relay login itself (one request you confirm in the relay console)'));
      }
      if (args.relay !== undefined) {
        return bad(problem(`the relay is given twice ("${rest[0]}" and --relay ${args.relay}).`, `machine setup ${rest[0]}`, 'give the relay once'));
      }
      relayUrl = given.relayUrl;
    }
  } else if (args.resume) {
    if (rest[0] !== undefined) {
      return bad(problem('--resume continues with the saved token: it takes no pairing code or relay argument.', 'machine join --resume', 'use --relay to check which relay the saved token belongs to'));
    }
    if (args.force) {
      return bad(problem('--resume and --force cannot be combined.', 'machine join --resume', '--force replaces the token with a new device login or pairing code'));
    }
  } else {
    if (args.yesFinalCode !== undefined && args.noWait) {
      return bad(problem('--yes-final-code needs the wait: it cannot be combined with --no-wait.', `machine join${rest[0] === undefined ? '' : ` ${rest[0]}`} --yes-final-code ${args.yesFinalCode}`));
    }
    // A positional made of digits is a pairing code, anything else is the relay (URL or bare host). Nothing: device login on the stored relay.
    if (rest[0] !== undefined) {
      const given = classifyJoinArgument(rest[0]);
      if (given.kind === 'code') {
        code = given.code;
        if (code.length > 32) {
          return bad(problem('the pairing code is longer than 32 characters.', 'machine join <pairing-code>', 'copy the code again from the relay console'));
        }
      } else {
        if (args.relay !== undefined) {
          return bad(problem(`the relay is given twice ("${rest[0]}" and --relay ${args.relay}).`, `machine join ${rest[0]}`, 'give the relay once'));
        }
        relayUrl = given.relayUrl;
      }
    }
  }
  // No default relay, never a silent one: named here, or the one stored by a previous join. `machine setup` with NO relay named, stored or logged in is the relay-free
  // setup (relay-free.md section 5): said in its output, never a silent fallback.
  const relayFreeSetup = o.setup && relayUrl === undefined && readRelayConfig(configDir) === undefined && readRelayAdminConfig(configDir) === undefined;
  // No default relay, never a silent one (continued).
  if (!args.resume && viaAddress === undefined) {
    relayUrl ??= readRelayConfig(configDir)?.relayUrl;
    if (relayUrl === undefined && !relayFreeSetup && !o.setup && code === undefined && rest[0] === undefined) {
      // No relay named or stored, no code: look for the machines of the network on this LAN (lan-discovery.md 6). `--via` stays the way to give the address yourself.
      if (args.noWait) {
        return bad(problem('--no-wait does not apply to the LAN join.', 'machine join', 'the PIN opens a connection that must stay up until the approver answers'));
      }
      if (args.yesFinalCode !== undefined) {
        return bad(problem('--yes-final-code does not apply to the LAN join.', 'machine join', 'no security code is compared on this path, the PIN and the two fingerprints already authenticate both machines'));
      }
      jlog.line('join: no relay and no --via: scanning the LAN');
      const picked = await pickFromScan({ scan: io.discoveryScan ?? realScan, ask: o.ask, say, log: jlog.line });
      if (!picked.ok) {
        return jfail(picked.cause, picked.fix);
      }
      viaAddress = picked.address;
      scanned = { name: picked.name, fingerprint: picked.fingerprint };
    } else if (relayUrl === undefined && !relayFreeSetup) {
      return bad(
        code !== undefined
          ? problem('a pairing code needs the relay.', `machine join ${code} --relay relay.example.com`, 'the relay is named once (host or URL), then stored')
          : problem(`\`machine ${verb}\` needs the relay.`, `machine ${verb} relay.example.com`, 'the relay is named once (host or URL), then stored'),
      );
    }
  }
  const timeoutSeconds = args.timeout === undefined ? DEFAULT_TIMEOUT_SECONDS : Number(args.timeout);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 86_400) {
    return bad(problem(`--timeout must be a whole number of seconds from 1 to 86400, got "${args.timeout}".`, `machine ${verb}${rest[0] === undefined ? '' : ` ${rest[0]}`} --timeout 600`));
  }

  // Decisions 70 and 135: who manages the allow list of this machine. The question is asked after the relay login and BEFORE the candidacy is posted
  // (the candidacy carries the answer); the flag answers it up front. The local key itself is created after the enrolment.
  const policyFlag = args.policy as AllowListMode | undefined;
  const alreadyLocal = readPolicyMode(configDir).mode === 'local';
  if (policyFlag === 'admin' && alreadyLocal) {
    return bad(problem('--policy admin: this machine already manages its own allow list (policy mode local).', 'machine policy delegate', '`machine policy delegate` gives the list back to the admin'));
  }
  // A machine that already joined a relay says so at once (before a step header, a scan or a login), with the way on: the saved token is kept unless --force.
  if (!o.setup && !args.resume && !args.force && args.via === undefined) {
    const joined = readRelayConfig(configDir);
    if (joined !== undefined) {
      const f = alreadyJoinedFailure({ relayUrl: joined.relayUrl, waiting: !existsSync(adminPinFile(configDir)) && readCandidacy(configDir) !== undefined });
      return jfail(f.cause, f.fix);
    }
  }
  // The steps of the path this command takes (decision 67): known now, so that the total is exact. A step already done is shown as one line.
  // The answer saved with the pending candidacy (--resume, or a `setup` run again on a saved token): reused, the question is not asked twice.
  const savedChoice = args.resume || (o.setup && readRelayConfig(configDir) !== undefined) ? readCandidacy(configDir)?.policyMode : undefined;
  // The step "Allow list" exists only when it asks something: a flag, a saved answer or a local mode decide without a question (and say nothing: the person chose it).
  const allowListStep: StepDef[] = [{ key: 'allow-list', title: 'Allow list', ...(alreadyLocal || policyFlag !== undefined || savedChoice !== undefined ? { skipped: 'decided without a question' as const } : {}) }];
  const holdsKey = existsSync(adminKeyFile(configDir));
  const selfApproving = o.setup || (holdsKey && !args.noWait && viaAddress === undefined);
  const approvalKept = args.resume && readCandidacy(configDir)?.approval !== undefined;
  const plan: StepDef[] = relayFreeSetup
    ? [
        { key: 'admin-key', title: 'Admin passphrase', ...(holdsKey ? { skipped: true as const } : {}) },
      ]
    : viaAddress !== undefined
    ? [
        ...allowListStep,
        // No security code on this path: the PIN proof and the two fingerprints authenticate both machines (T-05, decision of 2026-12-21).
        { key: 'candidacy', title: `Knock at ${describeAddress(viaAddress)} and wait for the approver` },
      ]
    : o.setup
    ? [
        { key: 'admin-key', title: 'Admin passphrase', ...(holdsKey ? { skipped: true as const } : {}) },
        { key: 'login', title: 'Relay login', ...(readRelayAdminConfig(configDir) !== undefined ? { skipped: true as const } : {}) },
        ...allowListStep,
        { key: 'candidacy', title: 'Enrolment of this machine' },
      ]
    : [
        { key: 'login', title: 'Relay login', ...(args.resume ? { skipped: true as const } : {}) },
        ...allowListStep,
        {
          key: 'candidacy',
          title: args.noWait ? 'Candidacy posted' : selfApproving ? 'Candidacy posted and approved by this machine' : 'Candidacy posted, waiting for the admin',
          ...(approvalKept ? { skipped: true as const } : {}),
        },
        // Nothing to compare when this machine approves itself, and no approval to compare before the admin acted.
        ...(selfApproving || args.noWait ? [] : [{ key: 'compare', title: 'Security code comparison' }]),
      ];
  const steps = createSteps(say, plan);
  const skippedKeys = new Set(plan.filter((d) => d.skipped !== undefined).map((d) => d.key));
  // A step that is not on this path (or is already done) is not entered: the callers of runJoin do not know which path they are on.
  const enter = (key: string): void => {
    if (steps.has(key) && !skippedKeys.has(key)) {
      steps.begin(key);
    }
  };

  // The identity: created here when there is none (name from --name or from the computer name, decision 52). Before any one-shot code is spent.
  try {
    if (args.resume) {
      readMachine(configDir);
      if (args.name !== undefined) {
        ensureMachine(configDir, { name: args.name });
      }
    } else {
      const ensured = ensureMachine(configDir, { ...(args.name !== undefined ? { name: args.name } : {}), ...(io.hostname ? { hostname: io.hostname } : {}) });
      if (ensured.note !== undefined) {
        io.stderr(`[info] ${ensured.note}\n`);
      }
      // An identity that already existed says nothing; the uuid is a fact for the log.
      if (ensured.created) {
        say(`[ok] identity created: "${ensured.machine.name}"\n`);
        out.detail(`identity created: uuid ${ensured.machine.uuid}`);
      }
    }
  } catch (e) {
    if (e instanceof NotInitializedError) {
      return fail(getErrorMessage(e));
    }
    throw e;
  }

  const effectiveRelay = args.resume ? readRelayConfig(configDir)?.relayUrl : relayUrl === undefined ? undefined : normalizeRelayUrl(relayUrl);
  let passphrase: string | undefined;
  // Ctrl-C stops a wait cleanly (token and candidacy kept) instead of killing the process mid-write.
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  const timing = io.timing ?? { ...realTiming(), signal: controller.signal };

  // `setup`: the admin key and the relay login, when this machine has none yet. Both are kept on a re-run.
  if (o.setup) {
    try {
      if (!holdsKey) {
        // The existing-key check comes before any question, and before the header.
        assertCanInitAdminKey(configDir);
        enter('admin-key');
        const created = await createAdminKey(ctx, o.prompt, o.ask, say);
        passphrase = created.passphrase;
        say(`[ok] admin key created (id ${created.adminKeyId})\n`);
      } else if (args.hint !== undefined) {
        out.warn('--hint ignored: the admin key already exists on this machine, its hint cannot change here');
      }
      if (!relayFreeSetup && readRelayAdminConfig(configDir) === undefined) {
        enter('login');
        // ONE login confirmed in the relay console (decision 59): a token of the machine-admin scope. Without a relay token yet it is also this machine's
        // relay token (relay.json), so the second login of the old flow is gone. A relay that predates the scope fails loudly, never falls back to full access.
        const alsoMachineToken = readRelayConfig(configDir) === undefined;
        if (io.timing === undefined) {
          process.once('SIGINT', onSigint);
        }
        try {
          const login = await adminLoginByConsole(configDir, {
            relayUrl: effectiveRelay as string,
            force: false,
            name: readMachine(configDir).name,
            timing,
            say,
            restart: 'run `machine setup` again (what was created is kept)',
            asMachineToken: alsoMachineToken,
            setup: true,
            ...(io.now ? { now: io.now } : {}),
          });
          say(`[ok] ${alsoMachineToken ? 'relay' : 'admin'} login approved, token "${login.label}" saved for ${login.relayUrl} (MACHINE ADMIN: it cannot manage tokens)\n`);
        } finally {
          process.removeListener('SIGINT', onSigint);
        }
      }
    } catch (e) {
      if (e instanceof AdminLoginInputError) {
        return bad(problem(getErrorMessage(e), e.fix, e.detail));
      }
      // A relay that predates the scope: the message already names what to run next.
      if (e instanceof AccessLoginUnsupportedError) {
        return fail(`${getErrorMessage(e)}. What was created (identity, admin key) is kept`);
      }
      if (e instanceof RelayError) {
        return fail(`${getErrorMessage(e)}. Nothing else was done; run \`machine setup\` again (what was created is kept)`);
      }
      throw e;
    }
  }

  if (relayFreeSetup) {
    enter('done');
    const own = readMachine(configDir);
    out.detail(`setup: relay-free network, machine ${own.uuid}`);
    emit({ relayFree: true, name: own.name, uuid: own.uuid }, setupDoneScreen(own, args.autoStartup));
    return EXIT.ok;
  }

  // The machine that holds the admin key approves its own candidacy: it needs the admin relay token, said BEFORE anything is spent.
  const holdsAdminKey = existsSync(adminKeyFile(configDir));
  const selfApproves = holdsAdminKey && !args.noWait && viaAddress === undefined;
  if (selfApproves) {
    const adminToken = readRelayAdminConfig(configDir);
    if (adminToken === undefined) {
      return fail(`this machine holds the admin key, so it approves its own enrollment, but one step is missing. ${missingAdminTokenMessage(configDir, effectiveRelay)}; then run \`machine ${args.resume ? 'join --resume' : `join${effectiveRelay !== undefined ? ` ${effectiveRelay}` : ''}`}\` again`);
    }
    if (effectiveRelay !== undefined && adminToken.relayUrl !== effectiveRelay) {
      return fail(`the admin token of this machine belongs to ${adminToken.relayUrl}, not ${effectiveRelay}: join that relay, or ${adminLoginFix({ relay: effectiveRelay, force: true })} (an admin login of ${effectiveRelay})`);
    }
  }

  let chosenMode: AllowListMode | undefined;
  // Widened on purpose: it is assigned inside decideAllowList, which TypeScript does not follow in the narrowing below.
  let chosenHow = 'already-local' as AllowListHow | 'saved' | 'already-local';
  let relayLacksPolicyMode = false;
  const decideAllowList = async (): Promise<AllowListMode> => {
    if (chosenMode !== undefined) {
      return chosenMode;
    }
    if (alreadyLocal) {
      chosenMode = 'local';
      return chosenMode;
    }
    enter('allow-list');
    if (policyFlag === undefined && savedChoice !== undefined) {
      jlog.line(`allow list: ${savedChoice} (the answer saved with the pending candidacy)`);
      chosenMode = savedChoice;
      chosenHow = 'saved';
      return chosenMode;
    }
    if (policyFlag !== undefined && savedChoice !== undefined && savedChoice !== policyFlag) {
      io.stderr(`[warn] --policy ${policyFlag} differs from the answer saved with the pending candidacy (${savedChoice}): the admin may have seen ${savedChoice} on it. ${policyFlag} applies to this machine\n`);
    }
    const chosen = await chooseAllowList({ ...(policyFlag !== undefined ? { flag: policyFlag } : {}), ask: o.ask, say, warn: io.stderr });
    chosenMode = chosen.mode;
    chosenHow = chosen.how;
    return chosenMode;
  };

  if (io.timing === undefined) {
    process.once('SIGINT', onSigint);
  }
  let distributionFailed = false;
  let viaInfo: { address: AddressEntry } | undefined;
  /** `--via`: the same enrollment as the relay flow, through a machine of the network (joinVia.ts). */
  const joinThrough = async (address: AddressEntry): Promise<FlowResult> => {
    const joined = await runJoinVia(configDir, {
      address,
      ...(scanned !== undefined ? { name: scanned.name, announcedFingerprint: scanned.fingerprint } : {}),
      prompt: o.pinPrompt ?? o.ask,
      log: jlog.line,
      ask: o.ask,
      say,
      ...(io.now ? { now: io.now } : {}),
      ...(io.hostname ? { hostname: io.hostname } : {}),
      chooseAllowList: decideAllowList,
      timeoutMs: timeoutSeconds * 1000,
      ...(timing.signal ? { signal: timing.signal } : {}),
      step: enter,
    });
    viaInfo = { address: joined.address };
    const own = readMachine(configDir);
    return { status: 'enrolled', posted: { relayUrl: '', label: '', name: own.name, candidacyId: '', verificationCode: '', expiresAt: 0 }, enrolled: joined.enrolled };
  };
  let result: FlowResult;
  try {
    result = viaAddress !== undefined ? await joinThrough(viaAddress) : await runJoin(configDir, {
      ...(code !== undefined ? { code } : {}),
      resume: args.resume,
      // `setup` saved the relay token of this machine (or an earlier run did): no second login.
      ...(o.setup && readRelayConfig(configDir) !== undefined ? { useSavedToken: true } : {}),
      ...(relayUrl !== undefined ? { relayUrl } : {}),
      force: args.force,
      wait: !args.noWait,
      timeoutMs: timeoutSeconds * 1000,
      ...(args.yesFinalCode !== undefined ? { yesFinalCode: args.yesFinalCode } : {}),
      ask: o.ask,
      timing,
      ...(io.now ? { now: io.now } : {}),
      ...(io.hostname ? { hostname: io.hostname } : {}),
      say,
      step: enter,
      // Without step headers (fewer than 4 steps) the relay login names itself.
      titled: steps.total < MIN_NUMBERED_STEPS,
      // Decision 135: the question comes before the candidacy is posted, and the candidacy carries the answer.
      policy: {
        choose: decideAllowList,
        warn: (text) => {
          relayLacksPolicyMode = true;
          io.stderr(text);
        },
      },
      // Decision 55: the candidacy code is internal (the admin machine recomputes it and refuses a different one); a person compares the security code only.
      onPosted: (p) => {
        if (args.json && args.noWait) {
          return;
        }
        // The machine that holds the admin key approves its own candidacy a moment later: its enrollment line follows, nothing to say here.
        out.detail(`join: ${p.resumed ? 'resumed on' : 'joined'} ${p.relayUrl} as "${p.name}" (token "${p.label}"), candidacy ${p.candidacyId} posted, it ${expiryText(p.expiresAt, epochSeconds())}`);
        say(joinedLine({ relayUrl: p.relayUrl, name: p.name, label: p.label, resumed: p.resumed, selfApproves, expiry: expiryText(p.expiresAt, epochSeconds()) }));
        if (args.verbose && !selfApproves) {
          say(`Candidacy code (--verbose; the admin machine recomputes it itself, there is nothing to compare): ${p.verificationCode}\n`);
        }
      },
      ...(selfApproves
        ? {
            beforeWait: async (state) => {
              const own = readMachine(configDir);
              // The passphrase just chosen by `setup` signs this enrollment too: it is typed once, not three times.
              let reuse = passphrase;
              const signPrompt: Prompt = async (label) => {
                if (reuse === undefined) {
                  return o.prompt(label);
                }
                const typed = reuse;
                reuse = undefined;
                return typed;
              };
              try {
                const approved = await runApprove(configDir, {
                  id: state.id,
                  selfJoin: { id: state.id, uuid: own.uuid, identityPublicKey: own.identity.publicKey, random: state.random, name: state.name },
                  ...(effectiveRelay !== undefined ? { relayUrl: effectiveRelay } : {}),
                  reject: false,
                  verbose: args.verbose,
                  prompt: signPrompt,
                  detail: out.detail,
                  ask: o.ask,
                  say,
                  now: epochSeconds,
                });
                if (approved.kind === 'approved') {
                  if (approved.distribution.formatted.err) {
                    io.stderr(approved.distribution.formatted.err);
                  }
                  if (approved.distribution.formatted.failed) {
                    distributionFailed = true;
                  }
                }
                return approved.kind === 'approved';
              } catch (e) {
                if (e instanceof PromptTimeoutError) {
                  throw e;
                }
                throw new Error(`${(e as Error).message}. This machine's candidacy ${state.id} ${expiryText(state.expiresAt, epochSeconds())}: run \`machine join --resume\` to try again`);
              }
            },
          }
        : {}),
    });
  } catch (e) {
    // `setup` keeps the relay token it saved: say so, the re-run reuses it (no second login).
    const savedToken = o.setup && readRelayConfig(configDir) !== undefined ? '. The relay token of this machine is saved: run `machine setup` again, it is reused (no new login)' : '';
    jlog.line(`failed: ${(e as Error).message}`);
    if (e instanceof RelayError || e instanceof NotInitializedError) {
      return fail(detailed(`${getErrorMessage(e)}${savedToken}`));
    }
    if (e instanceof Error) {
      Object.assign(e, { message: detailed(getErrorMessage(e)) });
    }
    throw e;
  } finally {
    process.removeListener('SIGINT', onSigint);
  }

  // Nothing is started at login unless --auto-startup was given: otherwise only a suggestion (stderr with --json, so stdout stays one JSON document).
  const startupHint = args.autoStartup ? '' : 'To start machine at login run: machine startup enable\n';
  // The text of the screen suggests it as a step; the hint is kept for --json (stderr) and the pending-candidacy screen.
  // A paragraph of its own (the human reads the next steps, then the optional one).
  const startupSpaced = startupHint === '' ? '' : `\n${startupHint}`;
  // Decision 70: the step "Allow list", once this machine is enrolled. A failure here never undoes the enrolment: the machine keeps the default (the admin), the failure is reported at the end.
  let allowMode: AllowListMode = alreadyLocal ? 'local' : 'admin';
  let allowKeyId: string | undefined;
  let allowProblem: { cause: string; fix: string } | undefined;
  if (result.status === 'enrolled' && !alreadyLocal) {
    // The question was asked before the candidacy (decideAllowList); only what it chose is done here.
    const chosen = { mode: await decideAllowList(), how: chosenHow };
    if (chosen.mode === 'local') {
      try {
        const enabled = await runLocalEnable(configDir, { prompt: o.prompt, ask: o.ask, say, warn: io.stderr, now: epochSeconds });
        allowMode = 'local';
        allowKeyId = enabled.keyId;
        say(`[ok] this machine manages its own allow list (policy key ${enabled.keyId})\n`);
      } catch (e) {
        if (e instanceof PromptTimeoutError) {
          throw e;
        }
        allowProblem = { cause: `this machine is enrolled, but its allow list could not be taken over: ${(e as Error).message}`, fix: 'the admin still manages it (the default); run `machine policy local enable` to try again' };
      }
    }
  }
  // Said again here: the warning of a relay that did not carry the choice scrolls away.
  const relayLine = relayLacksPolicyMode ? `allow list: the relay did not carry it, so the admin sees "not declared" on the candidacy: tell them you chose ${chosenMode ?? allowMode}\n` : '';
  enter('done');
  if (result.status === 'posted') {
    const chosenMode2 = chosenMode ?? allowMode;
    const chosenLine = `allow list chosen: ${chosenMode2} (sent with the candidacy${chosenMode2 === 'local' && !alreadyLocal ? '; the local key is created by `machine join --resume` once the admin approved' : ''})\n`;
    emit(result.posted, relayLine + chosenLine + postedNext() + startupSpaced);
  } else {
    const e = result.enrolled;
    const via = viaInfo as { address: AddressEntry } | undefined;
    const screen = enrolledScreen({
      name: e.self.name,
      uuid: e.self.uuid,
      adminKeyId: e.adminKeyId,
      peers: e.peers,
      isAdminMachine: e.isAdminMachine,
      allowMode,
      ...(allowKeyId !== undefined ? { allowKeyId } : {}),
      relayUrl: result.posted.relayUrl,
      ...(via !== undefined ? { via: describeAddress(via.address) } : {}),
      ...(relayLacksPolicyMode ? { relayLacksPolicyMode: chosenMode ?? allowMode } : {}),
      adminKeyCopyText: shortCopyText(e.adminKeyCopy),
      ...(e.adminKeyCopy.auditWarning !== undefined ? { adminKeyCopyWarning: e.adminKeyCopy.auditWarning } : {}),
      startupEnabled: args.autoStartup,
    });
    out.detail(`enrolled: ${e.adminKeyCopy.text}`);
    for (const d of enrolledDetails({ name: e.self.name, uuid: e.self.uuid, adminKeyId: e.adminKeyId, peers: e.peers, isAdminMachine: e.isAdminMachine, allowMode, relayUrl: result.posted.relayUrl, ...(via !== undefined ? { via: describeAddress(via.address) } : {}) })) out.detail(d);
    emit({ ...e, ...(via !== undefined ? { via: describeAddress(via.address) } : { relayUrl: result.posted.relayUrl }), policyMode: allowMode }, screen);
  }
  if (args.json && startupHint) {
    io.stderr(startupHint);
  }
  if (args.autoStartup) {
    // A failure here never undoes the join: it is reported and the exit code says so.
    const problem = await enableAfterJoin(ctx, say);
    if (problem !== undefined) {
      const what = problem.jobRegistered ? 'joined the relay and the startup job is registered, but the daemon is not running' : 'joined the relay, but the startup job could not be enabled';
      return jfail(`${what}: ${problem.message}`, 'the enrollment is kept; fix the cause, then run `machine startup enable`');
    }
  }
  if (allowProblem !== undefined) {
    return jfail(allowProblem.cause, allowProblem.fix);
  }
  return distributionFailed ? EXIT.failure : EXIT.ok;
}
