import type { Prompt } from './admin.js';
import type { PromptTimer } from './prompt.js';
import type { CliMetaDeps } from './cliMeta.js';
import type { StartupContext } from './startup.js';
import { POLICY_HARD_MAX_ENTRIES_PER_LIST, type AddressEntry, type Candidate, type ConnectFailureKind, type LocalInterface } from '@wadeck-app/machine-core';
import type { WakeSender } from './wakeSender.js';
import type { InstallEnv } from './installEnv.js';
import type { CliLog } from './cliLog.js';
import type { Out } from './out.js';

/** Waiting for the admin's decision. Tests inject a fake clock so that a 15 minute wait takes no time. */
export interface Timing {
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowMs: () => number;
  pollIntervalMs: number;
  /** Stops the wait like Ctrl-C does. */
  signal?: AbortSignal;
}

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Tests only: the command log (default: opened in the configuration directory by `runCli`). */
  log?: CliLog;
  /** Set by `runCli` when a command log is open: `out.detail` writes there. Absent (help, version): detail is dropped, there is no log to keep it in. */
  detail?: (text: string) => void;
  /** Set by `runCli` with `detail`: the log file that `[fail]` points to. */
  logPath?: string;
  /** Hidden passphrase prompt; defaults to the terminal. Tests inject one. */
  prompt?: Prompt;
  /** Visible one-line question (y/N); rejects when there is no terminal. Defaults to the terminal; tests inject one. */
  ask?: (label: string) => Promise<string>;
  /** Defaults to the real clock and Ctrl-C; tests inject a fake one. */
  timing?: Timing;
  /** Tests only: the width of the terminal in columns, or undefined when unknown (the default reads process.stdout when it is a terminal). */
  columns?: () => number | undefined;
  /** Limit timer of the prompts; tests inject a fake one. */
  promptTimer?: PromptTimer;
  /** Tests only: the orch stub and the daemon source for `machine startup` (no command line option exists for it). */
  startup?: Partial<StartupContext>;
  /** Tests only: the platform, the user, the terminal, the files and the commands behind `machine install` (no command line option exists for it): nothing in a test runs sudo or touches /etc. */
  install?: Partial<InstallEnv>;
  /** Tests only: the updater process, npm, orch and the daemon behind `machine cli` (no command line option exists for it). */
  cliMeta?: Partial<CliMetaDeps>;
  /** Tests only (no command line option exists): let `machine run` and `machine list` use loopback addresses of a peer record. */
  allowLoopbackPeers?: boolean;
  /** Tests only: the standard input of `machine run --stdin -` (default: process.stdin, read up to the 512 KiB ceiling). */
  readStdin?: () => Promise<Buffer>;
  /** Tests only: the standard input is a terminal (default: process.stdin.isTTY). `--stdin -` is then refused with the fix. */
  stdinIsTty?: boolean;
  /** Tests only: how often `machine run --wait` prints its progress line (default 30 s). */
  waitProgressMs?: number;
  /** Tests only: how long `machine run` waits for an answer before it says that the wait is on by default (2 s). */
  waitNoticeMs?: number;
  /** Tests only: the computer name that default machine names are derived from (default: os.hostname()). */
  hostname?: () => string;
  /** Clock of the approval age and the candidacy expiry; tests inject a fake one. */
  now?: () => Date;
  /** Tests only (no command line option exists): the packet sender, the interfaces and the clock of a Wake-on-LAN. Nothing in a test sends a real packet. */
  wake?: Partial<WakeIo>;
  /** Tests only: the LAN scan of `machine join` (default: the real UDP scan). `cliRaw` throws by default so that no test sends a datagram. */
  /** Tests only: the platform, interfaces and network category behind `machine discovery`. */
  discoveryEnv?: import('./cliDiscovery.js').DiscoveryEnv;
  discoveryScan?: () => Promise<{ candidates: Candidate[]; omitted: number }>;
}

