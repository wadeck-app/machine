import { problem, usageFail } from './usageFail.js';
import { IDLE_MAX_MINUTES, IDLE_MIN_MINUTES, INSTALLABLES, InstallError, findInstallable, parseIdleMinutes, parseIdleRdpMinutes, parseIdleSshMinutes, parseIdleWakeGraceMinutes, IDLE_WAKE_GRACE_MAX_MINUTES, IDLE_WAKE_GRACE_MIN_MINUTES, type Installable, getErrorMessage } from '@wadeck-app/machine-core';
import { EXIT, type CliIo, type CommandContext, type Parsed, type UsageProblem } from './cliTypes.js';
import { NotInitializedError } from './errors.js';
import { readMachine } from './identity.js';
import { realInstallEnv, type InstallEnv } from './installEnv.js';
import { runInstallFlow, type FlowOptions } from './installFlow.js';
import { installedStatusLines, listStatuses, statusBlock, type ItemStatus } from './installStatus.js';

// `machine install [<id> | status] [--dry-run | --check | --refresh | --remove] [--yes]`: thin front-end over installFlow.ts, installStatus.ts and the registry of machine-core.
// LOCAL ONLY: no daemon command, peer frame or app-module route exists for it (hard rule 7: the daemon is never elevated).

interface IdleFlag {
  flag: string;
  value: (args: Parsed) => string | undefined;
  parse: (text: string) => unknown;
  /** What the flag sets: kept in the command log, not on the screen. */
  what: string;
  example: string;
}

const IDLE_FLAGS: IdleFlag[] = [
  { flag: '--minutes', value: (a) => a.minutes, parse: parseIdleMinutes, what: `the idle time before the box suspends, ${IDLE_MIN_MINUTES} to ${IDLE_MAX_MINUTES}`, example: '30' },
  { flag: '--rdp-minutes', value: (a) => a.rdpMinutes, parse: parseIdleRdpMinutes, what: `the input idle time from which an open RDP connection no longer keeps the box awake, ${IDLE_MIN_MINUTES} to ${IDLE_MAX_MINUTES}`, example: '20' },
  { flag: '--ssh-minutes', value: (a) => a.sshMinutes, parse: parseIdleSshMinutes, what: `the input idle time of the tty of an ssh session from which it no longer keeps the box awake, ${IDLE_MIN_MINUTES} to ${IDLE_MAX_MINUTES}`, example: '20' },
  { flag: '--wake-grace-minutes', value: (a) => a.wakeGraceMinutes, parse: parseIdleWakeGraceMinutes, what: `how long the box is not suspended automatically after a resume, ${IDLE_WAKE_GRACE_MIN_MINUTES} to ${IDLE_WAKE_GRACE_MAX_MINUTES}`, example: '5' },
];

/** The flags of `install` used where they do not belong, or in a combination that means nothing. Undefined when the command line is fine. */
export function installFlagProblem(command: string, rest: string[], args: Parsed): UsageProblem | undefined {
  for (const f of IDLE_FLAGS) {
    const value = f.value(args);
    // `machine admin invite --minutes` is the window of an introduction, not of the install.
    if (value === undefined || (f.flag === '--minutes' && command === 'admin' && rest[0] === 'invite')) {
      continue;
    }
    const fix = `machine install idle-suspend ${f.flag} ${f.example}`;
    if (command !== 'install' || rest[0] !== 'idle-suspend') {
      return { cause: `${f.flag} only applies to \`machine install idle-suspend\`.`, fix, detail: `${f.flag}: ${f.what}` };
    }
    if (args.check || args.remove) {
      return { cause: `${f.flag} sets what is installed: not with ${args.check ? '--check' : '--remove'}.`, fix: `machine install idle-suspend ${f.flag} ${value}`, detail: 'it goes with the install, --refresh or --dry-run of `machine install idle-suspend`' };
    }
    try {
      f.parse(value);
    } catch (e) {
      if (!(e instanceof InstallError)) {
        throw e;
      }
      // "<what is wrong>: for example `<command>`": the example is the fix.
      const m = /^(.*?)(?:: for example `([^`]+)`)?$/s.exec((e as Error).message);
      const cause = (m?.[1] ?? (e as Error).message).replace(/\.?$/, '.');
      return { cause, fix: m?.[2] ?? fix };
    }
  }
  // `machine audit prune|migrate` also takes --yes and --dry-run (validated by the audit command itself).
  const auditCommand = command === 'audit';
  // `machine batch-allow --check` and `machine admin allow-set-all --check` validate a manifest offline: their own command refuses what does not belong to it.
  const used: string[] = [...(args.yes && !auditCommand ? ['--yes'] : []), ...(args.dryRun && !auditCommand ? ['--dry-run'] : []), ...(args.check && command !== 'batch-allow' && !(command === 'admin' && rest[0] === 'allow-set-all') ? ['--check'] : []), ...(args.refresh ? ['--refresh'] : [])];
  if (command !== 'install') {
    return used.length === 0 ? undefined : { cause: `${used.join(', ')} only ${used.length > 1 ? 'apply' : 'applies'} to \`machine install <id>\`.`, fix: `machine install <id> ${used[0] as string}` };
  }
  const flags = [...used, ...(args.remove ? ['--remove'] : [])];
  if (rest[0] === 'status' && flags.length > 0) {
    return { cause: `\`machine install status\` takes no ${flags[0] as string}.`, fix: `machine install <id> ${flags[0] as string}`, detail: 'status only reads, and accepts --json' };
  }
  if (rest.length === 0 && flags.length > 0) {
    return { cause: `${flags[0] as string} needs an id.`, fix: `machine install <id> ${flags[0] as string}`, detail: '`machine install` lists the ids' };
  }
  if (args.check && flags.length > 1) {
    const other = flags.filter((f) => f !== '--check');
    return { cause: `--check only reads: it cannot be combined with ${other.join(' or ')}.`, fix: `machine install ${rest[0] as string} --check` };
  }
  if (args.refresh && args.remove) {
    return { cause: '--refresh (writes the plan again) and --remove (removes it) cannot be combined.', fix: `machine install ${rest[0] as string} --refresh` };
  }
  return undefined;
}

