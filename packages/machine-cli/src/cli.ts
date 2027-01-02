import { WrongPassphraseError } from './admin.js';
import { MissingAdminTokenError } from './adminApprove.js';
import { nextBlock } from './nextBlock.js';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { parseAdvertise } from './addressDiscovery.js';
import { adminKeyCopyStatus, pendingCopyLines } from './adminKeyCopy.js';
import { relativeText, whenText } from './humanTime.js';
import { addRelayView, derivePresence } from './listPresence.js';
import { NO_RECORD_PROBLEM } from './peerAddresses.js';
import { otherNetworkPins } from './listNetworkPins.js';
import { listPeerLine, listSelfLine, notOnNetworkFix, unknownAddressFix } from './listLines.js';
import { ConnectionsError, readConnections } from './connectionsStore.js';
import type { ReachabilityEntry } from './reachabilityProbe.js';
import type { ReenrolledMachine, RevokedMachine } from './network.js';
import { runNetworkCommand } from './cliNetwork.js';
import { daemonControl, printUpdateNotice, runCliMeta } from './cliMeta.js';
import { daemonStateText, runStartupCommand } from './cliStartup.js';
import { partitionStatusLines, statusDetails, statusHead, statusLogLines, type StatusHeadInput, type StatusLogInput } from './statusScreen.js';
import type { BlobStatusAnswer } from './blobs/blobSubmit.js';
import type { ActorAnswer } from './log/actorDaemon.js';
import { actorFile } from './log/actorStore.js';
import { DISTRIBUTE_PROTOCOL } from './log/distributeProtocol.js';
import type { LogStatusAnswer } from './log/logWiring.js';
import { installedItemsForStatus, runInstallCommand } from './cliInstall.js';
import { auditStatusView } from './auditStore.js';
import { auditLogFile } from './requestsView.js';
import { readDaemonState } from './daemonPortFile.js';
import { groupHelpText, helpRequest, LOCAL_ALIASES_REMOVED } from './cliHelp.js';
import { helpFix, usageProblem } from './flagScope.js';
import { warnLocalAliasLeftover } from './localAliasLeftover.js';
import { runWake, runWakeInfo } from './cliWake.js';
import { runNetworkSets } from './cliNetworkSets.js';
import { runBatchAllow } from './batchAllow.js';
import { handledStatus } from './handledStatus.js';
import { runInbox, runOutbox, runSend } from './cliAppMessage.js';
import { runDistribute } from './cliDistribute.js';
import { daemonDistributePort } from './distributeClientPort.js';
import { runAuditCommand } from './cliAudit.js';
import { runHoldLimits } from './cliHoldLimits.js';
import { originStatus } from './carryOrigin.js';
import { carryDocument, carryStatusLine, runCarry } from './cliCarry.js';
import { CarrySettingsError, readCarrySettings } from './carrySettings.js';
import { runActor } from './actorCommand.js';
import { discoveryStatusInfo, runDiscovery } from './cliDiscovery.js';
import { runDefaultsDocument, runDefaultsStatusLine, runDefaultsView, runRunDefaults } from './cliRunDefaults.js';
import { RunDefaultsError } from './runDefaultsStore.js';
import { getAppCoreConfigDir } from './appCoreRegistration.js';
import { appCoreStatusView } from './appCoreStatus.js';
import { noticeRecipientsStatus } from './noticeRecipientsStatus.js';
import { blockedUpdateNotice } from './updateNotice.js';
import { isReleaseVersion as isReleaseBuild } from '@wadeck-app/shared-cli/ReleaseVersion';
import { runRequests } from './cliRequests.js';
import { waitingRequests } from './pendingHint.js';
import { runActivityLog } from './cliActivity.js'; // run-log
import { runActivityFollow } from './cliFollow.js'; // run-log
import { EXIT, UsageError, type CliIo, type CommandContext, type Parsed, type UsageProblem } from './cliTypes.js';
import { failureDocument, getErrorMessage } from '@wadeck-app/machine-core';
import { makeCommands, type ListAnswer, type NotInitialized, type ResolveAnswer, type StatusAnswer } from './commands.js';
import { DEFAULT_PEER_HOST, startMachineDaemon } from './daemonEntry.js';
import { peerBindNotice } from './peerBindNotice.js';
import { chooseMachineName, initMachine } from './identity.js';
import { MachineNameError } from './errors.js';
import { resolveConfigDir } from './paths.js';
import { openCliLog, type CliLog } from './cliLog.js';
import { createOut } from './out.js';
import { deliveryWakeFor, useDeliveryWake } from './deliveryWake.js';
import { appVersion } from './version.js';
import { checkDaemonVersion, daemonVersionLines, isDaemonVersionWarning } from './daemonVersionCheck.js';

export { EXIT, type CliIo } from './cliTypes.js';