export interface WakeIo {
  sender: WakeSender;
  interfaces: () => LocalInterface[];
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowMs: () => number;
  /**
   * Tests only: a sleeping peer. Called before each real connection attempt; a kind makes the attempt fail with it (a `ConnectError`, as a real
   * timeout would) without touching the network. A refused loopback port is NOT a sleeping peer (the host answered), so tests use this.
   */
  simulateFailure: (address: AddressEntry) => ConnectFailureKind | undefined;
}

/**
 * `machine run` returns the exit code of the remote command, so its own failures must not collide with 1 to 4: like ssh,
 * every machine-level failure of `run` (refused by the peer, unknown machine, no connection) is 255, reason on stderr.
 */
export const EXIT = { ok: 0, failure: 1, usage: 2, reference: 3, peer: 255 } as const;

/**
 * Exit code of an allow/block edit (admin or local). Asked to remove an entry that a number or an ambiguous text did not name, nothing was done: a failure.
 * "Already allowed/blocked" and "not allowed/not blocked" stay 0: the list is as the person wants it (idempotent).
 */
export function editExit(r: { kind: string; reason?: string; failed?: boolean }): number {
  if (r.kind === 'signed' || r.kind === 'signed-op') {
    return r.failed === true ? EXIT.failure : EXIT.ok;
  }
  return r.kind === 'unchanged' && (r.reason === 'bad-index' || r.reason === 'ambiguous') ? EXIT.failure : EXIT.ok;
}

