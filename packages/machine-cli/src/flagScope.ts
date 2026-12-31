import { checkHint } from '@wadeck-app/machine-core';
import { blockFlagProblem } from './blockFlags.js';
import { logOnlyFlagProblem } from './cliActivity.js';
import { hasHelpTopic } from './cliHelp.js';
import { installFlagProblem } from './cliInstall.js';
import type { Parsed, UsageProblem } from './cliTypes.js';
import { MAX_PROMPT_TIMEOUT_SECONDS } from './prompt.js';

// What is wrong with a command line before anything runs: an argument or a flag where it does not belong. Pure (no I/O): the first problem found,
// as the cause (one sentence) and the exact command to type instead (usage errors are `[fail] cause`, `Fix: fix`, never a pasted usage block).
// The order of the checks is part of the behaviour: the first one that applies wins.

/** The `machine admin` subcommands that send a signed document to a machine (wake: --wake and --no-wake apply). */
const DOCUMENT_SENDING_ADMIN = new Set(['allow', 'allow-set', 'allow-set-all','block', 'cmd-alias', 'sign-policy', 'resend', 'notify-to', 'approve', 'revoke', 'rename', 'alias', 'share-key']);

/** The commands that take no argument, or at most one: a typo is refused instead of silently ignored. */
const MAX_POSITIONAL: Record<string, number> = { init: 0, status: 0, list: 0, daemon: 0, stop: 0, resolve: 1, join: 1, setup: 1, ping: 1, wake: 1, 'wake-info': 1, network: 3, allowed: 1, requests: 1, 'run-defaults': 0, 'hold-limits': 0, carry: 2, log: 0, install: 1, 'batch-allow': 1, send: 2, outbox: 1, inbox: 2 }; // run-log

/** The fix of `unexpected argument` and of an unknown option: the help of the command when it has one, else the list of commands. */
export function helpFix(command: string | undefined): string {
  return command !== undefined && hasHelpTopic(command) ? `machine help ${command}` : 'machine --help';
}

const p = (cause: string, fix: string, detail?: string): UsageProblem => (detail === undefined ? { cause, fix } : { cause, fix, detail });

/** `--flag value` as typed, or the bare flag. */
const typed = (flag: string, value: unknown): string => (value === undefined || value === true ? flag : `${flag} ${String(value)}`);

/**
 * `command` and `rest` are the positional arguments, `line` the command line as typed up to `--` (the fix of a stray `--`).
 * Returns undefined when the command line is fine.
 */