const HELP = `machine - private network between your machines

Usage: machine <command> [options]
More on a command: machine help <command> (or machine <command> --help); the long texts are all there.

Getting started (one command per machine):
  first machine (it becomes the admin machine)   machine setup <relay>
  every other machine                            machine join <relay>, then on the admin machine: machine admin approve
  allow a command (admin machine)                machine admin allow <machine> -- <command>
  run it from another machine                    machine run <machine> -- <command>
  start the daemon at each login                 machine startup enable
  Manual by design: the passphrase, the relay console confirmation, the security-code comparison (machine help start).

Commands:
  This machine:
  setup <relay>                      first machine: admin key, relay login, approval of itself, enrollment
  join [<relay>]                     enroll this machine, then compare the security code with the admin machine
  init                               create the identity only (setup and join do it)
  status                             identity, daemon, enrollment, policy, peers
  list                               this machine and its peers
  resolve <reference>                which machine a name, alias or uuid means
  allowed <machine>                  what that machine allows and blocks (read-only)
  daemon                             run the daemon in the foreground
  stop                               stop the running daemon
  startup [status|enable|disable]    start the daemon at login (needs orch)
  discovery [view|enable|disable|scan]  find the machines of the network on the LAN
  install [<id>|status]              set up an item on this machine (suspend, idle-suspend)
  actor [list|set|remove]            the programs of this machine that receive messages (--actor)

  Other machines:
  run <machine> -- <command>         run one allowed command on a peer (waits for its owner by default)
  run --explain-pattern "<command>"  offline: the typed template that covers a changing value
  batch-allow <machine> --manifest <file>  ask for a whole set of commands in one request
  send <machine> <topic> --stdin|--file <f>  send an application message to one machine (kept until it acknowledges)
  outbox [flush]                     the messages sent and not yet acknowledged; flush sends the due ones again
  inbox [ack <id>]                   the messages received from other machines; ack removes one once handled
  distribute [--stdin] -- <command words...>  run a command on every machine, in the same order
  distribute result <id>             the state of one replicated command
  distribute --actor <name> -- ...   deliver a message to an actor on every machine
  distribute --actor <name> --attach <file> -- ...  the same, with files (--attach repeats)
  distribute retry|skip <actor> <id>  unblock or drop a message waiting in an actor queue
  run-defaults                       what run does when the target does not allow the command yet
  hold-limits                        how many requests this machine holds for its peers
  carry                              keep documents for offline machines (on by default), exclusions
  ping [<machine>]                   check the path to the relay, or the channel to a peer
  wake <machine>                     wake a sleeping peer now (Wake-on-LAN)
  wake-info <machine>                checklist to prepare a machine for Wake-on-LAN
  requests [<machine>]               the commands refused because they are not allowed; --deny <id>, --history
  log                                what this machine sent and received

  Admin machine (machine admin, read-only without a subcommand):
  admin init                         create the admin key
  admin login                        get the admin token of the relay
  admin approve [<id>]               approve a new machine (security code)
  admin invite                       open an introduction window: no relay needed
  admin revoke <machine>             stop trusting a machine
  admin rename <machine> <new-name>  rename a machine without enrolling it again
  admin alias set|rm|list|send       network aliases (box = thinkcentre)
  admin allow <machine> -- <command>   allow one command (typed template, --times/--for/--until)
  admin allow <machine>... --manifest <file>  every entry of a batch-allow manifest, one passphrase
  admin allow-set<machine> <set-id>   decide a set of commands a caller asked for
  admin allow-set-all [--manifest <file>] [...]   a manifest (and message rights) on several machines, one passphrase
  admin block <machine> -- <command>   refuse a command at once, never held
  admin cmd-alias                    command aliases <@name>
  admin policy refresh <machine>     read the current policy of a machine and keep it as the copy held here
  admin policy ops <machine>         what became of the restrictions signed here for a machine
  admin policy reset <machine>       repair a restriction store that cannot be read (drops what it held)
  admin resend <machine|uuid>        send again what an approval or a revocation sends
  admin notify-to <machine>... | --list  machines that receive the notices of held requests
  admin message-rights ...           who may send which topic to whom (--list | allow | remove | set)
  admin forget-relay-record <machine|uuid>  free a place on the relay
  admin share-key --to <machine>     send the encrypted admin key to a machine
  admin key                          the admin key copies of this machine
  admin sign-policy <draft.json>     sign a policy draft
  admin register <info.json>         sign a machine's registration (files)
  admin pin <admin.json>             trust the admin key of another machine

  Peers and policy of this machine:
  peer                               the peers (read-only)
  peer info                          this machine's public identity
  peer import <bundle.json>          trust a peer from an admin-signed bundle
  peer connect <machine>             how this machine reaches a peer (addresses, Wake-on-LAN, shell, --network)
  network use|list|copy            one connections file per network (home, vissigen), switched by hand
  peer forget-record <peer>          lift the rollback check of one peer
  policy install <signed.json>       install a signed policy
  policy local [enable]              who manages the allow list of this machine
  policy allow -- <command>          mode local: allow one command
  policy allow-set <set-id> ...      mode local: approve a set of commands (one review, one passphrase)
  policy deny-set <set-id>           mode local: refuse a set (no passphrase)
  policy block -- <command>          mode local: block one command
  policy cmd-alias                   mode local: command aliases
  policy delegate                    give the list back to the admin

  Maintenance:
  audit verify|prune|migrate         the audit log of this machine
  cli version|update|rollback        installed version, update, rollback
  cli self-check|logs|post-update|register   check the install, read the log, app-core registration

Help:
  machine help <command>             the full text of one command (setup, run, ping, join, requests, log, ...)
  machine help <group>               a group: admin, peer, startup, actor, discovery, cli, policy, install, audit
  machine <group> <subcommand> --help  one subcommand (machine admin allow --help)
  machine help <group>-reference     the earlier long text of a group (admin-reference, policy-reference, ...)
  machine help start | options | exit-codes

Options (every command; the whole list: machine help options):
  --json            machine-readable output
  --verbose         also show the diagnostic details on stderr
  --config-dir <path>  configuration directory (default: MACHINE_CONFIG_DIR or ~/.config/machine)
  --help, -h        this help, or the help of the command
  --version, -v     print the version

A reference is a machine name, a network alias, a UUID or a unique UUID prefix of 4+ hex characters.
Exit codes: 0 ok, 1 failure, 2 usage error, 3 unknown or ambiguous machine (machine help exit-codes).
`;

/** The revoked machines of `machine status`, apart from the peers: not trusted here, each with the uuid that names it for `forget-relay-record`. */
function revokedBlock(revoked: RevokedMachine[], nowSeconds: number): string[] {
  if (revoked.length === 0) {
    return [];
  }
  return [
    '',
    `revoked machines (${revoked.length}), refused here until approved again:`,
    ...revoked.map((m) => {
      const installed = m.installedAt === undefined ? 'revocation installed here: date not recorded' : `revocation installed here ${whenText(m.installedAt, nowSeconds)}`;
      // This machine itself: no registration of its own newer than the revocation is recorded here, so whether it was approved again cannot be told from this side.
      if (m.self === true) {
        return `  ${m.name ?? '(name unknown)'}  uuid ${m.uuid.slice(0, 8)}  (this machine) ${installed}; its own registration serial is not recorded here, so status cannot tell whether it was approved again since ("machine ping" from a peer that answers shows it is trusted; the next approval or self-registration document records the serial)`;
      }
      return `  ${m.name ?? '(name unknown)'}  uuid ${m.uuid.slice(0, 8)}  ${installed}${m.name !== undefined ? `  (remove it from the relay: machine admin forget-relay-record ${m.name})` : `  (remove it from the relay: machine admin forget-relay-record ${m.uuid})`}`;
    }),
  ];
}

/** Machines revoked earlier and approved again: informational, never listed as refused. */
function reenrolledBlock(reenrolled: ReenrolledMachine[], nowSeconds: number): string[] {
  if (reenrolled.length === 0) {
    return [];
  }
  return [
    '',
    `re-enrolled machines (${reenrolled.length}):`,
    ...reenrolled.map((m) => `  ${m.name}  uuid ${m.uuid.slice(0, 8)}  ${m.self === true ? '(this machine) ' : ''}re-enrolled (${m.revokedAt === undefined ? 'revoked earlier, date not recorded here' : `revoked earlier at ${whenText(m.revokedAt, nowSeconds)}`}, approved again ${whenText(m.serial, nowSeconds)}); the old revocation stays in the list and no longer applies`),
  ];
}