export interface Parsed {
  /** Words before `--`. */
  positional: string[];
  /** Words after `--`: the command to run on the peer, untouched. */
  passthrough: string[];
  json: boolean;
  help: boolean;
  version: boolean;
  force: boolean;
  name?: string;
  /** `machine policy allow --peer <machine>`: edit the own list of that peer instead of the default list. */
  peer?: string;
  /** `admin allow` / `policy allow`: the lifetime of the entry, at most one of the three (permanent by default). Text, validated by machine-core. */
  times?: string;
  for?: string;
  until?: string;
  /** `machine run --stdin <file|->`: the payload for the stdin of the command. `machine admin allow` / `machine policy allow --stdin <text|json>`: the format of the input the entry declares (decision 114). */
  stdin?: string;
  /** `machine send <machine> <topic> --stdin` and `machine distribute --stdin -- <command>`: the payload is the standard input (a bare flag here; on the other commands `--stdin` takes a value). */
  sendStdin?: true;
  /** `machine distribute status --acknowledge`: clears the divergent marker of the ordered log. */
  acknowledge?: true;
  /** `--actor <name>`: the command is a message to this actor (`distribute`, `admin allow`, `policy allow`). */
  actor?: string;
  /** `machine distribute --actor <name> --attach <file>` (repeatable): the files the message carries. */
  attach?: string[];
  /** `machine send`: `--file <path>` (the payload), `--key <idempotency-key>`, `--lifetime <duration>`. `machine inbox --topic <t>`. */
  file?: string;
  key?: string;
  lifetime?: string;
  topic?: string;
  /** `admin allow` / `policy allow`: `--stdin-max <n>k` (default 64k, at most 512k) and `--stdin-chars <families>` (the whitelist union, mandatory with --stdin). */
  stdinMax?: string;
  stdinChars?: string;
  /** `machine run --stdin-format text|json`: the rule the CALLER declares for its payload (with --stdin-chars and --stdin-max), needed when the command is not allowed yet (D-stdin-caller-declared). */
  stdinFormat?: string;
  /** `machine run --why <text>`: why the caller asks, shown to the owner as the caller's words (validated by machine-core askFromFlags). */
  why?: string;
  /** `machine run --explain-pattern "<command>"`: offline, prints the typed template that would cover the command (allow-set-request.md, phase P1). */
  explainPattern?: string;
  /** `machine batch-allow <machine> --manifest <file|->` (allow-set-request.md, phase 1). */
  manifest?: string;
  /** `machine admin allow-set-all --machines a,b`: the machines to allow on (default: every trusted machine, this one included). */
  machines?: string;
  /** `machine admin allow-set-all --alias-defs <file|->`: the alias definitions of each machine (JSON `{ "<machine>": [ { name, text } ] }`). */
  aliasDefs?: string;
  /** `machine admin allow-set-all --replace-alias <name>` (repeatable): the definition of that alias replaces the signed text on every machine that has it (MACH-292). */
  replaceAlias?: string[];
  /** `machine admin allow-set-all --drop-alias <name>` (repeatable): that alias and the entries that use it are removed on every machine that has it (MACH-292). */
  dropAlias?: string[];
  /** `machine admin allow-set-all --message-right <topic>:<origin>:<receiver>` (repeatable): a message right ADDED in the same signature request as the policies. */
  messageRight?: string[];
  /** `machine batch-allow --status`, `--withdraw <set-id>`, `--ttl <duration>` (allow-set-request.md, slice 1). */
  batchStatus?: true;
  withdraw?: string;
  ttl?: string;
  /** `admin allow --remove` / `policy allow --remove`: the number shown by `machine allowed` instead of the command. Text, validated by the command. */
  index?: string;
  out?: string;
  configDir?: string;
  address?: string;
  /** Every `--address` (repeatable for `machine peer connect`, once elsewhere). */
  addressList: string[];
  /** `machine peer connect --network <name>`: the network (connections file) the command acts on. */
  network?: string;
  /** `machine run` and `machine ping`: wake the peer when it cannot be reached / never. */
  wake: boolean;
  noWake: boolean;
  /** `machine peer connect <machine> --show`. */
  show: boolean;
  /** `machine peer connect` settings. */
  type?: string;
  wakeMac?: string;
  wakeBroadcast?: string;
  wakeProbe?: string;
  wakeWait?: string;
  wakeMaxUnicast?: string;
  wakeMaxBroadcast?: string;
  wakeConnectTimeout?: string;
  wakeSettle?: string;
  wakeHedge?: string;
  /** `machine ping <machine> --count <n>`: rounds, 1 to 10 (validated by `parsePingCount`). */
  count?: string;
  /** `machine run`, `admin allow`, `policy allow`: the shell of the command. `machine peer connect`: the default shell of that peer. */
  shell?: string;
  /** `machine peer connect <machine> --no-shell`: forget the default shell of that peer. */
  noShell: boolean;
  days?: string;
  secretFrom?: string;
  peerPort?: string;
  apiPort?: string;
  peerHost?: string;
  /** `--advertise <host[:port]>`, repeatable (machine daemon). */
  advertise: string[];
  relay?: string;
  resume: boolean;
  noWait: boolean;
  reject: boolean;
  autoStartup: boolean;
  /** `--no-start` (startup enable, join/setup --auto-startup): register the startup job without starting the daemon now. */
  noStart: boolean;
  /** `--no-distribute` (admin sign-policy): sign for a file only, the target is not told (offline file mode); said in the output, exit 0. */
  noDistribute: boolean;
  /** `machine admin login --full-access`: ask for a FULL-ACCESS token (it can also manage tokens) instead of a machine-admin one. An explicit opt-in. */
  fullAccess: boolean;
  /** `machine requests`: `--history` (the log instead of the pending list), `--all` (every peer, remote), `--since`, `--event`, `--limit`. Set only when given. */
  history?: true;
  all?: true;
  /** `machine log --follow --width <n>`: the columns the rows are fitted to (40 to 300); checked by the command. */
  width?: string;
  since?: string;
  event?: string;
  limit?: string;
  /** `machine log` (run-log.md): one direction, the other machine, an outcome, a text, the page offset. Set only when given. */ // run-log
  sent?: true; // run-log
  received?: true; // run-log
  machine?: string; // run-log
  outcome?: string; // run-log
  text?: string; // run-log
  offset?: string; // run-log
  /** `machine requests --full`: the whole command (wrapped) and the exact allow command of every row. */
  full?: true;
  /** `machine requests --all-segments`: read every retained segment of a rotated audit log, not only the last 30 days (audit-rotation.md ROT-9). */
  allSegments?: true;
  /** `machine requests --include-old`: also list the refusals older than `refusedKeepDays` (requests-settings.json). */
  includeOld?: true;
  /** `--allow-msys-paths`: sign or record a text that really names the Git for Windows folder (otherwise refused: Git Bash rewrote a "/path"). */
  allowMsysPaths?: boolean;
  /** `machine run --wait <duration>`: hold the request on the target up to this long when it is not allowed yet (hold-for-approval.md). */
  wait?: string;
  /** `machine run --on-refusal wait|fail` and `machine run-defaults --on-refusal wait|fail`: what to do when the target does not allow the command yet (raw text, validated by machine-core). */
  onRefusal?: string;
  /** `machine run-defaults --reset`: delete the machine setting. */
  reset?: true;
  /** `machine hold-limits --per-peer <n> --per-machine <n>`: requests this machine holds (raw text, validated by machine-cli). */
  perPeer?: string;
  perMachine?: string;
  /** `machine requests --deny <id> [--reason <text>]`: refuse a request that a peer holds. */
  deny?: string;
  /** `machine admin allow-set <machine> <set-id> --entries <numbers or ids>` (allow-set-request.md, slice 2): the entries to sign. */
  entries?: string;
  /** `machine admin allow-set ... --aliases <names>`: the command alias definitions the set proposes to sign (alone, or with the entries that use them: those are signed anyway). */
  aliasPicks?: string;
  /** `machine admin allow-set ... --all-entries`: every entry of the set that can be signed. */
  allEntries?: boolean;
  /** `machine admin allow-set ... --deny`: refuse the whole set (a flag here; `--deny <id>` of `machine requests` takes the id of a held request). */
  denySet?: boolean;
  reason?: string;
  /** `--verbose` (join, setup, admin approve): also shows the candidacy code, which is internal by default (decision 55). */
  verbose: boolean;
  /** `machine cli self-check --quiet`. */
  quiet: boolean;
  /** `machine admin init --generate` and `machine setup --generate`: a random passphrase, no question. */
  generate: boolean;
  /** `machine admin init --hint <text>` and `machine setup --hint <text>` (decision 57): the passphrase hint, no question. */
  hint?: string;
  /** `machine admin share-key --to <machine>[,<machine>...]`: the machines that receive an encrypted copy of the admin key (every one named, there is no --all). */
  to?: string;
  /** `machine join --via <host:port>`: enroll through a machine of the network instead of a relay (relay-free.md). */
  via?: string;
  /** `machine admin invite --close`: close the introduction window of this machine. */
  closeWindow?: boolean;
  /** `machine admin share-key --resend`: send again to a machine that is already recorded as holding a copy. */
  resend: boolean;
  /** `machine admin allow <machine> --list` / `--remove`. */
  list: boolean;
  remove: boolean;
  /** `machine admin allow --renew` / `machine policy allow --renew`: replace an entry that is used up or expired even when its limits are the same (the counter starts again). */
  renew: boolean;
  /** `machine admin allow <machine> --prune-expired`: sign the policy without its expired entries, nothing else changes. */
  pruneExpired?: boolean;
  /** `machine admin allow <machine> --max-entries <n>`: the cap of one policy list (D-257-1). Text, validated by the command. */
  maxEntries?: string;
  /** `machine audit prune --keep <n>` (raw text, validated by the command), `machine audit verify --segment <firstSeq>` and `--active`. */
  keep?: string;
  segment?: string;
  active: boolean;
  /** `machine install <id>`: skip the y/N question, print the plan only, report the state only. */
  yes: boolean;
  dryRun: boolean;
  check: boolean;
  /** `machine install <id> --refresh`: write the whole plan again, even when the status says up to date. */
  refresh: boolean;
  /** `machine cli logs --follow` (-f), and `machine log --follow` (-f): the live stream of the activity of this machine. */
  follow: boolean;
  /** `machine join --log`: prints the last lines of the join diagnostic log (join.log) and does nothing else. */
  log: boolean;
  /** `machine cli register --force-register`: register even when the config dir is under the OS temporary folder. */
  forceRegister: boolean;
  timeout?: string;
  /** `machine install idle-suspend --minutes <1..1440>`: the idle time before the box suspends (validated by the install command). */
  minutes?: string;
  /** `machine install idle-suspend --rdp-minutes <1..1440>`: the input idle time from which an established RDP connection no longer keeps the box awake (decision 103). */
  rdpMinutes?: string;
  /** `machine install idle-suspend --ssh-minutes <1..1440>`: the input idle time of the tty of an ssh session from which it no longer keeps the box awake (decision 111). */
  sshMinutes?: string;
  /** `machine install idle-suspend --wake-grace-minutes <1..60>`: after every resume the box is not suspended automatically for that long (decision 113). */
  wakeGraceMinutes?: string;
  promptTimeout?: string;
  policy?: string;
  yesFinalCode?: string;
  /** Unknown "--word" kept as a positional after `admin approve` (a candidacy id may start with "--"): refused later when it names no pending candidacy. */
  optionLike: string[];
}