function listText(statuses: ItemStatus[], columns: number | undefined): string {
  const lines = ['machine install: what can be set up on this machine (local only)', ''];
  const now = Date.now();
  for (const status of statuses) {
    lines.push(...statusBlock(status, { columns, now }));
  }
  lines.push(
    '',
    'Usage: machine install <id> [--check | --dry-run | --refresh | --remove] [--json]',
    '  no flag: print the plan, run it with sudo (your password confirms)',
    '  --check: the state (exit 0 only when up to date)   --dry-run: the plan only',
    '  --refresh: write the plan again   --remove: remove exactly what was installed',
    'More: machine install --help (every flag)',
  );
  return `${lines.join('\n')}\n`;
}

/** The lines of `machine status` for the installed items (read-only, no sudo): see installedStatusLines. */
export const installedItemsForStatus = (io: CliIo, configDir: string): ReturnType<typeof installedStatusLines> => installedStatusLines({ ...realInstallEnv(), ...io.install, context: { configDir: io.install?.context?.configDir ?? configDir } });

export async function runInstallCommand(ctx: CommandContext): Promise<number> {
  const { args, rest, io, emit, fail, configDir } = ctx;
  // What the plans take from the command line: the configuration folder (idle-suspend reads its audit log) and --minutes (checked by installFlagProblem).
  // A test double may name another configuration folder; --minutes always comes from the command line.
  const context = { configDir: io.install?.context?.configDir ?? configDir, ...(args.minutes === undefined ? {} : { minutes: parseIdleMinutes(args.minutes) }), ...(args.rdpMinutes === undefined ? {} : { rdpMinutes: parseIdleRdpMinutes(args.rdpMinutes) }), ...(args.sshMinutes === undefined ? {} : { sshMinutes: parseIdleSshMinutes(args.sshMinutes) }), ...(args.wakeGraceMinutes === undefined ? {} : { wakeGraceMinutes: parseIdleWakeGraceMinutes(args.wakeGraceMinutes) }) };
  const env: InstallEnv = { ...realInstallEnv(), ...io.install, context };
  // `machine install` and `machine install status` are the same read-only list, with the state of every item on this machine.
  if (rest.length === 0 || rest[0] === 'status') {
    const statuses = await listStatuses(env);
    // The width logic of `machine log --follow`: the terminal's own (a test double may give it), unknown when the output is not a terminal.
    const columns = io.columns?.() ?? (io.columns === undefined && process.stdout.isTTY ? process.stdout.columns : undefined);
    emit({ platform: env.platform, installables: statuses }, listText(statuses, columns));
    return EXIT.ok;
  }
  const id = rest[0] as string;
  const def: Installable | undefined = findInstallable(id);
  if (def === undefined) {
    return usageFail(ctx, problem(`unknown installable ${JSON.stringify(id.slice(0, 40))}.`, 'machine install', `\`machine install\` lists them (${INSTALLABLES.map((d) => d.id).join(', ')})`));
  }

  const mode: FlowOptions['mode'] = args.check ? 'check' : args.remove ? 'remove' : args.refresh ? 'refresh' : 'install';
  // The name of this machine is only needed for the lines printed after a change; a machine without an identity still installs, with a warning.
  let machineName: string | undefined;
  if (mode !== 'check' && !args.dryRun) {
    try {
      machineName = readMachine(configDir).name;
    } catch (e) {
      if (!(e instanceof NotInitializedError)) {
        throw e;
      }
    }
  }
  // With --json stdout is ONE document: the prose goes to stderr.
  const say = args.json ? io.stderr : io.stdout;
  let result: Awaited<ReturnType<typeof runInstallFlow>>;
  try {
    result = await runInstallFlow(
      def,
      { mode, dryRun: args.dryRun, yes: args.yes, ...(machineName === undefined ? {} : { machineName }) },
      env,
      {
        say,
        warn: io.stderr,
      },
    );
  } catch (e) {
    // A refusal that names its fix (`\n  fix: ...`): the cause, the Fix and the log on the screen. Any other error keeps its own message.
    const message = e instanceof InstallError ? getErrorMessage(e) : '';
    const at = message.lastIndexOf('\n  fix: ');
    if (at === -1) {
      throw e;
    }
    const fix = message.slice(at + '\n  fix: '.length);
    return ctx.out.fail(message.slice(0, at), `${fix.charAt(0).toLowerCase()}${fix.slice(1)}`, EXIT.failure);
  }
  if (args.json) {
    emit(result.document, '');
  }
  return result.exit;
}