function parse(argv: string[]): Parsed {
  const out: Parsed = { positional: [], passthrough: [], json: false, help: false, version: false, force: false, resume: false, noWait: false, reject: false, autoStartup: false, noStart: false, noDistribute: false, yes: false, dryRun: false, check: false, refresh: false, fullAccess: false, verbose: false, quiet: false, generate: false, resend: false, list: false, remove: false, renew: false, follow: false, log: false, forceRegister: false, advertise: [], addressList: [], wake: false, noWake: false, show: false, noShell: false, active: false, optionLike: [] };
  const split = argv.indexOf('--');
  const own = split === -1 ? argv : argv.slice(0, split);
  if (split !== -1) {
    out.passthrough = argv.slice(split + 1);
  }
  for (let i = 0; i < own.length; i++) {
    const a = own[i] as string;
    const valueOf = (flag: string): string => {
      const v = own[++i];
      if (v === undefined || v.startsWith('--')) {
        throw new UsageError(`${flag} needs a value.`, `${out.positional.length > 0 ? `machine ${out.positional[0] as string}` : 'machine <command>'} ${flag} <value>`);
      }
      return v;
    };
    if (a === '--json') {
      out.json = true;
    } else if (a === '--help' || a === '-h') {
      out.help = true;
    } else if (a === '--version' || a === '-v') {
      out.version = true;
    } else if (a === '--force') {
      out.force = true;
    } else if (a === '--resume') {
      out.resume = true;
    } else if (a === '--no-wait') {
      out.noWait = true;
    } else if (a === '--reject') {
      out.reject = true;
    } else if (a === '--auto-startup') {
      out.autoStartup = true;
    } else if (a === '--no-start') {
      out.noStart = true;
    } else if (a === '--no-distribute') {
      out.noDistribute = true;
    } else if (a === '--yes') {
      out.yes = true;
    } else if (a === '--active') {
      out.active = true;
    } else if (a === '--keep') {
      out.keep = valueOf('--keep');
    } else if (a === '--segment') {
      out.segment = valueOf('--segment');
    } else if (a === '--dry-run') {
      out.dryRun = true;
    } else if (a === '--check') {
      out.check = true;
    } else if (a === '--refresh') {
      out.refresh = true;
    } else if (a === '--full-access') {
      out.fullAccess = true;
    } else if (a === '--quiet') {
      out.quiet = true;
    } else if (a === '--verbose') {
      out.verbose = true;
    } else if (a === '--generate') {
      out.generate = true;
    } else if (a === '--list') {
      out.list = true;
    } else if (a === '--remove') {
      out.remove = true;
    } else if (a === '--renew') {
      out.renew = true;
    }
    else if (a === '--prune-expired') {
      out.pruneExpired = true;
    } else if (a === '--max-entries') {
      out.maxEntries = valueOf('--max-entries');
    } else if (a === '--follow' || a === '-f') {
      out.follow = true;
    } else if (a === '--log') {
      out.log = true;
    } else if (a === '--force-register') {
      out.forceRegister = true;
    } else if (a === '--history') {
      out.history = true;
    } else if (a === '--all') {
      out.all = true;
    } else if (a === '--width') {
      out.width = valueOf('--width');
    } else if (a === '--since') {
      out.since = valueOf('--since');
    } else if (a === '--event') {
      out.event = valueOf('--event');
    } else if (a === '--limit') {
      out.limit = valueOf('--limit');
    } else if (a === '--sent') {
      out.sent = true;
    } // run-log
    else if (a === '--received') {
      out.received = true;
    } // run-log
    else if (a === '--machine') {
      out.machine = valueOf('--machine');
    } // run-log
    else if (a === '--outcome') {
      out.outcome = valueOf('--outcome');
    } // run-log
    else if (a === '--text') {
      out.text = valueOf('--text');
    } // run-log
    else if (a === '--offset') {
      out.offset = valueOf('--offset');
    } // run-log
    else if (a === '--full') {
      out.full = true;
    } else if (a === '--all-segments') {
      out.allSegments = true;
    } else if (a === '--include-old') {
      out.includeOld = true;
    } else if (a === '--wait') {
      out.wait = valueOf('--wait');
    } else if (a === '--allow-msys-paths') {
      out.allowMsysPaths = true;
    } else if (a === '--on-refusal') {
      out.onRefusal = valueOf('--on-refusal');
    } else if (a === '--reset') {
      out.reset = true;
    } else if (a === '--per-peer') {
      out.perPeer = valueOf('--per-peer');
    } else if (a === '--per-machine') {
      out.perMachine = valueOf('--per-machine');
    } else if (a === '--deny') {
      // `machine admin allow-set <machine> <set-id> --deny` is a flag; `machine requests --deny <id>` takes the id of a held request.
      if (out.positional[0] === 'admin' && out.positional[1] === 'allow-set') {
        out.denySet = true;
      } else {
        out.deny = valueOf('--deny');
      }
    } else if (a === '--entries') {
      out.entries = valueOf('--entries');
    } else if (a === '--aliases') {
      out.aliasPicks = valueOf('--aliases');
    } else if (a === '--all-entries') {
      out.allEntries = true;
    } else if (a === '--reason') {
      out.reason = valueOf('--reason');
    } else if (a === '--timeout') {
      out.timeout = valueOf('--timeout');
    } else if (a === '--minutes') {
      out.minutes = valueOf('--minutes');
    } else if (a === '--rdp-minutes') {
      out.rdpMinutes = valueOf('--rdp-minutes');
    } else if (a === '--ssh-minutes') {
      out.sshMinutes = valueOf('--ssh-minutes');
    } else if (a === '--wake-grace-minutes') {
      out.wakeGraceMinutes = valueOf('--wake-grace-minutes');
    } else if (a === '--prompt-timeout') {
      out.promptTimeout = valueOf('--prompt-timeout');
    } else if (a === '--yes-final-code') {
      // The security code has five groups of five digits: typed without quotes the shell splits it, the groups are one value again.
      let code = valueOf('--yes-final-code');
      while (/^\d{5}$/.test(code.split(' ').at(-1) as string) && /^\d{5}$/.test(own[i + 1] ?? '')) code += ` ${own[++i] as string}`;
      out.yesFinalCode = code;
    }
    else if (a === '--name') {
      out.name = valueOf('--name');
    } else if (a === '--hint') {
      out.hint = valueOf('--hint');
    } else if (a === '--to') {
      out.to = valueOf('--to');
    } else if (a === '--resend') {
      out.resend = true;
    } else if (a === '--via') {
      out.via = valueOf('--via');
    } else if (a === '--close') {
      out.closeWindow = true;
    } else if (a === '--acknowledge') {
      out.acknowledge = true;
    } else if (a === '--peer') {
      out.peer = valueOf('--peer');
    } else if (a === '--why') {
      out.why = valueOf('--why');
    } else if (a === '--explain-pattern') {
      out.explainPattern = valueOf('--explain-pattern');
    } else if (a === '--manifest') {
      out.manifest = valueOf('--manifest');
    } else if (a === '--machines') {
      out.machines = valueOf('--machines');
    } else if (a === '--alias-defs') {
      out.aliasDefs = valueOf('--alias-defs');
    } else if (a === '--replace-alias') {
      out.replaceAlias = [...(out.replaceAlias ?? []), valueOf('--replace-alias')];
    } else if (a === '--message-right') {
      out.messageRight = [...(out.messageRight ?? []), valueOf('--message-right')];
    } else if (a === '--drop-alias') {
      out.dropAlias = [...(out.dropAlias ?? []), valueOf('--drop-alias')];
    } else if (a === '--status') {
      out.batchStatus = true;
    } else if (a === '--withdraw') {
      out.withdraw = valueOf('--withdraw');
    } else if (a === '--ttl') {
      out.ttl = valueOf('--ttl');
    } else if (a === '--stdin') {
      // `machine send <machine> <topic> --stdin` is a bare flag (the payload is the standard input); everywhere else it takes a value.
      if (own[0] === 'send' || own[0] === 'distribute') {
        out.sendStdin = true;
      } else {
        out.stdin = valueOf('--stdin');
      }
    } else if (a === '--file') {
      out.file = valueOf('--file');
    } else if (a === '--key') {
      out.key = valueOf('--key');
    } else if (a === '--lifetime') {
      out.lifetime = valueOf('--lifetime');
    } else if (a === '--topic') {
      out.topic = valueOf('--topic');
    } else if (a === '--stdin-format') {
      out.stdinFormat = valueOf('--stdin-format');
    } else if (a === '--stdin-max') {
      out.stdinMax = valueOf('--stdin-max');
    } else if (a === '--stdin-chars') {
      out.stdinChars = valueOf('--stdin-chars');
    } else if (a === '--times' || a === '--for' || a === '--until' || a === '--index') {
      // The lifetime of an allowed entry and the number of --remove --index: the value is validated by the command that uses it.
      out[a.slice(2) as 'times' | 'for' | 'until' | 'index'] = valueOf(a);
    }
    else if (a === '--out') {
      out.out = valueOf('--out');
    } else if (a === '--policy') {
      out.policy = valueOf('--policy');
    } else if (a === '--address') {
      const v = valueOf('--address');
      out.addressList.push(v);
      out.address ??= v;
    } else if (a === '--network') {
      out.network = valueOf('--network');
    } else if (a === '--wake') {
      out.wake = true;
    } else if (a === '--no-wake') {
      out.noWake = true;
    } else if (a === '--show') {
      out.show = true;
    } else if (a === '--no-shell') {
      out.noShell = true;
    } else if (a === '--type') {
      out.type = valueOf('--type');
    } else if (a === '--wake-mac') {
      out.wakeMac = valueOf('--wake-mac');
    } else if (a === '--wake-broadcast') {
      out.wakeBroadcast = valueOf('--wake-broadcast');
    } else if (a === '--wake-probe') {
      out.wakeProbe = valueOf('--wake-probe');
    } else if (a === '--wake-wait') {
      out.wakeWait = valueOf('--wake-wait');
    } else if (a === '--wake-max-unicast') {
      out.wakeMaxUnicast = valueOf('--wake-max-unicast');
    } else if (a === '--wake-max-broadcast') {
      out.wakeMaxBroadcast = valueOf('--wake-max-broadcast');
    } else if (a === '--wake-connect-timeout') {
      out.wakeConnectTimeout = valueOf('--wake-connect-timeout');
    } else if (a === '--wake-settle') {
      out.wakeSettle = valueOf('--wake-settle');
    } else if (a === '--wake-hedge') {
      out.wakeHedge = valueOf('--wake-hedge');
    } else if (a === '--count') {
      out.count = valueOf('--count');
    } else if (a === '--actor') {
      out.actor = valueOf('--actor');
    } else if (a === '--attach') {
      out.attach = [...(out.attach ?? []), valueOf('--attach')];
    } else if (a === '--shell') {
      out.shell = valueOf('--shell');
    } else if (a === '--days') {
      out.days = valueOf('--days');
    } else if (a === '--secret-from') {
      out.secretFrom = valueOf('--secret-from');
    } else if (a === '--peer-port') {
      out.peerPort = valueOf('--peer-port');
    } else if (a === '--api-port') {
      out.apiPort = valueOf('--api-port');
    } else if (a === '--peer-host') {
      out.peerHost = valueOf('--peer-host');
    } else if (a === '--advertise') {
      out.advertise.push(valueOf('--advertise'));
    } else if (a === '--relay') {
      out.relay = valueOf('--relay');
    } else if (a === '--config-dir') {
      out.configDir = valueOf('--config-dir');
    } else if (a === '--passphrase' || a.startsWith('--passphrase=')) {
      // The command as typed without the passphrase: it is asked at the prompt (an argument would stay in the shell history and in the process list).
      throw new UsageError('a passphrase is never taken from the command line.', `machine ${own.filter((x, j) => j !== i && !(a === '--passphrase' && j === i + 1)).join(' ')}`);
    } else if (a.startsWith('--')) {
      // Candidacy and key copy ids are 128 random bits in base64url: one in 4096 starts with "--". Where an id is expected it is kept as the id; the command refuses it when nothing pending matches.
      const [group, verb, action] = out.positional;
      const expectsId = group === 'admin' && ((verb === 'approve' && out.positional.length === 2) || (verb === 'key' && (action === 'accept' || action === 'reject') && out.positional.length === 3));
      if (expectsId && /^--[A-Za-z0-9_-]+$/.test(a)) {
        out.optionLike.push(a);
        out.positional.push(a);
      } else {
        throw new UsageError(`unknown option "${a}".`, helpFix(out.positional[0]));
      }
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

/** Runs one command and leaves its trace in the log of the configuration directory (`machine cli logs`). */
export async function runCli(argv: string[], io: CliIo, env: Record<string, string | undefined> = process.env): Promise<number> {
  let log: CliLog | undefined = io.log;
  try {
    // A command line that does not parse has no configuration directory to write to: the command itself reports it.
    // --help and --version need no configuration directory and say nothing worth diagnosing.
    const parsed = parse(argv);
    if (log === undefined) {
      log = parsed.help || parsed.version || helpRequest(parsed.positional, parsed.help) !== undefined ? undefined : openCliLog(resolveConfigDir(parsed.configDir, env), argv, io.stderr);
    }
  } catch {
    log = io.log;
  }
  if (log === undefined) {
    return runCommandLine(argv, io, env);
  }
  const opened = log;
  const traced: CliIo = { ...io, stdout: (t) => (opened.output(t), io.stdout(t)), stderr: (t) => (opened.output(t), io.stderr(t)), detail: opened.detail, logPath: opened.path };
  let code = 1;
  try {
    code = await runCommandLine(argv, traced, env);
    return code;
  } catch (e) {
    opened.output(`[fail] unexpected error: ${(e as Error).message}`);
    throw e;
  } finally {
    opened.finish(code);
  }
}

async function runCommandLine(argv: string[], io: CliIo, env: Record<string, string | undefined>): Promise<number> {
  let args: Parsed;
  try {
    args = parse(argv);
  } catch (e) {
    // `machine run ... --json` prints one document for EVERY outcome, a command line that does not parse included (decision 114, D5).
    const own = argv.indexOf('--') === -1 ? argv : argv.slice(0, argv.indexOf('--'));
    if (own[0] === 'run' && own.includes('--json')) {
      io.stdout(`${JSON.stringify(failureDocument('usage', (e as Error).message), null, 2)}\n`);
    }
    // No command line yet to read --verbose or --json from: the screen is the three lines (cause, fix, log).
    const fix = e instanceof UsageError && e.fix !== undefined ? e.fix : 'machine --help';
    return createOut({ stdout: io.stdout, stderr: io.stderr, detail: io.detail ?? (() => undefined), logPath: io.logPath, verbose: false, json: false }).fail((e as Error).message, fix, EXIT.usage);
  }
  // `--help`, `help`, `<group> help`, `help <group>`, `<group> <sub> --help`: no configuration directory, nothing logged.
  const help = helpRequest(args.positional, args.help);
  if (help !== undefined) {
    if (help.kind === 'error') {
      if (help.problem.detail !== undefined) {
        io.detail?.(help.problem.detail);
      }
      return createOut({ stdout: io.stdout, stderr: io.stderr, detail: io.detail ?? (() => undefined), logPath: io.logPath, verbose: false, json: false }).fail(help.problem.cause, help.problem.fix, EXIT.usage);
    }
    io.stdout(help.kind === 'text' ? help.text : HELP);
    return EXIT.ok;
  }
  // Before everything else (no config folder, no daemon, no update notice): CI reads it from the generated bundle.
  if (args.version) {
    io.stdout(`${appVersion()}\n`);
    return EXIT.ok;
  }
  const [command, ...rest] = args.positional;
  if (command === undefined) {
    return createOut({ stdout: io.stdout, stderr: io.stderr, detail: io.detail ?? (() => undefined), logPath: io.logPath, verbose: false, json: false }).fail('no command given.', 'machine --help', EXIT.usage);
  }

  const failPlain = (message: string, code: number = EXIT.failure): number => {
    io.stderr(`[fail] ${message}\n`);
    return code;
  };
  // `machine run --json`: the refusals of the command line itself (before anything is sent) are a document too; the run prints its own from there on (cliNetwork).
  const fail = command === 'run' && args.json ? (message: string, code: number = EXIT.failure): number => (io.stdout(`${JSON.stringify(failureDocument(code === EXIT.usage ? 'usage' : 'failed', message), null, 2)}\n`), failPlain(message, code)) : failPlain;
  const emit = (value: unknown, text: string): void => io.stdout(args.json ? `${JSON.stringify(value, null, 2)}\n` : text);
  // Without a command log (help, version: nothing worth diagnosing) detail has nowhere to go and is dropped; --verbose still shows it on stderr.
  const out = createOut({ stdout: io.stdout, stderr: io.stderr, detail: io.detail ?? (() => undefined), logPath: io.logPath, verbose: args.verbose, json: args.json });
  // A usage error: `[fail] cause`, `Fix: the command to type`, the log; the longer explanation goes to the log. `machine run --json` prints its document too.
  const usageFail = (p: UsageProblem): number => {
    if (p.detail !== undefined) {
      out.detail(p.detail);
    }
    if (command === 'run' && args.json) {
      io.stdout(`${JSON.stringify(failureDocument('usage', `${p.cause} Fix: ${p.fix}`), null, 2)}\n`);
    }
    return out.fail(p.cause, p.fix, EXIT.usage);
  };

  // What is wrong with the command line itself (a stray argument, a flag where it does not belong): flagScope.ts. `[fail] cause`, `Fix: the command to type`.
  const split = argv.indexOf('--');
  const problem = usageProblem(command, rest, args, (split === -1 ? argv : argv.slice(0, split)).join(' '));
  if (problem !== undefined) {
    return usageFail(problem);
  }

  // `machine policy` alone: no read-only view of the policy exists, so the help of the group (decision 66). Needs no configuration directory.
  if (command === 'policy' && rest.length === 0) {
    io.stdout(groupHelpText('policy'));
    return EXIT.ok;
  }

  try {
    const configDir = resolveConfigDir(args.configDir, env);
    const ctx: CommandContext = { args, rest, io, configDir, env, fail: failPlain, emit, out };
    // The commands that hand a signed document to a machine wake it when it sleeps, like `machine run` (deliveryWake.ts); the daemon never does. Cleared in the finally below.
    useDeliveryWake(command === 'daemon' ? undefined : deliveryWakeFor(ctx));

    // Offline and read-only: before the update notice and the leftover warnings, so that its stdout and stderr hold nothing else (a tool reads them in its tests).
    if (command === 'batch-allow') {
      return await runBatchAllow(ctx);
    }
    // Direct app-messages (distributed-mode.md step 7): the CLI surface the task/queue/flow wrappers call.
    if (command === 'send') {
      return await runSend(ctx);
    }
    if (command === 'outbox') {
      return await runOutbox(ctx);
    }
    if (command === 'inbox') {
      return runInbox(ctx);
    }
    if (command === 'distribute') {
      return await runDistribute(ctx, daemonDistributePort);
    }

    // The result of a background update, once, on stderr. Not for `daemon` (it reads the state for its update-loop guard) nor `cli` (the updater and post-update).
    if (command !== 'daemon' && command !== 'cli') {
      printUpdateNotice(configDir, io.cliMeta?.version ?? appVersion(), io.stderr, { blockedShownElsewhere: command === 'status' });
    }
    // Local aliases were removed: an old state.json is ignored, kept, and named once per command run (cli.test.ts, localAliasLeftover.test.ts).
    warnLocalAliasLeftover(configDir, io.stderr);

    if (command === 'init') {
      // Optional: `machine join` and `machine setup` create the identity themselves. The name comes from --name or from the computer name.
      const choice = chooseMachineName(args.name, io.hostname);
      const m = initMachine(configDir, choice.name);
      if (choice.note !== undefined) {
        out.progress(choice.note);
      }
      out.detail(`init: uuid ${m.uuid}`);
      emit({ uuid: m.uuid, name: m.name }, `[ok] initialized "${m.name}"\n` + nextBlock([['machine setup <relay>', 'on the first machine of the network'], ['machine join <relay>', 'on the others']]));
      return EXIT.ok;
    }

    if (command === 'daemon') {
      const number = (value: string | undefined, flag: string): number | undefined => {
        if (value === undefined) {
          return undefined;
        }
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0 || n > 65535) {
          throw new UsageError(`${flag} must be a port number (0 to 65535), got "${value}".`, `machine daemon ${flag} <0-65535>`);
        }
        return n;
      };
      const peerPort = number(args.peerPort, '--peer-port');
      const apiPort = number(args.apiPort, '--api-port');
      // Validated before anything starts: a typo must not cost a daemon that publishes the wrong addresses.
      let advertise: ReturnType<typeof parseAdvertise>;
      try {
        advertise = parseAdvertise(args.advertise);
      } catch (e) {
        // "--advertise <value>: <why>. Expected <host[:port]>, ...": the first sentence is the cause, the whole text goes to the log.
        const whole = (e as Error).message;
        out.detail(whole);
        throw new UsageError(`${whole.split('. Expected ')[0] as string}.`, 'machine daemon --advertise <host[:port]>');
      }
      const daemon = await startMachineDaemon(configDir, {
        ...(advertise.length > 0 ? { advertise } : {}),
        version: appVersion(),
        ...(apiPort !== undefined ? { port: apiPort } : {}),
        ...(peerPort !== undefined ? { peerPort } : {}),
        ...(args.peerHost ? { peerHost: args.peerHost } : {}),
        log: (line) => {
          io.stderr(`[machine] ${line}\n`);
          // stderr is lost when the admin page starts the daemon: warnings and errors are also kept where `machine cli logs` reads
          if (/^\[(warn|error)\]/.test(line)) {
            io.detail?.(line);
          }
        },
        // The real daemon runs LAN discovery (lan-discovery.md); the in-process daemons of the tests do not unless they ask (they would open a real UDP socket).
        discovery: { ...(io.discoveryEnv ?? {}) },
        // Carriers are ON by default on every trusted peer (carriers.md Q1, decided by the user); the local switches are `machine carry`.
        carry: {},
      });
      const bind = peerBindNotice({ host: args.peerHost ? args.peerHost : DEFAULT_PEER_HOST, explicit: Boolean(args.peerHost) });
      io.stdout(`[ok] machine daemon: local API 127.0.0.1:${daemon.port}, peers on ${bind.host}:${daemon.peerPort} (config ${configDir})\n`);
      if (bind.warning !== undefined) {
        io.stderr(`${bind.warning}\n`);
      }
      await daemon.stopped;
      return EXIT.ok;
    }

    if (command === 'startup') {
      return await runStartupCommand(ctx);
    }
    if (command === 'install') {
      return await runInstallCommand(ctx);
    }
    if (command === 'cli') {
      return await runCliMeta(ctx);
    }
    if (command === 'audit') {
      return await runAuditCommand(ctx);
    }
    if (command === 'wake') {
      return await runWake(ctx);
    }
    if (command === 'wake-info') {
      return runWakeInfo(ctx);
    }
    if (command === 'network') {
      return runNetworkSets(ctx);
    }
    if (command === 'run-defaults') {
      return runRunDefaults(ctx);
    }
    if (command === 'hold-limits') {
      return runHoldLimits(ctx);
    }
    if (command === 'carry') {
      return await runCarry(ctx);
    }
    if (command === 'actor') {
      return runActor(ctx);
    }
    if (command === 'discovery') {
      return await runDiscovery(ctx);
    }
    if (command === 'log') {
      return args.follow ? await runActivityFollow(ctx) : runActivityLog(ctx);
    } // run-log
    // `machine requests` reads this machine's audit log; `requests <machine>` and `--all` ask the peers (admin machine, handled with the network commands).
    if (command === 'requests' && (rest.length === 0 || args.deny !== undefined) && args.all !== true) {
      return await runRequests(ctx);
    }

    // Bare group (decision 66): `machine peer` shows what `machine list` shows.
    const bareView = command === 'peer' && rest.length === 0;
    const effective = bareView ? 'list' : command;
    if (!bareView) {
      const handled = await runNetworkCommand(command, ctx);
      if (handled !== undefined) {
        return handled;
      }
    }

    // Everything else goes through the daemon when it runs and through the same code in-process when it does not.
    const client = createDaemonClient({ configDir, commands: makeCommands(configDir, appVersion) });
    const notInitialized = (r: { initialized?: boolean; message?: string }): r is NotInitialized => r.initialized === false;

    switch (effective) {
      case 'stop': {
        if (!(await client.isRunning())) {
          emit({ stopped: false }, '[ok] daemon was not running\n');
          return EXIT.ok;
        }
        await (client as unknown as { send(command: string): Promise<unknown> }).send('quit');
        for (let i = 0; i < 50 && (await client.isRunning()); i++) await new Promise((r) => setTimeout(r, 100));
        if (await client.isRunning()) {
          return fail('the daemon did not stop within 5 seconds: end it with `orch kill machine` if orch runs it (`orch stop` would stop the orch daemon, not this job)');
        }
        emit({ stopped: true }, '[ok] daemon stopped\n');
        return EXIT.ok;
      }
      case 'status': {
        const r = (await client.send('status')) as StatusAnswer | NotInitialized;
        if (notInitialized(r)) {
          return fail(r.message);
        }
        // Read only and local (daemon.port.json and a live pid): `status` never starts the daemon and asks no network.
        const daemon = readDaemonState(configDir, io.startup?.isAlive);
        // The version the RUNNING daemon executes (it may keep old code after an update): asked over the local port, only when the port file says it runs.
        const installedVersion = io.cliMeta?.version ?? appVersion();
        const daemonVersion = daemon.running
          ? await checkDaemonVersion({ installed: installedVersion, expectRunning: true, daemonVersion: () => (io.cliMeta?.postUpdate?.daemon ?? daemonControl(configDir, installedVersion)).version() })
          : undefined;
        const daemonVersionText = daemonVersion === undefined ? [] : daemonVersionLines(daemonVersion);
        // Loud but not an error: stderr in both modes, so --json stays one document on stdout.
        for (const line of daemonVersionText) if (isDaemonVersionWarning(line)) {
          io.stderr(`${line}\n`);
        }
        // The setting of `machine run` (what to do when a target does not allow a command yet). A damaged file is a warning here (status stays readable), an error for `run` itself.
        const runLines = ((): { text: string[]; document: Record<string, unknown> } => {
          try {
            const view = runDefaultsView(configDir);
            return { text: [runDefaultsStatusLine(view.wait)], document: runDefaultsDocument(configDir, view.setting, view.wait) };
          } catch (e) {
            if (!(e instanceof RunDefaultsError)) {
              throw e;
            }
            return { text: [`[warn] ${getErrorMessage(e)}`], document: { error: getErrorMessage(e) } };
          }
        })();
        // Can this machine reach each trusted peer directly now (decision 86)? Only the daemon knows (its probe): from memory, no network here. A daemon that cannot answer is a warning line.
        const reachLines: string[] = [];
        const reachability: Array<{ uuid: string; name: string; state: string; text: string }> = [];
        if (daemon.running && r.peers > 0) {
          try {
            const answer = (await (client as unknown as { send(command: string): Promise<unknown> }).send('reachability')) as { machines?: typeof reachability };
            reachability.push(...(answer.machines ?? []));
            reachLines.push(...reachability.map((m) => `reachable: ${m.name}: ${m.text}`));
          } catch (e) {
            reachLines.push(`[warn] reachability is not shown: ${(e as Error).message}${/Unknown command/.test((e as Error).message) ? ': the running daemon is older than this CLI, run \`machine cli update\` and restart it' : ''}`);
          }
        }
        // The ordered log, the actor queues and the attachment store: only the daemon knows. Each answer that is missing is a warning line.
        const logInput: StatusLogInput = { configDir, queueFile: (actor) => actorFile(configDir, actor), actors: [] };
        const logWarnings: string[] = [];
        if (daemon.running && r.enrolled) {
          const daemonClient = client as unknown as { send(command: string, payload?: unknown): Promise<unknown> };
          const ask = async <T extends { ok: boolean }>(what: string, command: string, payload: unknown): Promise<Extract<T, { ok: true }> | undefined> => {
            let cause: string;
            try {
              const answer = (await daemonClient.send(command, payload)) as T & { message?: string };
              if (answer.ok) {
                return answer as Extract<T, { ok: true }>;
              }
              cause = String(answer.message);
            } catch (e) {
              cause = `${(e as Error).message}${/Unknown command/.test((e as Error).message) ? ': the running daemon is older than this CLI, run `machine cli update` and restart it' : ''}`;
            }
            logWarnings.push(`[warn] ${what} not shown: ${cause}. Check: machine distribute status`);
            return undefined;
          };
          logInput.log = (await ask<LogStatusAnswer>('the state of the ordered log is', 'logStatus', undefined))?.status;
          logInput.actors = (await ask<ActorAnswer>('the actor queues are', 'actorStatus', undefined))?.actors ?? [];
          logInput.blobs = await ask<BlobStatusAnswer>('the attachments are', 'blobStatus', { protocol: DISTRIBUTE_PROTOCOL });
        }
        // The local carrier switches (carriers.md D-C10): a damaged file is a warning here, an error for `machine carry`.
        const carryView = ((): { line: string; document: Record<string, unknown> } => {
          try {
            const s = readCarrySettings(configDir);
            return { line: carryStatusLine(s), document: carryDocument(configDir, s) };
          } catch (e) {
            if (!(e instanceof CarrySettingsError)) {
              throw e;
            }
            return { line: `[warn] ${getErrorMessage(e)}`, document: { error: getErrorMessage(e) } };
          }
        })();
        // The documents signed on this machine that no machine acknowledged yet (carriers.md WP-12): `held by` is what the holders SAID, `applied` is a signature of the target.
        const signedHere = originStatus(configDir, Math.floor((io.now?.() ?? new Date()).getTime() / 1000));
        // A failed update waiting for its retry (MACH-247): the build that runs is the old one. A development build has no update to speak of.
        const updateBlocked = isReleaseBuild(io.cliMeta?.version ?? appVersion()) ? blockedUpdateNotice(configDir, io.cliMeta?.version ?? appVersion(), Date.now()) : null;
        const notices = noticeRecipientsStatus(configDir, { uuid: r.uuid, name: r.name }, Math.floor((io.now?.() ?? new Date()).getTime() / 1000));
        // The items installed on this machine by `machine install` (read-only, no sudo): one line, nothing when none is installed.
        const installedItems = await installedItemsForStatus(io, configDir);
        // Whether the admin page module reached app-core: the last recorded outcome, read from a local file (app-core is not called). Never silent.
        const appCore = appCoreStatusView({ configDir, version: r.version, appCoreConfigDir: getAppCoreConfigDir(env) });
        // The audit log: sizes only (stat and the folder listing), a warning with the exact fix when it needs `machine audit prune` or `migrate`. Unreadable: a warning, status stays readable.
        const auditView = ((): ReturnType<typeof auditStatusView> => {
          try {
            return auditStatusView(auditLogFile(configDir), (io.now?.() ?? new Date()).getTime());
          } catch (e) {
            const message = `[warn] the audit log cannot be inspected: ${(e as Error).message}. Fix the permissions of ${configDir}, then run \`machine audit verify\``;
            return { lines: [message], document: { activeBytes: 0, archives: 0, archiveBytes: 0, pastRetention: 0, warnings: [message] } };
          }
        })();
        // Whether this machine holds the encrypted admin key (never its content). Local files only.
        const adminCopy = adminKeyCopyStatus(configDir);
        const pendingCopies = pendingCopyLines(configDir);
        const discoveryInfo = await discoveryStatusInfo(ctx);
        // MACH-198: what waits for the owner, with the command that lists it (both policy modes).
        const waiting = waitingRequests(configDir, Math.floor((io.now?.() ?? new Date()).getTime() / 1000));
        const handled = handledStatus(configDir, Math.floor((io.now?.() ?? new Date()).getTime() / 1000));
        const headInput: StatusHeadInput = {
          name: r.name,
          uuid: r.uuid,
          version: r.version,
          configDir: r.configDir,
          daemon: daemon.running ? { running: true, peerPort: daemon.peerPort, pid: daemon.pid } : { running: false },
          daemonExtra: daemonStateText(daemon, '').trimEnd().split('\n').slice(1),
          ...(daemonVersion?.state === 'current' ? { daemonSameVersion: daemonVersion.running } : {}),
          enrolled: r.enrolled,
          peers: r.peers,
          policyVersion: r.policyVersion,
          note: r.note,
          policyMode: r.policyMode,
          localPolicyKeyId: r.localPolicyKeyId,
          revocationVersion: r.revocationVersion,
          problems: r.problems ?? [],
          requestsWaiting: 'count' in waiting ? waiting.count : undefined,
          // The seen record is what the peer announced BEFORE the exchange of that handshake (revocationSync.ts: recorded at the hello, lists sent after): a snapshot, not its state now.
          peersBehind: (r.peersBehind ?? []).map((p) => ({ name: p.name, seen: p.revocationVersionSeen, ago: relativeText(p.seenAt, Math.floor((io.now?.() ?? new Date()).getTime() / 1000)) })),
        };
        // The screen shows the state rows and the warnings; every healthy fact (admin key copy, discovery, audit, run settings, installed items, config folder) goes to the log (--verbose shows it).
        const moduleLines = partitionStatusLines([...('warn' in waiting ? [waiting.warn] : []), ...(adminCopy === undefined ? [] : [adminCopy.text]), discoveryInfo.line, ...(notices === undefined ? [] : [notices.line]), ...pendingCopies, ...(updateBlocked === null ? [] : [`[warn] ${updateBlocked.text}`]), ...auditView.lines, appCore.warn ? `[warn] ${appCore.line}` : appCore.line, ...runLines.text, carryView.line, ...signedHere.lines, ...installedItems.lines, ...(handled === undefined ? [] : [handled.line]), ...statusLogLines(logInput), ...logWarnings]);
        for (const d of [...statusDetails(headInput), ...moduleLines.hidden]) out.detail(d);
        const nowSeconds = Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
        const lines = [
          ...statusHead(headInput),
          ...(moduleLines.shown.length > 0 && !statusHead(headInput).includes('') ? [''] : []),
          ...moduleLines.shown,
          ...revokedBlock(r.revoked ?? [], nowSeconds),
          ...reenrolledBlock(r.reenrolled ?? [], nowSeconds),
          ...reachLines.map((l) => `  ${l}`),
        ];
        emit({ ...r, requestsWaiting: 'count' in waiting ? waiting.count : null, daemon, ...(daemonVersion === undefined ? {} : { daemonVersion }), ...(adminCopy === undefined ? {} : { adminKeyCopy: { state: adminCopy.state, text: adminCopy.text } }), ...(pendingCopies.length === 0 ? {} : { adminKeyCopyPending: pendingCopies }), ...(updateBlocked === null ? {} : { updateBlocked }), auditLog: auditView.document, discovery: discoveryInfo.document, ...(reachability.length > 0 ? { reachability } : {}), runDefaults: runLines.document, carry: carryView.document, ...(signedHere.rows.length > 0 ? { documentsSigned: signedHere.rows.map((d) => ({ id: d.id, to: d.to, machine: d.toName, kind: d.kind, state: d.state, heldBy: d.heldBy, expiresAt: d.expiresAt })) } : {}), appCoreModule: { state: appCore.state, warn: appCore.warn, ...(appCore.stamp === undefined ? {} : { stamp: appCore.stamp }), ...(appCore.at === undefined ? {} : { at: new Date(appCore.at).toISOString() }), ...(appCore.detail === undefined ? {} : { detail: appCore.detail }), stale: appCore.stale, text: appCore.line }, ...(notices === undefined ? {} : { noticeRecipients: { state: notices.state, recipients: notices.recipients } }), ...(installedItems.items.length > 0 ? { installedItems: installedItems.items } : {}), ...(handled === undefined ? {} : { handledRegister: handled.document }), ...(logInput.log === undefined ? {} : { log: logInput.log }), ...(logInput.actors.length === 0 ? {} : { actors: logInput.actors }), ...(logInput.blobs === undefined ? {} : { attachments: logInput.blobs }) }, `${lines.join('\n')}\n`);
        return EXIT.ok;
      }
      case 'list': {
        const r = (await client.send('list')) as ListAnswer | NotInitialized;
        if (notInitialized(r)) {
          return fail(r.message);
        }
        // With a relay: the addresses and the presence the relay knows. A relay problem is a warning line here, never an error of `list`.
        const nowSeconds = Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
        const view = await addRelayView(configDir, r, nowSeconds, undefined, { allowLocal: io.allowLoopbackPeers === true });
        // Can this machine reach each peer directly now (decision 86)? The daemon answers from its probe; without a daemon this probes once. A failure is a warning, never an error of `list`.
        let reach = new Map<string, ReachabilityEntry & { text: string }>();
        if (r.peers.length > 0) {
          try {
            const answer = (await (client as unknown as { send(command: string): Promise<unknown> }).send('reachability')) as { machines?: Array<ReachabilityEntry & { text: string }> };
            reach = new Map((answer.machines ?? []).map((m) => [m.uuid, m]));
          } catch (e) {
            io.stderr(`[warn] reachability is not shown: ${(e as Error).message}${/Unknown command/.test((e as Error).message) ? ': the running daemon is older than this CLI, run `machine cli update` and restart it' : ''}\n`);
          }
        }
        // Presence by dialling where the relay said nothing (relay-free.md section 10): the probe above is the dial.
        const presenceOf = new Map(view.peers.map((p) => [p.uuid, derivePresence(p.relay, reach.get(p.uuid), nowSeconds)] as const));
        // The addresses pinned by `machine peer connect` win over every other source. A damaged file is a warning here (the list stays readable), an error for `run` itself.
        let pinned: Record<string, { addresses?: Array<{ host: string; port: number }> }> = {};
        try {
          pinned = readConnections(configDir).peers;
        } catch (e) {
          if (!(e instanceof ConnectionsError)) {
            throw e;
          }
          out.warn(getErrorMessage(e));
        }
        // MACH-197: a machine with no address here but pinned in another network is elsewhere, not offline.
        const elsewhere = otherNetworkPins(configDir);
        const rows = view.peers.map((p) => ({ name: p.name, uuid: p.uuid, aliases: p.aliases, relay: p.relay, presence: presenceOf.get(p.uuid), pinned: pinned[p.uuid]?.addresses, otherNetworks: elsewhere?.byPeer.get(p.uuid) }));
        // The facts the lines do not carry go to the log (--verbose shows them): full uuids, revocation versions, record problems, the direct probe.
        out.detail(`list: this machine ${r.self.uuid}`);
        for (const p of view.peers) {
          const facts = [`uuid ${p.uuid}`, ...(p.revocationVersionSeen === undefined ? [] : [`revocations version ${p.revocationVersionSeen} at the last handshake`]), ...(p.relay?.problem === undefined ? [] : [`address: ${p.relay.problem}`]), ...(reach.has(p.uuid) ? [`reachable: ${reach.get(p.uuid)?.text}`] : [])];
          out.detail(`list: ${p.name}: ${facts.join('; ')}`);
          // A missing record is normal (the daemon of that machine has not published yet): the line says `unknown address` and the Fix says what to do. Any other problem (a refused record) is a security signal: always a warning.
          if (p.relay?.problem !== undefined && !p.relay.problem.startsWith(NO_RECORD_PROBLEM)) {
            out.warn(`${p.name}: ${p.relay.problem}`, `check the relay, or pin the address: \`machine peer connect ${p.name} --address <host:port>\``);
          }
        }
        const noAddress = rows.filter((row) => row.pinned?.[0] === undefined && (row.relay?.addresses.length ?? 0) === 0);
        const away = noAddress.filter((row) => (row.otherNetworks?.length ?? 0) > 0);
        const fix = [unknownAddressFix(noAddress.filter((row) => !away.includes(row)).map((row) => row.name)), notOnNetworkFix(elsewhere?.active ?? '', away.map((row) => ({ name: row.name, networks: row.otherNetworks as string[] })))].filter((line): line is string => line !== undefined).join('\n') || undefined;
        const lines = [listSelfLine(r.self, r.policyMode), ...rows.map((row) => listPeerLine(row, nowSeconds)), ...(fix === undefined ? [] : [fix])];
        if (r.revocationWarning !== undefined) {
          io.stderr(`[warn] ${r.revocationWarning}
  `);
        }
        if (view.relayWarning !== undefined) {
          io.stderr(`[warn] ${view.relayWarning}\n`);
        }
        emit({ ...view, peers: view.peers.map((p) => ({ ...p, ...(reach.has(p.uuid) ? { reachable: reach.get(p.uuid) } : {}), ...(presenceOf.get(p.uuid) !== undefined ? { presence: presenceOf.get(p.uuid) } : {}) })) }, `${lines.join('\n')}\n${r.note ? `${r.note}\n` : ''}${bareView ? 'more: machine peer --help (info, import, connect, wake, forget-record)\n' : ''}`);
        return EXIT.ok;
      }
      case 'resolve': {
        const ref = rest[0];
        if (ref === undefined) {
          return usageFail({ cause: '`machine resolve` needs a reference.', fix: 'machine resolve <name|alias|uuid>' });
        }
        const r = (await client.send('resolve', { ref })) as ResolveAnswer;
        if ('initialized' in r) {
          return fail(r.message);
        }
        if (!r.ok) {
          return fail(r.message, EXIT.reference);
        }
        emit(r, `${r.uuid}${r.name ? ` (${r.name})` : ''} via ${r.via}\n`);
        return EXIT.ok;
      }
      case 'alias':
        // Removed (2026-11-29, user): loud, with the way out, never a silent no-op.
        return usageFail(LOCAL_ALIASES_REMOVED);
    }
    return usageFail({ cause: `unknown command "${command}".`, fix: 'machine --help' });
  } catch (e) {
    // A wrong admin passphrase (after the tries of the command): cause and fix on the screen, the key file path in the log.
    if (e instanceof WrongPassphraseError) {
      out.detail(getErrorMessage(e));
      return out.fail('wrong passphrase: nothing was signed or sent', 'run the command again and type the right passphrase', EXIT.failure);
    }
    // No admin relay token: the cause and the fix on the screen, the whole sentence in the log.
    if (e instanceof MissingAdminTokenError) {
      out.detail(getErrorMessage(e));
      return out.fail(e.short, e.fix, EXIT.failure);
    }
    if (e instanceof UsageError) {
      return usageFail({ cause: getErrorMessage(e), fix: e.fix ?? 'machine --help' });
    }
    if (e instanceof MachineNameError) {
      return usageFail({ cause: getErrorMessage(e), fix: e.fix ?? `machine ${command} --name desktop`, ...(e.detail !== undefined ? { detail: e.detail } : {}) });
    }
    return fail((e as Error).message, EXIT.failure);
  } finally {
    useDeliveryWake(undefined);
  }
}