/** A command line that is wrong: what is wrong (one sentence) and the exact command to type instead (printed as `[fail] cause`, `Fix: fix`). */
export interface UsageProblem {
  cause: string;
  fix: string;
  /** The longer explanation: kept in the command log (and shown with --verbose), never on the screen. */
  detail?: string;
}

export class UsageError extends Error {
  constructor(
    message: string,
    /** The exact command to type instead; absent: the message stands alone (a validator's error, printed with the generic fix). */
    readonly fix?: string,
  ) {
    super(message);
  }
}

export type ParsedIndex = { ok: true; index: number | undefined } | { ok: false; message: string };

/** The number of `--index <n>` (undefined when the flag is absent), or the message when it is not a number from 1 to 1000 (the entries of a list: the cap of a list is at most 1000). */
export function parseIndex(text: string | undefined): ParsedIndex {
  if (text === undefined) {
    return { ok: true, index: undefined };
  }
  const n = Number(text);
  if (!/^[1-9][0-9]{0,3}$/.test(text) || n > POLICY_HARD_MAX_ENTRIES_PER_LIST) {
    return { ok: false, message: `--index must be the number shown before an entry, from 1 to ${POLICY_HARD_MAX_ENTRIES_PER_LIST}, got ${JSON.stringify(text)}` };
  }
  return { ok: true, index: n };
}