export function usageProblem(command: string, rest: string[], args: Parsed, line: string): UsageProblem | undefined {
  const allowed = MAX_POSITIONAL[command];
  if (allowed !== undefined && rest.length > allowed) {
    return p(`unexpected argument "${rest[allowed]}" for \`machine ${command}\`.`, helpFix(command));
  }
  const policyAllow = command === 'policy' && rest[0] === 'allow';
  // The deny list (deny-list.md): `machine admin block` and `machine policy block`. A block has no lifetime, no input and no peer list (DL-2, DL-4, DL-5), and no --list (the lists show it).
  const blockCommand = (command === 'admin' || command === 'policy') && rest[0] === 'block';
  if (blockCommand) {
    const blockProblem = blockFlagProblem(command, args);
    if (blockProblem !== undefined) {
      return blockProblem;
    }
  }
  if (args.passthrough.length > 0 && command !== 'run' && command !== 'distribute' && !(command === 'admin' && rest[0] === 'allow') && !policyAllow && !blockCommand && command !== 'actor' && !((command === 'admin' || command === 'policy') && rest[0] === 'cmd-alias')) {
    return p('"--" only introduces a command line on `machine run`, `machine distribute`, `machine admin|policy allow` and `machine admin|policy block`.', `machine ${line}`);
  }
  if (args.actor !== undefined && command !== 'distribute' && !(command === 'admin' && rest[0] === 'allow') && !policyAllow) {
    return p('--actor only applies to `machine distribute`, `machine admin allow` and `machine policy allow`.', `machine distribute --actor ${args.actor} -- <command>`, 'a message to the actor of that name (`machine actor list` on the target)');
  }
  if (args.attach !== undefined && (command !== 'distribute' || rest.length > 0)) {
    return p('--attach only applies to sending a message: `machine distribute --actor <name> --attach <file> -- <command>`.', 'machine distribute --actor <name> --attach <file> -- <command>');
  }
  const peerConnect = command === 'peer' && rest[0] === 'connect';
  if (args.network !== undefined && !peerConnect) {
    return p('--network only applies to `machine peer connect <machine> --network <name> ...`.', 'machine peer connect <machine> --network <name> --address <host:port>', 'it is the network file that command acts on; `machine network use <name>` switches the active network');
  }
  if (args.via !== undefined && command !== 'join') {
    return p('--via only applies to `machine join`.', 'machine join --via <host:port>', 'it enrolls through a machine of the network: `machine help join`');
  }
  if (args.log && command !== 'join') {
    return p('--log only applies to `machine join`.', 'machine join --log', '`machine log` is the activity log of this machine, `machine join --log` the last lines of the join diagnostic log');
  }
  if (args.closeWindow === true && !(command === 'admin' && rest[0] === 'invite')) {
    return p('--close only applies to `machine admin invite`.', 'machine admin invite --close', 'it closes the introduction window of this machine');
  }
  const policyOps = command === 'admin' && rest[0] === 'policy' && rest[1] === 'ops';
  if ((args.to !== undefined || args.resend) && !(command === 'admin' && rest[0] === 'share-key') && !(policyOps && args.to === undefined)) {
    return p(`${args.to !== undefined ? '--to' : '--resend'} only applies to \`machine admin share-key\`${args.to === undefined ? ' and `machine admin policy ops`' : ''}.`, `machine admin share-key --to <machine>${args.to === undefined ? ' --resend' : ''}`);
  }
  if ((args.list || args.remove) && !(command === 'admin' && (rest[0] === 'allow' || ((rest[0] === 'notify-to' || rest[0] === 'message-rights') && args.list && !args.remove))) && !policyAllow && !(blockCommand && args.remove && !args.list) && !(peerConnect && args.remove && !args.list) && !(command === 'install' && args.remove && !args.list)) {
    const flag = args.list ? '--list' : '--remove';
    return p(`${flag} does not apply to \`machine ${command}\`.`, args.list ? 'machine admin allow <machine> --list' : 'machine admin allow <machine> --remove -- <command>', '--list and --remove apply to `machine admin allow`, `machine policy allow`, the block commands (--remove) and `machine peer connect <machine> --remove`');
  }
  const installProblem = installFlagProblem(command, rest, args);
  if (installProblem !== undefined) {
    return installProblem;
  }
  const adminAllow = command === 'admin' && rest[0] === 'allow';
  const adminAllowSet = command === 'admin' && rest[0] === 'allow-set';
  const adminAllowSetAll = command === 'admin' && rest[0] === 'allow-set-all';
  if (args.aliasDefs !== undefined && !adminAllowSetAll) {
    return p('--alias-defs only applies to `machine admin allow-set-all`.', `machine admin allow-set-all --manifest <file|-> --alias-defs ${args.aliasDefs}`, 'the alias definitions of each machine: the commands are the same everywhere, the path of each program is local');
  }
  for (const [flag, values] of [['--replace-alias', args.replaceAlias], ['--drop-alias', args.dropAlias]] as const) {
    if (values !== undefined && !adminAllowSetAll) {
      return p(`${flag} only applies to \`machine admin allow-set-all\`.`, `machine admin allow-set-all --manifest <file|-> ${flag} ${values[0] as string} --check`, flag === '--replace-alias' ? 'the definition of the alias in the manifest or --alias-defs replaces the signed text on every machine' : 'the alias and the entries that use it are removed on every machine that has it');
    }
  }
  if (args.messageRight !== undefined && !adminAllowSetAll) {
    return p('--message-right only applies to `machine admin allow-set-all`.', `machine admin allow-set-all --message-right ${args.messageRight[0] as string} --check`, 'adds a message right <topic>:<origin>:<receiver> to the network-wide document, signed with the same passphrase as the policies (to add one alone: `machine admin message-rights allow`)');
  }
  if (args.machines !== undefined && !adminAllowSetAll) {
    return p('--machines only applies to `machine admin allow-set-all`.', `machine admin allow-set-all --manifest <file|-> --machines ${args.machines}`, 'the machines the manifest is allowed on (default: every trusted machine)');
  }
  // MACH-168: the same set flags and lifetime on the machine that holds the set (policy mode local); cliPolicy.ts words each refusal for its own command.
  const policySet = command === 'policy' && (rest[0] === 'allow-set' || rest[0] === 'deny-set');
  const setFlag: Array<[string, unknown]> = [['--entries', args.entries], ['--aliases', args.aliasPicks], ['--all-entries', args.allEntries === true ? true : undefined], ['--deny', args.denySet === true ? true : undefined]];
  const setFlagUsed = setFlag.find(([, v]) => v !== undefined);
  if (setFlagUsed !== undefined && !adminAllowSet && !policySet) {
    return p(`${setFlagUsed[0]} only applies to \`machine admin allow-set\`.`, `machine admin allow-set <machine> <set-id> ${typed(setFlagUsed[0], setFlagUsed[1])}`, '`machine requests <machine>` lists the sets and their entries; `machine requests --deny <id>` takes the id of a held request');
  }
  const lifetimeFlags: Array<[string, string | undefined]> = [['--times', args.times], ['--for', args.for], ['--until', args.until]];
  const lifetimeFlag = lifetimeFlags.find(([, v]) => v !== undefined);
  // `machine run` also takes --times and --for (and --why): what the CALLER asks of the owner of a held request (the owner decides, decision 96). --until is not a request.
  const runAsk = command === 'run' && args.until === undefined;
  if (lifetimeFlag !== undefined && !adminAllow && !adminAllowSet && !adminAllowSetAll && !policyAllow && !policySet && !runAsk) {
    return p(`${lifetimeFlag[0]} only applies to \`machine admin allow\`, \`machine admin allow-set\`, \`machine policy allow\` and \`machine run\`.`, `machine admin allow <machine> ${typed(lifetimeFlag[0], lifetimeFlag[1])} -- <command>`, 'the lifetime of an allowed entry (permanent by default); on `machine run` it is what you ask the owner for, who decides');
  }
  const allowCommand = adminAllow || policyAllow;
  if (args.stdin !== undefined && command !== 'run' && !allowCommand) {
    return p('--stdin only applies to `machine run`, `machine admin allow` and `machine policy allow`.', `machine run <machine> --stdin ${args.stdin} -- <command>`, 'on `run` --stdin <file|-> is the payload for the stdin of the command; on `allow` --stdin text|json is the input the entry accepts');
  }
  if (args.stdinFormat !== undefined && command !== 'run') {
    return p('--stdin-format only applies to `machine run`.', `machine run <machine> --stdin <file> --stdin-format ${args.stdinFormat} --stdin-chars letters -- <command>`, 'the format of an allow entry is `--stdin text|json` of `machine admin allow` and `machine policy allow`');
  }
  if ((args.stdinMax !== undefined || args.stdinChars !== undefined) && !(allowCommand && args.stdin !== undefined) && command !== 'run') {
    return p(`${args.stdinMax !== undefined ? '--stdin-max' : '--stdin-chars'} only applies with --stdin on \`machine admin allow\`, \`machine policy allow\` and \`machine run\`.`, 'machine admin allow <machine> --stdin json --stdin-chars letters+digits+space -- <command>');
  }
  if (allowCommand && args.stdin !== undefined && (args.list || args.remove)) {
    return p('--stdin cannot be combined with --list or --remove.', `${allowBase(policyAllow)} ${args.list ? '--list' : '--remove -- <command>'}`);
  }
  if (args.manifest !== undefined && command !== 'batch-allow' && !adminAllow && !adminAllowSetAll) {
    return p('--manifest only applies to `machine batch-allow`, `machine admin allow` and `machine admin allow-set-all`.', `machine batch-allow <machine> --manifest ${args.manifest} --check`, 'the JSON document of the commands a tool needs');
  }
  const batchFlag: Array<[string, unknown, string]> = [['--status', args.batchStatus === true ? true : undefined, 'machine batch-allow <machine> --manifest <file> --status'], ['--withdraw', args.withdraw, `machine batch-allow <machine> --withdraw ${String(args.withdraw)}`], ['--ttl', args.ttl, `machine batch-allow <machine> --manifest <file> --ttl ${String(args.ttl)}`]];
  const batchUsed = batchFlag.find(([, v]) => v !== undefined);
  if (batchUsed !== undefined && command !== 'batch-allow') {
    return p(`${batchUsed[0]} only applies to \`machine batch-allow\`.`, batchUsed[2]);
  }
  // `batch-allow` takes --why and --wait too: its own command checks them.
  if (args.why !== undefined && command !== 'run' && command !== 'batch-allow') {
    return p('--why only applies to `machine run` and `machine batch-allow`.', 'machine run <machine> --why "<reason>" -- <command>', 'the reason you give the owner of the target when your command is held');
  }
  if (args.explainPattern !== undefined && command !== 'run') {
    return p('--explain-pattern only applies to `machine run`.', `machine run --explain-pattern "${args.explainPattern}"`, 'offline: it prints the typed template that would cover a command, nothing is sent');
  }
  if (lifetimeFlag !== undefined && (args.list || args.remove)) {
    return p(`${lifetimeFlag[0]} cannot be combined with --list or --remove.`, `${allowBase(policyAllow)} ${typed(lifetimeFlag[0], lifetimeFlag[1])} -- <command>`, 'the lifetime is the one of an entry you allow');
  }
  if (args.pruneExpired === true) {
    if (!adminAllow) {
      return p('--prune-expired only applies to `machine admin allow`.', 'machine admin allow <machine> --prune-expired', 'it signs the policy of that machine without its expired entries and changes nothing else');
    }
    const clash = args.list ? '--list' : args.remove ? '--remove' : args.renew ? '--renew' : lifetimeFlag !== undefined ? lifetimeFlag[0] : args.stdin !== undefined ? '--stdin' : args.passthrough.length > 0 ? 'a command' : undefined;
    if (clash !== undefined) {
      return p(`--prune-expired cannot be combined with ${clash}.`, 'machine admin allow <machine> --prune-expired', '--prune-expired signs the policy without its expired entries and changes nothing else');
    }
  }
  if (args.maxEntries !== undefined) {
    if (!adminAllow) {
      return p('--max-entries only applies to `machine admin allow`.', 'machine admin allow <machine> --max-entries 800', 'it sets how many entries ONE list of the policy of that machine may hold (501 to 1000, default 500)');
    }
    const clash = args.list ? '--list' : args.remove ? '--remove' : args.renew ? '--renew' : args.pruneExpired === true ? '--prune-expired' : lifetimeFlag !== undefined ? lifetimeFlag[0] : args.stdin !== undefined ? '--stdin' : args.passthrough.length > 0 ? 'a command' : undefined;
    if (clash !== undefined) {
      return p(`--max-entries cannot be combined with ${clash}.`, 'machine admin allow <machine> --max-entries 800', '--max-entries signs the policy of that machine with a new cap on its lists and changes nothing else');
    }
  }
  if (args.renew && !adminAllow && !policyAllow) {
    return p('--renew only applies to `machine admin allow` and `machine policy allow`.', 'machine admin allow <machine> --renew -- <command>', 'it replaces an entry that is used up or expired, even with the same limits, and starts its counter again');
  }
  if (args.renew && (args.list || args.remove)) {
    return p('--renew cannot be combined with --list or --remove.', `${allowBase(policyAllow)} --renew -- <command>`);
  }
  if (args.index !== undefined && !((adminAllow || policyAllow || blockCommand) && args.remove)) {
    return p('--index only applies with --remove on `machine admin allow`, `machine policy allow` and the block commands.', `machine admin allow <machine> --remove --index ${args.index}`, '<n> is the number `machine allowed` shows before the entry');
  }
  if (args.peer !== undefined && !policyAllow && command !== 'requests') {
    return p('--peer only applies to `machine policy allow` and `machine requests --history`.', `machine policy allow --peer ${args.peer} -- <command>`, '`machine policy allow --peer <machine>` edits the own list of a peer');
  }
  if (args.all === true && command === 'admin' && rest[0] === 'share-key') {
    return p('unknown option "--all" for `machine admin share-key`.', 'machine admin share-key --to <machine>,<machine>', 'there is no --all: every machine that receives a copy is named with --to');
  }
  const requestsOptions: Array<[string, unknown, string]> = [['--history', args.history, 'machine requests --history'], ['--all', args.all, 'machine requests --all'], ['--since', args.since, `machine requests --history --since ${String(args.since)}`], ['--event', args.event, `machine requests --history --event ${String(args.event)}`], ['--limit', args.limit, `machine requests --limit ${String(args.limit)}`], ['--full', args.full, 'machine requests --full'], ['--all-segments', args.allSegments, 'machine requests --all-segments'], ['--include-old', args.includeOld, 'machine requests --include-old']];
  const requestsOption = requestsOptions.find(([, v]) => v !== undefined);
  if (requestsOption !== undefined && command !== 'requests' && command !== 'log') { // run-log: --since and --limit are shared with `machine log`
    return p(`${requestsOption[0]} only applies to \`machine requests\`.`, requestsOption[2], 'the requests refused by this machine: pending list, or --history');
  }
  // run-log: the filters of `machine log` belong to it alone, and it takes none of the `requests` ones
  const logFlagProblem = logOnlyFlagProblem(command, args);
  if (logFlagProblem !== undefined) {
    return logFlagProblem;
  }
  if (args.wait !== undefined && command !== 'run' && command !== 'run-defaults' && command !== 'batch-allow') {
    return p('--wait only applies to `machine run`, `machine run-defaults` and `machine batch-allow`.', `machine run <machine> --wait ${args.wait} -- <command>`, 'on `run` it keeps the request open on the target while its owner allows or denies it (10 s to 60 min)');
  }
  if (args.onRefusal !== undefined && command !== 'run' && command !== 'run-defaults') {
    return p('--on-refusal only applies to `machine run` and `machine run-defaults`.', `machine run-defaults --on-refusal ${args.onRefusal}`, 'wait | fail: what to do when the target does not allow the command yet');
  }
  if (args.reset === true && command !== 'run-defaults' && command !== 'hold-limits' && command !== 'carry') {
    return p('--reset only applies to `machine run-defaults`, `machine hold-limits` and `machine carry`.', 'machine run-defaults --reset');
  }
  if ((args.perPeer !== undefined || args.perMachine !== undefined) && command !== 'hold-limits') {
    return p(`${args.perPeer !== undefined ? '--per-peer' : '--per-machine'} only applies to \`machine hold-limits\`.`, `machine hold-limits ${args.perPeer !== undefined ? `--per-peer ${args.perPeer}` : `--per-machine ${String(args.perMachine)}`}`);
  }
  // --no-wait belongs to join (its own wait for the admin) and to run (do not wait for the target's owner); setup and admin approve refuse it themselves.
  if (args.noWait && !(command === 'join' || command === 'setup' || command === 'run' || (command === 'admin' && (rest[0] === 'approve' || rest[0] === 'invite')))) {
    return command === 'run-defaults'
      ? p('--no-wait is a flag of one `machine run`.', 'machine run-defaults --on-refusal fail', 'to make every run fail at once, set it on the machine')
      : p('--no-wait only applies to `machine run`, `machine join`, `machine admin approve` and `machine admin invite`.', 'machine run <machine> --no-wait -- <command>');
  }
  if (args.deny !== undefined && command !== 'requests') {
    return p('--deny only applies to `machine requests`.', `machine requests --deny ${args.deny}`, 'it refuses a request a peer holds; the id is shown by `machine requests`');
  }
  if (args.deny !== undefined && args.all === true) {
    return p('--deny names one request: it cannot be combined with --all.', `machine requests --deny ${args.deny}`);
  }
  if (args.reason !== undefined && args.deny === undefined && !blockCommand && !adminAllowSet && !policySet) {
    return p('--reason only applies to `machine requests --deny`, `machine admin block` and `machine policy block`.', 'machine requests --deny <id> --reason "<text>"', 'the text the caller reads in the refusal or the block');
  }
  // Direct app-messages (distributed-mode.md step 7): the flags of `send`, `outbox` and `inbox` belong to them alone.
  const sendFlag: Array<[string, unknown, string]> = [['--file', args.file, 'machine send <machine> <topic> --file <path>'], ['--key', args.key, 'machine send <machine> <topic> --stdin --key <idempotency-key>'], ['--lifetime', args.lifetime, 'machine send <machine> <topic> --stdin --lifetime 2h']];
  const sendUsed = sendFlag.find(([, v]) => v !== undefined);
  // MACH-274: `machine admin message-rights set --file <json>` also takes --file.
  const messageRightsSet = command === 'admin' && rest[0] === 'message-rights' && rest[1] === 'set';
  if (sendUsed !== undefined && command !== 'send' && !(messageRightsSet && sendUsed[0] === '--file')) {
    return p(`${sendUsed[0]} only applies to \`machine send\`.`, sendUsed[2], 'a message to ONE machine: the payload is --stdin or --file <path>, --key makes a resend the same message, --lifetime is how long it waits (24h by default, 30d at most)');
  }
  if (args.topic !== undefined && command !== 'inbox') {
    return p('--topic only applies to `machine inbox`.', `machine inbox --topic ${args.topic}`, 'inbox lists the messages of one topic');
  }
  if (args.noWake && (command === 'send' || command === 'outbox')) {
    return p(`--no-wake is not needed on \`machine ${command}\`: it never wakes a machine unless you add --wake.`, `machine ${command === 'send' ? 'send <machine> <topic> --stdin' : 'outbox flush'}`);
  }
  if (args.wake && args.noWake) {
    return p('--wake and --no-wake cannot be combined.', command === 'run' ? 'machine run <machine> --wake -- <command>' : 'machine ping <machine> --wake', '--wake forces the wake of a peer that cannot be reached, --no-wake forbids it');
  }
  // The `admin` commands that hand a signed document to a machine wake it when it sleeps (deliveryWake.ts), like `machine run`.
  const sendsDocument = command === 'admin' && DOCUMENT_SENDING_ADMIN.has(rest[0] ?? '');
  if ((args.wake || args.noWake) && command !== 'run' && command !== 'ping' && command !== 'batch-allow' && command !== 'send' && command !== 'outbox' && !sendsDocument) {
    const flag = args.wake ? '--wake' : '--no-wake';
    return p(`${flag} only applies to \`machine run\`, \`machine batch-allow\`, \`machine ping\` and the \`machine admin\` commands that send a document to a machine (allow, block, revoke, share-key, ...).`, `machine ping <machine> ${flag}`, '`machine wake <machine>` wakes a peer now');
  }
  if (!peerConnect) {
    const settings: Array<[string, unknown]> = [['--show', args.show || undefined], ['--no-shell', args.noShell || undefined], ['--type', args.type], ['--wake-mac', args.wakeMac], ['--wake-broadcast', args.wakeBroadcast], ['--wake-probe', args.wakeProbe], ['--wake-wait', args.wakeWait], ['--wake-max-unicast', args.wakeMaxUnicast], ['--wake-max-broadcast', args.wakeMaxBroadcast], ['--wake-connect-timeout', args.wakeConnectTimeout], ['--wake-settle', args.wakeSettle], ['--wake-hedge', args.wakeHedge]];
    const used = settings.find(([, v]) => v !== undefined);
    if (used) {
      return p(`${used[0]} only applies to \`machine peer connect\`.`, `machine peer connect <machine> ${typed(used[0], used[1])}`, '`machine peer connect <machine> ...` sets how this machine reaches a peer: pinned addresses, Wake-on-LAN');
    }
    if (args.addressList.length > 1) {
      return p('--address can be given only once here.', `machine peer connect <machine> ${args.addressList.map((a) => `--address ${a}`).join(' ')}`);
    }
  }
  if (args.generate && !(command === 'setup' || (command === 'admin' && rest[0] === 'init'))) {
    return p('--generate only applies to `machine admin init` and `machine setup`.', 'machine admin init --generate', 'a random admin passphrase instead of a chosen one');
  }

  if (args.hint !== undefined) {
    if (!(command === 'setup' || (command === 'admin' && rest[0] === 'init') || (command === 'policy' && rest[0] === 'local' && rest[1] === 'enable'))) {
      return p('--hint only applies to `machine admin init`, `machine setup` and `machine policy local enable`.', 'machine admin init --hint "<text>"', 'a hint shown at every passphrase prompt');
    }
    // The rules that do not depend on the passphrase fail now, before anything is asked.
    const problem = checkHint(args.hint);
    if (!problem.ok) {
      return p(`--hint: ${problem.message}.`, 'machine admin init --hint "<up to 80 printable ASCII characters>"');
    }
  }
  // --policy is a signed file for `admin resend --policy <file>` and admin|local for join and setup (decision 70): nowhere else.
  if (args.policy !== undefined && !(command === 'join' || command === 'setup' || (command === 'admin' && rest[0] === 'resend'))) {
    return p('--policy only applies to `machine join`, `machine setup` and `machine admin resend`.', 'machine join <relay> --policy local', 'admin|local says who manages the allow list of this machine; `admin resend --policy <signed.json>` sends a signed policy');
  }
  if (args.policy !== undefined && (command === 'join' || command === 'setup') && args.policy !== 'admin' && args.policy !== 'local') {
    return p(`--policy must be "admin" or "local", got "${args.policy}".`, `machine ${command} --policy admin`, '"admin": the admin signs the allow list (the default); "local": this machine manages its own');
  }
  if (args.count !== undefined && command !== 'ping') {
    return p('--count only applies to `machine ping`.', `machine ping <machine> --count ${args.count}`, 'the number of rounds, 1 to 10');
  }
  if (args.advertise.length > 0 && command !== 'daemon') {
    return p('--advertise only applies to `machine daemon`.', `machine daemon --advertise ${args.advertise[0] as string}`, 'it chooses the addresses the daemon publishes in its address record');
  }
  // --verbose is accepted on every command: it only changes what out.detail mirrors on stderr (the candidacy code of join, setup and admin approve is shown by it too).
  if (args.quiet && command !== 'cli') {
    return p('--quiet only applies to `machine cli self-check`.', 'machine cli self-check --quiet');
  }
  if (args.forceRegister && command !== 'cli') {
    return p('--force-register only applies to `machine cli register`.', 'machine cli register --force-register');
  }
  if (args.width !== undefined && !(command === 'log' && args.follow)) {
    return p('--width only applies to `machine log --follow`.', `machine log --follow --width ${args.width}`, 'the columns the rows are fitted to, 40 to 300');
  }
  if ((args.keep !== undefined || args.segment !== undefined || args.active) && command !== 'audit') {
    const first = args.keep !== undefined ? ['--keep', 'machine audit prune', args.keep] : args.segment !== undefined ? ['--segment', 'machine audit verify', args.segment] : ['--active', 'machine audit verify', undefined];
    return p(`${first[0] as string} only applies to \`${first[1] as string}\`.`, `${first[1] as string} ${typed(first[0] as string, first[2])}`);
  }
  if (args.follow && command !== 'cli' && command !== 'log') {
    return p('--follow only applies to `machine log` and `machine cli logs`.', 'machine log --follow', 'the live stream of the activity of this machine, or of the updater and daemon log');
  }
  if (args.fullAccess && !(command === 'admin' && rest[0] === 'login')) {
    return p('--full-access only applies to `machine admin login`.', 'machine admin login --full-access', 'a FULL-ACCESS token can also manage tokens; without it the admin token is limited to machine rights');
  }
  if (args.noDistribute && !(command === 'admin' && rest[0] === 'sign-policy')) {
    return p('--no-distribute only applies to `machine admin sign-policy`.', 'machine admin sign-policy <draft.json> --no-distribute', 'it signs the policy for a file only, without telling the target machine');
  }
  if (args.noStart) {
    const forEnable = command === 'startup' && rest[0] === 'enable';
    if (!forEnable && command !== 'join' && command !== 'setup') {
      return p('--no-start only applies to `machine startup enable`, `machine join` and `machine setup`.', 'machine startup enable --no-start', 'it registers the startup job without starting the daemon now');
    }
    if (!forEnable && !args.autoStartup) {
      return p('--no-start needs --auto-startup on `machine join` and `machine setup`.', `machine ${command} --auto-startup --no-start`, 'without --auto-startup no startup job is created and no daemon is started');
    }
  }
  if (args.autoStartup && command !== 'join' && command !== 'setup') {
    return p('--auto-startup only applies to `machine join` and `machine setup`.', 'machine startup enable', 'to start machine at login by itself, run `machine startup enable`');
  }

  if (args.promptTimeout !== undefined) {
    const seconds = Number(args.promptTimeout);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_PROMPT_TIMEOUT_SECONDS) {
      return p(`--prompt-timeout must be a whole number of seconds from 1 to ${MAX_PROMPT_TIMEOUT_SECONDS}, got "${args.promptTimeout}".`, `machine ${[command, ...rest].join(' ')} --prompt-timeout 120`);
    }
    // Refused rather than silently ignored: a command that never prompts has nothing to limit.
    const prompts = command === 'join' || command === 'setup' || (command === 'requests' && (rest.length > 0 || args.all === true)) || (command === 'admin' && ['init', 'allow', 'allow-set', 'allow-set-all', 'approve', 'revoke', 'alias', 'sign-policy', 'resend', 'notify-to', 'message-rights', 'register', 'login', 'forget-relay-record', 'block', 'cmd-alias', 'key', 'share-key'].includes(rest[0] ?? '') || (command === 'peer' && rest[0] === 'forget-record') || (command === 'policy' && (rest[0] === 'allow' || rest[0] === 'allow-set' || rest[0] === 'block' || rest[0] === 'cmd-alias' || rest[0] === 'delegate' || (rest[0] === 'local' && rest[1] === 'enable'))));
    if (!prompts) {
      return p('--prompt-timeout only applies to the commands that ask a question.', `machine admin approve --prompt-timeout ${args.promptTimeout}`, 'those are join, setup, admin init, approve, allow, revoke, rename, alias, sign-policy, distribute, register, login, forget-relay-record, block, policy allow, block, delegate, local enable, and requests <machine>');
    }
  }
  return undefined;
}

/** The start of an allow command line: the admin machine names the target, the local policy is this machine. */
function allowBase(policyAllow: boolean): string {
  return policyAllow ? 'machine policy allow' : 'machine admin allow <machine>';
}