export type ParsedIndexList = { ok: true; indexes: number[] | undefined } | { ok: false; message: string };

/**
 * `--index 176,175,31` (`machine admin allow --remove`): entry numbers separated by commas, each from 1 to 1000, none twice, in the order given. One number is a list of
 * one. Undefined when the flag is absent; the message (cause only, the caller adds the fix) when an item is not a number or an entry is named twice.
 */
export function parseIndexList(text: string | undefined): ParsedIndexList {
  if (text === undefined) {
    return { ok: true, indexes: undefined };
  }
  const indexes: number[] = [];
  for (const item of text.split(',')) {
    const one = parseIndex(item);
    if (!one.ok || one.index === undefined) {
      return { ok: false, message: `--index must be entry numbers shown by --list, separated by commas (176,175,31), each from 1 to ${POLICY_HARD_MAX_ENTRIES_PER_LIST}, got ${JSON.stringify(text)}` };
    }
    if (indexes.includes(one.index)) {
      return { ok: false, message: `--index names #${one.index} twice: name each entry once (${JSON.stringify(text)})` };
    }
    indexes.push(one.index);
  }
  return { ok: true, indexes };
}

export interface CommandContext {
  args: Parsed;
  /** Positional words after the command name. */
  rest: string[];
  io: CliIo;
  configDir: string;
  env: Record<string, string | undefined>;
  fail: (message: string, code?: number) => number;
  emit: (value: unknown, text: string) => void;
  /** The output API (out.ts): `out.detail` keeps diagnostic facts in the command log (stderr too with --verbose). */
  out: Out;
}
