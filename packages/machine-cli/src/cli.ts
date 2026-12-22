import { WrongPassphraseError } from './admin.js';
import { MissingAdminTokenError } from './adminApprove.js';
import { nextBlock } from './nextBlock.js';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { parseAdvertise } from './addressDiscovery.js';
import { adminKeyCopyStatus, pendingCopyLines } from './adminKeyCopy.js';
import { relativeText, whenText } from './humanTime.js';
import { addRelayView, derivePresence } from './listPresence.js';
import { NO_RECORD_PROBLEM } from './peerAddresses.js';
import { listPeerLine, listSelfLine, unknownAddressFix } from './listLines.js';
import { ConnectionsError, readConnections } from './connectionsStore.js';
import type { ReachabilityEntry } from './reachabilityProbe.js';
import type { ReenrolledMachine, RevokedMachine } from './network.js';
import { runNetworkCommand } from './cliNetwork.js';
import { daemonControl, printUpdateNotice, runCliMeta } from './cliMeta.js';
import { daemonStateText, runStartupCommand } from './cliStartup.js';
import { partitionStatusLines, statusDetails, statusHead, type StatusHeadInput } from './statusScreen.js';
import { installFlagProblem, installedItemsForStatus, runInstallCommand } from './cliInstall.js';
import { auditStatusView } from './auditStore.js';
import { auditLogFile } from './requestsView.js';
import { readDaemonState } from './daemonPortFile.js';
import { groupHelpText, helpRequest, LOCAL_ALIASES_REMOVED_MESSAGE, unknownSubcommandMessage } from './cliHelp.js';
import { warnLocalAliasLeftover } from './localAliasLeftover.js';
import { runWake, runWakeInfo } from './cliWake.js';
import { runBatchAllow } from './batchAllow.js';
import { runAuditCommand } from './cliAudit.js';
import { runHoldLimits } from './cliHoldLimits.js';
import { discoveryStatusInfo, runDiscovery } from './cliDiscovery.js';
import { runDefaultsDocument, runDefaultsStatusLine, runDefaultsView, runRunDefaults } from './cliRunDefaults.js';
import { RunDefaultsError } from './runDefaultsStore.js';
import { getAppCoreConfigDir } from './appCoreRegistration.js';
import { appCoreStatusView } from './appCoreStatus.js';
import { noticeRecipientsStatus } from './noticeRecipientsStatus.js';
import { runRequests } from './cliRequests.js';
import { blockFlagProblem } from './blockFlags.js';
import { logOnlyFlagProblem, runActivityLog } from './cliActivity.js'; // run-log
import { runActivityFollow } from './cliFollow.js'; // run-log
import { EXIT, UsageError, type CliIo, type CommandContext, type Parsed } from './cliTypes.js';
import { failureDocument } from '@wadeck-app/machine-core';
import { makeCommands, type ListAnswer, type NotInitialized, type ResolveAnswer, type StatusAnswer } from './commands.js';
import { DEFAULT_PEER_HOST, startMachineDaemon } from './daemonEntry.js';
import { peerBindNotice } from './peerBindNotice.js';
import { checkHint } from '@wadeck-app/machine-core';
import { chooseMachineName, initMachine } from './identity.js';
import { MachineNameError } from './errors.js';
import { MAX_PROMPT_TIMEOUT_SECONDS } from './prompt.js';
import { resolveConfigDir } from './paths.js';
import { openCliLog, type CliLog } from './cliLog.js';
import { createOut } from './out.js';
import { appVersion } from './version.js';
import { checkDaemonVersion, daemonVersionLines, isDaemonVersionWarning } from './daemonVersionCheck.js';

export { EXIT, type CliIo } from './cliTypes.js';

const HELP = `machine - private network between your machines

Usage: machine <command> [options]

Command groups (admin, peer, startup, discovery, cli, policy, install, audit):
  machine <group>                    shows the current state of the group, read-only (admin: the candidacies waiting for approval;
                                     peer: the peers; startup: the job status; discovery: the LAN discovery state; cli: the versions; policy: its help)
  machine <group> --help             the help of that group (also \`machine help <group>\`); \`machine <group> <subcommand> --help\` for one

Getting started (one command per machine; the name of a machine is the computer name, lowercase):
  first machine (it also becomes the admin machine):
    machine setup <relay>            creates the admin key (you choose its passphrase), does ONE relay login (you confirm
                                     it once in the relay console), approves itself and enrolls
  every other machine:
    machine join <relay>             on the new machine: waits for the admin and finishes by itself; shows the
                                     security code to compare with the admin machine
    machine admin approve            on the admin machine: shows the new machine, asks y/N and the passphrase, prints the
                                     security code (with several pending machines it lists them: pass the id)
  allow a command on a machine (admin machine):
    machine admin allow <machine> -- <command>      (--list shows what is allowed, --remove withdraws it; a typed template such as
                                                    "orch logs <job:name> --tail <n:int(1,500)>" allows values of a type, --times/--for/--until limit it)
    machine requests <machine>                      also lists the SETS of commands callers asked for (machine batch-allow), one block per set
    machine admin allow-set <machine> <set-id> --entries 1,3 [--aliases flow] | --all-entries | --aliases flow | --deny   sign the entries and/or proposed aliases you pick in ONE policy, or refuse the whole set
    machine allowed <machine>                       what is allowed there per the policy signed here, and what is blocked (read-only)
    machine admin block <machine> -- <command>      refuse a command at once whatever the allow lists say, never held (--reason <text> tells the caller why, --remove
                                                    withdraws it and WIDENS what runs; a typed template blocks the values of a type)
    The shell is part of the exact entry: \`--shell sh\` on a Linux target even from Windows, then \`machine run <machine> --shell sh -- <command>\`
    (or once: \`machine peer connect <machine> --shell sh\`, the default shell of that machine on this one)
  then, on each machine: machine startup enable (starts the daemon now and at each login; never done by itself unless join/setup --auto-startup)
  check the connection (runs nothing on the peer, needs no allowlist entry; the revocation hello is the real catch-up, see ping below):
    machine ping                     this machine's path to the relay, one line per step ([ok] / [warn] / [fail] with cause and fix)
    machine ping <machine>           the real authenticated channel to a peer, like ping(8): handshake and hello times
  reach a machine that sleeps (same LAN only; the Wake-on-LAN packets are sent from THIS machine):
    machine peer connect <machine> --address <ip>:<port> --wake-mac <aa:bb:cc:dd:ee:ff>
                                     once: pins the address and the MAC you type (never learned from the relay); then
                                     \`machine run\` and \`machine ping\` wake the machine when it cannot be reached
    machine wake <machine>           wake it now and wait for it to answer: prints each step and the measured time
    machine wake-info <machine>      checklist to prepare THE TARGET (BIOS/driver, per-system settings, daemon at login, its MAC)
    A refused connection (the machine answers, no daemon listens) is never woken: start the daemon there.
    The target must SLEEP (suspend), not be shut down: its daemon starts at login, so a machine woken from power-off
    without auto-login does not listen. Wake-on-LAN gives no acknowledgement: BIOS/driver settings are on the target
  Stays manual: the passphrase, the one confirmation in the relay console (relay login code) and the security-code comparison (the human steps).
  Three kinds of code, never mixed: the relay login codes (XXXX-XXXX, shown here, confirmed in the relay console), the pairing code (8
  digits, shown by the relay console: scripts) and the security code (25 digits in five groups, compared between two machines: the one that protects you).

Commands:
  setup <relay> [--generate] [--hint <text>] [--name <name>] [--auto-startup] [--policy admin|local]
                                     the first machine in one command: identity (name from the computer name), admin key
                                     (passphrase typed twice, or --generate for a random one), ONE relay login (a request you
                                     confirm in the relay console: MACHINE ADMIN, it can approve machines and cannot manage tokens;
                                     the token is both the relay token of this machine and its admin token), self-approval
                                     (the passphrase just chosen signs it) and enrollment. Run it again after an interruption:
                                     what exists is kept. Other machines never create an admin key: they use join
  init [--name <name>]               create this machine's UUID and identity key only (optional: setup and join do it). The
                                     name is --name or the computer name, normalised to lowercase letters, digits and hyphens
                                     (a note says what was changed); it is the stable reference signed at enrollment, a
                                     friendlier label shared by every machine is \`machine admin alias set <label> <name>\` (on the admin machine)
  status                            identity, whether the daemon runs, enrollment state, policy, revocation version and peers last seen, and whether the admin page module is registered with app-core (last outcome, with the fix)
                                     behind on it, the machines revoked here (name, uuid, when), what was left out
  list                               this machine and its registered peers (and the revocation version each peer
                                     announced at its last handshake); with a relay also their last known
                                     addresses and whether the relay says they are online (a relay problem is a
                                     warning line, never an error)
  resolve <reference>                show which machine a reference means
  allowed <machine>                  what the machine allows: for a peer the last policy signed on THIS machine (entries per shell,
                                     numbered for --remove --index, typed templates tagged [typed], the lifetime of each, the calls
                                     left on this machine; version, when it was signed here) and a line saying the installed list is asked there with
                                     \`machine policy allow --list\`; for this machine the installed policy and its mode. Read-only, no passphrase
  run <machine> [--address <host:port>] [--wake | --no-wake] [--shell cmd|ps|bash|sh] [--stdin <file|-> [--stdin-format text|json --stdin-chars <families> [--stdin-max <n>k]]] [--no-wait | --wait <10s..60m> | --on-refusal wait|fail] [--times <n> | --for <duration>|permanent] [--why <text>] -- <command...>
                                     run one allowed command on a peer. Without --address the addresses come from
                                     the relay (the signed address record of the peer, verified against its
                                     registration), tried in order with 3 s each; --address overrides it and is the
                                     only way without a relay. Before the command, the two machines compare their
                                     admin revocation lists and hand each other what the other lacks (a revocation the
                                     relay never delivered still arrives); a peer that turns out revoked is refused.
                                     Addresses pinned with \`peer connect\` win over the relay record. A peer configured
                                     for Wake-on-LAN (or --wake) that cannot be reached (unreachable or no answer, never an
                                     authentication failure) is woken, then retried; --no-wake forbids it.
                                     WAITING IS THE DEFAULT: a command the target does not allow yet is HELD up to 10 min (the target caps
                                     it, default 30 min, and says so): its owner sees it as waiting in \`machine requests\` and on the
                                     Requests page; an Allow runs it at once, a Deny or the deadline refuses it (named cause). A progress
                                     line on stderr says so once after 2 s without an answer, then every 30 s. --no-wait (= --on-refusal fail) refuses at
                                     once, as before; --wait <10s..60m> sets the duration (implies --on-refusal wait); a contradiction
                                     (--no-wait with --wait) is refused. Precedence: these flags, the machine setting
                                     (\`machine run-defaults\`), the built-in default (wait 10m). Scripts that relied on an immediate
                                     refusal must pass --no-wait
                                     --stdin <file|-> sends that file (or the standard input of this command, '-') to the STDIN of the command, at most 512 KiB: it is data, never
                                     part of the command line, the environment or a log (the audit log keeps its size and SHA-256). The target accepts it only when the
                                     allow entry declares it (admin allow --stdin text|json --stdin-chars <families>), else it is refused (refused:input-not-allowed).
                                     WHEN THE COMMAND IS NOT ALLOWED YET you declare the input as a RULE: --stdin-format text|json --stdin-chars <families> [--stdin-max <n>k]
                                     (same families as \`machine admin allow --help\`; default maximum 64k, at most 512k; json implies the json family). The declaration is signed
                                     with the request, validated by the target, and your payload must satisfy it; a held request shows that rule (never one derived from the
                                     payload) and the allow command it suggests is built from it. Without it a payload for a command that is not allowed yet is refused
                                     (refused:input-declaration-missing), never held. A command already allowed needs no declaration; one you pass must stay inside the entry.
                                     A target older than this feature refuses it (target-too-old, nothing runs). Works with --json, --no-wait, --no-wake and --shell
                                     --times <n> (1 to 10000), --for <duration>|permanent (30m, 2h, 7d, at most 365d; never with --times) and --why <text> (printable
                                     ASCII, 200 characters) tell the OWNER of a held request what you would like: they pre-fill its Allow and are shown as
                                     YOUR request, flagged when permanent or large; the owner always edits and signs, nothing is applied by itself. They
                                     travel in the signed request: a target older than this feature refuses it (update it), a value out of range is
                                     refused at once with the fix, and without a wait (--no-wait) there is no owner to ask: refused here
  run [<machine>] [--shell cmd|ps|bash|sh] --explain-pattern "<command>" [--json]
                                     OFFLINE (no connection, no key, nothing sent, not logged as a run): VALUES THAT CHANGE (a hex id, a uuid, a number, a duration) make every
                                     call a new held request and a new Allow. This prints the typed template that would cover them, for example
                                     task list -p <p:hexid(8)>, what it accepts and refuses, and the Allow to ask the owner for (one signature for every value the
                                     types accept; the owner can still sign the exact command). Types used: hexid(n) uuid int(min,max) duration(min,max). Exit 0 with a template, 1 when
                                     nothing varies (--json: {"v":1,"ok":false,"reason":"no-variable-token"}). The shell is never guessed silently: it is printed, with where
                                     it comes from (--shell, the default of the machine you name, or assumed). A \`run\` refused as not-listed offers the Allow of the pattern as its
                                     Fix: line when one fits. The counter of a limited entry (--times) is per entry, not per value: --times 1 on a pattern is ONE call
  batch-allow <machine> --manifest <file|-> [--check | --status] [--shell cmd|ps|bash|sh] [--ttl <10m..7d>] [--why <text>] [--wait <10s..60m>] [--address <host:port>] [--no-wake] [--json]
  batch-allow <machine> --withdraw <set-id> [--json]
                                     A TOOL (or an agent) asks for the whole SET of commands it needs in ONE request instead of one held request per call. The MANIFEST is JSON, at
                                     most 64 KiB, 50 entries: {"v":1,"name":"task remote","entries":[{"id":"flow-status","text":"flow status","why":"list the flows","times":50}]}.
                                     A tool prints it (\`<tool> remote manifest\`) and pipes it: \`<tool> remote manifest | machine batch-allow <machine> --manifest - --check\`.
                                     Strict: an unknown key, a duplicate key, a text above 512 characters or not printable ASCII, a free-text type, a type not built yet (path, host,
                                     ref), times and for together are refused; every problem names the entry, the field, the cause and the fix. A manifest GRANTS NOTHING and runs
                                     nothing: only an admin-signed allow list adds entries.
                                     An entry text may name a COMMAND ALIAS of the target, as a whole word: {"id":"flow-show","text":"<@flow> show <id:name>"} (machine admin cmd-alias --help). The
                                     entry holds the alias form only; the manifest may PROPOSE the definitions in a top-level key: "aliases":[{"name":"flow","text":"/usr/bin/node /usr/bin/flow"}] (at most 32, same rules as machine admin cmd-alias set; a definition for a name the target already defines with ANOTHER text is refused with the fix, the same text is a no-op; an alias used only by this manifest is "defined by this manifest" in --check). A proposal grants nothing: the owner reads each definition in full with the entries that use it, and signing those entries signs the definitions they use in the SAME policy (one signature); an unused definition is never added; an older target refuses the key: update it first. The target expands it with its
                                     SIGNED table and refuses an unknown alias at once (nothing stored, the fix is named); the owner reads each entry in alias form AND in full, and signs it in
                                     alias form. --check is offline: it checks the SHAPE only and says "not expanded" (only the target knows its table); \`--status\` asks the target and prints \`expands to: <full line>\` under each alias entry (also in the submit answer and as \`expanded\` with --json), creates nothing, and refuses an unknown alias with the fix.
                                     --check is OFFLINE (no connection, no daemon, no key, nothing sent, nothing written): validates and prints a summary (counts; per entry the
                                     shell, the lifetime hint, the stdin rule, the typed form when a changing value is found). Exit 0 valid, 1 invalid (--json: one document
                                     {"v":1,"valid":true,"summary":...} or {"v":1,"valid":false,"errors":[...]}), 2 usage. Entries without a shell use --shell, else the platform (printed).
                                     WITHOUT --check the set is SENT to <machine>: the caller key signs ONE allow-set-request frame, the target stores the set (allow-sets.json, kept
                                     across a restart), tells its notice recipients once, and answers the state of every entry: waiting, already-allowed (an entry of its signed list, exact or typed, covered it when the set was sent), allowed (covered since the owner signed, after the set was sent),
                                     renew-needed (its entry expired or ran out), different (the same command is allowed for another shell, or with another stdin rule than the manifest declares), declined (the owner declined it), refused (it can never be allowed,
                                     or it is blocked), withdrawn, expired. The set itself is open, partial, granted, denied (the owner refused it: the reason is printed), withdrawn or expired. The same manifest from the same caller is the SAME set
                                     (idempotent; the digest is shown as 12 hex). The shell of an entry without one is --shell, else the default of that machine (\`machine peer connect
                                     <m> --shell\`), never guessed. --ttl is how long the target keeps the set (default 24h). --why is your reason for the owner (printable ASCII, 200).
                                     --status sends the same question and creates nothing. --withdraw <set-id> (or its first 8 characters) withdraws YOUR set: restricting, no signature
                                     of an admin; another machine's set answers like an unknown one. --wait polls --status every 5 s (progress on stderr every 30 s) and exits 0 only
                                     when every entry is allowed; 4 partly allowed (at once when the owner decided every entry), 5 denied by the owner, 6 expired, 7 withdrawn, 8 nothing allowed when the wait is over. Without --wait: exit 0 = the target
                                     answered (it does NOT mean allowed), 1 the target refused (cause and fix printed), 2 usage, 3 unknown machine, 255 unreachable or a target that is too
                                     old (\`machine cli update\` there: allow sets are never degraded to single requests). --json: one document.
                                     The owner decides on the admin machine: \`machine requests <machine>\` lists the sets, \`machine admin allow-set\` signs or refuses one.
                                     NOT BUILT: the Requests page card of a set, the recipient side of the summary notice (an older recipient answers unknown-message), the per-entry
                                     state already-allowed (an entry already in force reads allowed) and typed phase 2 values (path, host, ref).
  run-defaults [--on-refusal wait|fail] [--wait <10s..60m>] [--reset] [--json]
                                     shows what \`machine run\` does when the target does not allow the command yet, with where each
                                     value comes from (flag, setting, built-in), and changes the machine setting
                                     (<config dir>/run-defaults.json; a damaged file is an error, never a fallback). --reset deletes it
  hold-limits [--per-peer <1..20>] [--per-machine <1..50>] [--reset] [--json]
                                     shows how many requests THIS machine holds for \`machine run --wait\` of its peers (per calling peer,
                                     default 5; in all, default 10), with where each value comes from, and changes the setting
                                     (<config dir>/hold-limits.json). Per machine must be at least per peer. Local owner command: no peer
                                     or signed policy can raise it. The running daemon applies a change at its next held request.
                                     --reset deletes the setting
  ping [<machine>] [--count <n>] [--address <host:port>] [--wake | --no-wake] [--verbose] [--json]
                                     without a machine: relay.json, the relay answers (time, version), the token is accepted and its
                                     access level (machine, machine-admin, full), the local daemon runs, this machine's address record is
                                     published (age, presence); exit 0 only when no step fails. With a machine (name, alias, uuid or
                                     prefix, resolved like run): the addresses come from --address or the signed record of the relay, exactly
                                     as for run, then the mutual TLS 1.3 channel opens (key pinned, pair secret proven) and the revocation
                                     hello (the same one run sends first) is answered; no command is sent, so nothing is executed, no
                                     allowlist entry is needed and the peer audits nothing when the hello is answered. The hello is the real
                                     revocation catch-up: admin-signed revocation lists may be installed here, the peer's version is recorded
                                     here and yours there, and it uses one of the peer's 30 revocation exchanges per minute (shared with run).
                                     Reports each address tried, the handshake time,
                                     the hello round trip, the registration (serial, admin key id) and whether the revocation lists matched
                                     (a refused hello is "not compared", not a difference).
                                     --count <n> (1 to 10, default 1) opens n connections one second apart and prints min/avg/max (the
                                     hello is sent in the first 4 only: a peer allows 30 revocation exchanges per minute). Exit 0 ok, 1
                                     failure, 2 usage, 3 unknown or ambiguous machine. --wake / --no-wake as for run (one wake per ping)
  daemon [--api-port <n>] [--peer-port <n>] [--peer-host <host>] [--advertise <host[:port]>]...
                                     run the daemon in the foreground (started by orch). With a relay (after join)
                                     it publishes its signed address record: the non-loopback interface addresses
                                     with the peer port, or ONLY the --advertise ones when given (repeatable, up
                                     to 8: a NAT, a hostname, a VPN, an SSH tunnel; without a port the peer port is
                                     used). With nothing to publish it says why and publishes nothing
  discovery [view | enable | disable | scan]
                                     LAN discovery (lan-discovery.md): machines find each other's ip:port without typing it. Active by default on
                                     Windows Private or Domain networks and while \`machine admin invite\` has a window open; elsewhere off until
                                     \`machine discovery enable\`. \`disable\` turns it off whatever the network. \`scan\` lists the machines that
                                     answer (name, address, short key fingerprint). The datagrams carry no command, no secret and no PIN
  stop                               stop the running daemon
  join [<relay-host-or-url> | <code>] [--relay <url>] [--force] [--no-wait] [--timeout <seconds>] [--yes-final-code <code>] [--prompt-timeout <s>] [--auto-startup] [--name <name>] [--policy admin|local] | join --log
                                     \`join --log\` prints the last 40 lines of the join diagnostic log (<config dir>/join.log: one timestamped line per step, never a PIN: its length only); every failure of \`join\` ends with \`Details: <that file>\`.
                                     With no relay named or stored and no --via, it scans the LAN, lists the machines that answered (name, address, short key
                                     fingerprint, announced and NOT verified), you pick one (never auto-picked), then it asks the PIN. \`machine join --via <host:port>\` stays a
                                     fully supported option: no scan, you give the address that \`machine admin invite\` prints.
                                     one command: the identity is created when there is none (--name, else the computer name). Step "Allow list": who
                                     manages what peers may run here, the network (default, --policy admin) or this machine (--policy local); --policy answers it (required without a terminal, else the default is the network and said). On the
                                     machine that holds the admin key it approves its own enrollment (one passphrase, nothing to compare;
                                     needs the admin relay token: \`machine admin login\`, or use \`machine setup\`). On any other machine it
                                     prints what the admin runs (\`machine admin approve\`), waits, then shows the security code, which must read exactly the same on the admin machine
                                     --timeout (default 900 s) is the wait for the admin; it never outlasts the candidacy (15 min)
                                     or the device code. An approval received but not confirmed is kept 15 minutes only:
                                     later it is discarded and nothing is pinned (ask the admin again: join --resume).
                                     get a relay token, post this machine's candidacy (with its uuid), wait for the
                                     admin's approval, then show the security code and enroll. Without a code: device
                                     login. It prints a code and a page; open the page (any browser), compare the
                                     code with the one the console shows, check that the source address and the label
                                     match this machine, then approve (click the code when the console lists several).
                                     Nothing is typed here, no terminal is needed (SSH works). Ctrl-C or a lost session during
                                     the device login stores nothing: run \`machine join <relay>\` again for a new code
                                     (the device code is never printed nor saved).
                                     The argument: only digits (spaces and hyphens allowed, 1234 5678) = pairing
                                     code of the admin (fallback, claimed instead of a device login); anything
                                     else = the relay, a URL or a bare host (relay.example.com means
                                     https://relay.example.com). There is no default relay: name it the first time (a pairing
                                     code needs --relay too); later runs reuse the one stored in relay.json.
                                     --relay <url> is the same as the relay argument (not both)
                                     join never starts anything at login by itself; it ends by suggesting
                                     \`machine startup enable\`. --auto-startup runs it as the last step: it also starts the daemon
                                     now (--no-start: register only); a failure there is reported and makes join exit 1; the join
                                     itself is not undone
  startup [status | enable | disable]  start the daemon at login through an orch startup job named "machine"
                                     (needs orch: npm i -g @wadeck-app/orchestrator-cli). enable creates or refreshes
                                     the job (run it again after moving machine) and starts the daemon now when it is not
                                     running (--no-start: register only); disable removes it; status shows
                                     whether the daemon runs, whether the job exists, its command, the form registered (node + bundle, or legacy: the launcher of an older release, replaced at the next update); a warning when the node of the job no longer exists and whether it is up to date (exit 0 either way).
                                     It never runs \`orch install\`: if orch does not start at login, run it yourself
  install [<id> | status] [--dry-run | --check | --refresh | --remove] [--yes] [--minutes <1..1440>] [--rdp-minutes <1..1440>] [--ssh-minutes <1..1440>] [--wake-grace-minutes <1..60>]
                                     set up an item on THIS machine, a LOCAL command run in a terminal on it (never remote, never by the daemon).
                                     Without an id (or \`install status\`): lists what can be installed, where, and its state here. \`install suspend\` (Linux only): the root-owned script
                                     /usr/local/bin/machine-suspend and a sudoers rule for the ONE command \`systemctl suspend\`, written through sudo with
                                     YOUR password (typed to sudo, never read by machine); prints every file and command, then runs them (no y/N question: sudo's password is the confirmation); idempotent;
                                     --dry-run changes nothing, --check reports the state (exit 0 only when installed and up to date), --refresh writes
                                     everything again (repairs a file changed by hand), --remove removes exactly what it installed and checks it. Once allowed in the default list, every trusted peer can suspend this machine
                                     \`install idle-suspend [--minutes <n>] [--rdp-minutes <n>] [--ssh-minutes <n>] [--wake-grace-minutes <n>]\` (Linux only): a root systemd timer (every 30 s, 1 min or 2 min from the smallest of the three minutes) that suspends this machine by itself after n minutes (default 30; 20 min of no input when an RDP connection is open, 20 min of no input on the tty of an ssh session; never within 5 min after a resume) with no
                                     machine peer connection, keyboard/mouse input idle (needs xprintidle), no machine request, low load, no sleep inhibitor and no keep-awake file; a disconnected desktop session does not count; decisions in the journal (journalctl -t machine-idle-suspend)
  join --resume [--timeout <seconds>] [--yes-final-code "<security code>"]   (quote the code: it has spaces)
                                     continue after Ctrl-C or a timeout with the saved token (posts a new
                                     candidacy when the previous one expired or was posted without uuid)
  audit verify [--active | --segment <firstSeq>] [--json]
                                     verify the audit log in full, segment by segment (the active file and every archive in <config dir>/audit-archive),
                                     the junctions between them and the seal entries; [ok]/[warn]/[fail] per segment, exit 0 clean, 1 broken. Read-only,
                                     no daemon and no passphrase needed. The chain cannot show a cut at the END of the newest segment (T-27)
  audit prune --keep <n> [--dry-run] [--yes]
                                     delete the oldest archived segments and keep the newest n (n >= 1, no default). Lists them, asks y/N (--yes for
                                     scripts), chains an \`audit-pruned\` entry in the log BEFORE deleting. Needs the daemon stopped. The daemon itself never deletes
  audit migrate [--dry-run]          cut an audit.log above 4 MiB into segments (the daemon does it by itself at start): no line is rewritten, the original
                                     sha256 is recorded in the archive folder. Needs the daemon stopped
  cli version                        installed version and the latest published one
  cli update                         install the latest published version now (even with autoUpdate: false in
                                     config.yml), then refresh the startup job and restart the daemon when it runs
                                     under it; a remote command still running is cut. A development build refuses.
                                     The daemon also checks at start and every 30 minutes (autoUpdate: false in
                                     <config dir>/config.yml turns that off)
  cli rollback                       reinstall the version that preceded the last update, then refresh and restart as update
  cli self-check [--quiet]           check the install (release version, Node >= 24, writable config dir, updater and
                                     app module; warns when the module is not registered with app-core, and about an old platform package left installed); run by the updater before it
                                     accepts an update. Exit 1 when a check fails
  cli logs [--follow | -f]           the updater and daemon log of today (<config dir>/logs)
  cli post-update                    run by the updater after an update: refresh the startup job when it exists and restart
                                     the daemon when it runs an older version (run it yourself when the updater says so)
  cli register [--force-register]    offer the admin page module to app-core now (the daemon does it at each start). Skipped (temp config dir): exit 0; failed or app-core not installed: exit 1 with the cause and the fix
                                     with one line on stderr, when the config dir is under the OS temporary folder (a probe or a test)
                                     unless APP_CORE_CONFIG_DIR names an isolated app-core folder; --force-register overrides

Administration (enrollment through the relay, or by files):
  admin login [<code>] [--relay <url>] [--force] [--full-access]
                                     without a code: shows a code to confirm in the relay console (Tokens page; MACHINE ADMIN:
                                     can approve machines, cannot manage tokens) and keeps the token in _secrets_/relay-admin.json;
                                     a relay that predates the machine-admin scope fails loudly (update it), nothing falls back to
                                     full access by itself. --full-access: the explicit opt-in to a FULL-ACCESS token (it can also
                                     manage tokens; a [warn] says so). With a code: claims a pairing code of the relay console
                                     (scripts; Tokens, Add token, Limited to scopes: machine-admin). A plain machine token is refused,
                                     and so is a FULL-ACCESS pairing unless --full-access is given with the code
  admin approve [<id>] [--relay <url>] [--days <n>] [--reject]
                                     without id: no pending candidacy says so; exactly ONE goes straight to its details; several are listed
                                     (id, name, host, address, age) and you pass the id;
                                     the details, then ask
                                     "approve this machine?" (y/N, terminal only, no way to skip it), type the admin
                                     passphrase, sign and send the approval, then print the SECURITY code of the new
                                     machine (25 digits): the one comparison. On the new machine it must read exactly the same; if not, run
                                     \`admin revoke\`. Then the other peers are told about the new machine through the
                                     relay (a failure is reported and exits 1, the approval stands; finish with
                                     \`admin distribute\`). --reject refuses a candidacy (no passphrase)
  admin revoke <machine>             revoke a trusted machine (name, alias, uuid or prefix): shows it, asks y/N,
                                     admin passphrase, installs the signed revocation, then (with the admin relay
                                     token) sends it to every other machine through the relay and removes the revoked
                                     machine from the relay. Without the token only THIS machine is updated, and a
                                     line says how to inform the others
  admin rename <machine> <new-name> rename a trusted machine WITHOUT enrolling it again: shows old -> new name and the uuid,
                                     asks y/N, admin passphrase, signs its registration again (same uuid and key, new name,
                                     serial + 1, same expiry; for THIS machine a new one with no expiry that renews its trust on every peer), trusts it here, then sends it (directly when online, else the relay inbox; with no admin relay token the offline ones are named) to
                                     every other machine and to the machine itself, which takes its new name. Policies, aliases
                                     and connection settings follow through the uuid; references by the OLD name stop working.
                                     A failed sending exits 1 and prints the retry: the same command with the new name twice
  admin alias set <alias> <machine>  NETWORK alias, signed by the admin and sent to every machine (box = thinkcentre resolves
                                     everywhere): asks y/N, admin passphrase. \`rm <alias>\` removes one, \`list\` shows them (no
                                     passphrase), \`send\` sends the stored list again (the retry of a failed sending). An alias
                                     is a label, never a right: it must not equal or look like a machine name or another alias.
  admin distribute <machine|uuid>    send again what an approval or a revocation sends: the peer documents of a trusted
                                     machine (to it and to each other peer), or the revocation of a machine revoked
                                     here (by uuid). Safe to run again: same ids, nothing duplicated. Admin passphrase
  admin distribute --policy <signed.json>
                                     send a policy signed earlier (admin sign-policy --out) to its target machine
  admin notify-to <machine>...       choose the machines that receive notices of the requests other peers hold or
                                     get refused on a machine (the Requests page shows them without a passphrase).
                                     Signs a list (admin passphrase) and sends it to every peer. Every distribution
                                     already sends the list [this machine] when none exists, so this is only needed to
                                     choose other machines. Information only: it grants nothing
  admin notify-to --list             show the machines that receive notices (no passphrase)
  admin forget-relay-record <machine|uuid>
                                     remove the record, the binding of the uuid to a token and the inbox of a machine on
                                     the relay (y/N, needs the admin relay token, no passphrase): the way to make room when
                                     the relay answers \`too_many_machines\` (the relay limit: 10 per token by default, configurable on the relay) at \`admin approve\`, for
                                     machines that are gone. A machine that comes back must run \`join --resume\` and be
                                     approved again; what waited in its inbox is gone (admin distribute sends it again).
                                     After a token change it is not needed: a new join and an approval rebind the uuid
  admin init [--generate] [--hint <text>]
                                     create the admin key on this machine. You choose its passphrase (hidden prompt, typed
                                     twice; at least 12 characters, 6 different, not only digits; below 20 a warning says a
                                     stolen machine could allow offline guessing, an encrypted copy of the key is on every
                                     machine). --generate, or an empty answer, makes a random one (100 bits, shown once). An optional hint
                                     (Enter = none, or --hint) is shown above every passphrase prompt on every machine
  admin block <machine> [--shell cmd|ps|bash|sh] [--reason <text>] [--out <file>] [--remove [--index <n>]] -- <command...>
                                     BLOCK one command on a machine (deny list): builds the next policy version (version 4: a machine older than the
                                     deny list refuses it and keeps its previous list), shows the difference, the allow entries it now refuses, the same
                                     text allowed under another shell and the size of the signed document (16 KiB), asks y/N and the admin passphrase,
                                     signs and sends it. A request that matches a block is refused at once with the entry and your --reason, never
                                     held, whatever is allowed. --remove (by text or --index <n>, the number shown under "Blocked" by \`admin allow
                                     <machine> --list\`) WIDENS what the machine can run. Max 50 blocks, reason 1-120 printable ASCII characters
  admin allow <machine> [--shell cmd|ps|bash|sh] [--times <n> | --for <duration> | --until <date>] [--renew] [--stdin text|json --stdin-chars <families> [--stdin-max <n>k]] [--out <file>] -- <command...>
  admin allow <machine> --prune-expired [--out <file>]
                                     sign the policy of a machine WITHOUT its expired entries and nothing else (y/N and passphrase as for an allow). Every
                                     allow already drops the expired entries before the 16 KiB check of the sealed document and says how many; this is for
                                     when you want to clean up without allowing anything. It only removes rights that no call can use any more.
                                     allow ONE command on a machine (for every trusted peer): builds the next policy
                                     version from the last one signed here, shows the difference, asks y/N and the admin
                                     passphrase, signs, and sends it through the relay inbox (or installs it here when the
                                     machine is this one; --out writes the signed file, the way without an admin relay
                                     token). Without --shell: this machine's platform, said. The command is exact (compared
                                     byte for byte) or a TYPED template: fixed words and <label:type> placeholders, a whole
                                     token or after a flag (--tail=<n:int(1,500)>). Types: int(min,max), duration(min,max)
                                     (30s 5m 2h 1d, at most 365 days), name (name(dot), name(max=N), at most 128), port,
                                     hexid(n), uuid, enum(a|b|c). Each type accepts a short whitelist of characters, nothing
                                     else; a value never starts with "-". Before the passphrase you read the template, the
                                     lifetime and two accepted and two refused examples (a sanity check, not a safeguard).
                                     Lifetime: permanent by default, --times N (1 to 10000 calls), --for <duration> (30m, 2h,
                                     7d, at most 365d) or --until <date> (2027-02-01 = end of that day UTC, or
                                     2027-02-01T18:00Z; at most 365 days away). Allowing an entry again with other limits
                                     replaces them ("limits updated"); --renew replaces an entry that is used up or expired even with the SAME limits and
                                     starts its counter again (the generation is signed: a version 2 policy). A typed entry on a program that cannot be made safe
                                     (sudo, git -c, orch add, ...) is signed with a loud [warn], never refused. An INPUT on stdin (decision 114): --stdin text|json declares that the command may receive a
                                     payload (data on its stdin, never on its command line), --stdin-max <n>k its size (default 64k, at most 512k) and --stdin-chars the
                                     characters it may contain, a mandatory whitelist: letters digits space punct, the explicit characters slash backslash dquote squote
                                     backquote semicolon ampersand pipe dollar lt gt at hash percent star plus equal tilde caret brace-open brace-close bracket-open
                                     bracket-close, json (the structure characters, implied by --stdin json, the payload must parse as strict JSON), and utf8-text (ANY
                                     text: accents, punctuation, quotes, spaces, line feeds; stands alone). NUL, other control characters except the line feed and bidi
                                     controls are always refused. The daemon judges the RAW bytes: JSON unicode escapes inside strings (backslash-u sequences, e.g. for NUL or a bidi control) are
                                     NOT interpreted, the receiving command decodes them and must validate its fields; zero-width and private-use characters are not refused by utf8-text. The policy is then version 3. A policy with
                                     a typed entry is version 2: a target that is not up to date refuses it (machine cli
                                     update there). --remove withdraws an entry by its text (--shell narrows it) or by
                                     --index <n>, the number \`machine allowed\` shows; several matches are listed, nothing is
                                     signed. --list shows what is allowed. Nothing widens without your signature
  admin sign-policy <draft.json> [--no-distribute]
                                     sign a policy draft after showing it (--out <file>, else stdout); with the admin relay
                                     token it is also sent to its target machine through the relay; without a token it exits 1
                                     (the target is NOT told) unless --no-distribute asks for the signed file alone (then it says so, exit 0)
  admin register <info.json> --out <bundle.json> [--days <n>] [--secret-from <bundle.json>]
                                     sign a machine's registration; the bundle holds a secret
  admin pin <admin.json>             trust the admin key of another machine
  admin invite [--minutes <1..15>] [--no-wait] | admin invite --close
                                     open the introduction window of this machine (daemon memory only, default and maximum 15 min): prints a 4-digit PIN ONCE (stderr) and the
                                     address; a new machine then runs \`machine join --via <host:port>\` and types the PIN; you run \`machine admin approve\`.
                                     No relay is needed. The PIN creates no right; the window closes at the first decision, after 3 wrong PINs, Ctrl-C, --close or the end of the time
  admin share-key --to <machine>[,<machine>...] [--resend]
                                     send the ENCRYPTED admin key to machines already enrolled (each confirmed by name, the passphrase
                                     typed once; there is no --all); the receiving machine keeps it pending until it accepts it
  admin key [list | accept <id> | reject <id> | reencrypt | measure]
                                     the encrypted admin key of this machine: the copies that wait, accept or reject one, re-encrypt
                                     the file (new passphrase of 20 characters or more, shared iteration count) before it is shared,
                                     time one unlock
  peer info [--out <file>]           this machine's public identity, to give to the admin
  peer import <bundle.json>          trust a peer from an admin-signed bundle
  peer connect <machine> [--type direct|ping-if-not-reachable-magic-packet] [--address <host:port>]...
                [--wake-mac <aa:bb:cc:dd:ee:ff>] [--wake-broadcast <ipv4>] [--wake-probe <s>] [--wake-wait <s>]
                [--wake-max-unicast <n>] [--wake-max-broadcast <n>] [--wake-connect-timeout <ms>] [--wake-settle <s>] [--wake-hedge <ms>]
                                     how THIS machine reaches a peer (stored in connections.json, no secret). --address pins
                                     addresses (up to 8) that win over the relay record. A MAC turns on the wake: a directed
                                     broadcast, a probe window, unicast to the peer address, a probe window, alternating, never more
                                     than --wake-max-unicast and --wake-max-broadcast (default 4 each, at most 8 each), the
                                     whole wait <= --wake-wait (default 90, 10 to 600), each probe window --wake-probe (default 5,
                                     1 to 60), each probe attempt (connect and handshake) --wake-connect-timeout (default 3000 ms, 200 to 10000), --wake-settle seconds of
                                     pause after the answer (default 0), --wake-hedge ms (default 500, 0 to 5000, 0 = off): the first
                                     packet leaves when the first attempt has not answered by then, while it goes on. Only toward the
                                     subnet this machine shares with the peer.
                                     A flag changes that value and keeps the others. UNVERIFIED on real hardware: tune per peer
  peer connect <machine> --shell cmd|ps|bash|sh | --no-shell
                                     the default shell of \`machine run <machine>\` on this machine (strict, shown by --show, removed by
                                     --no-shell or --remove). \`run\` uses --shell, else this default (said on stderr), else the platform
                                     of this machine (cmd on Windows, sh elsewhere)
  peer connect <machine> --show      the effective values, (default) marks what nobody set
  peer connect <machine> --remove    forget the settings of that peer
  wake <machine> [--address <host:port>] [--json]
                                     send the wake now (the same steps), wait for the peer to answer, print the measured time
                                     and a hint when the answer came late in a probe window. Exit 0 answers, 1 not. The 60 s cooldown
                                     between wakes applies to \`run --wake\` and \`ping --wake\`; this explicit command ignores it (the
                                     packet limits still apply)
  wake-info <machine>                checklist to prepare THE TARGET for Wake-on-LAN: what this machine knows (pinned address, MAC),
                                     the BIOS/UEFI and per-system settings (Linux ethtool and NetworkManager; macOS and Windows
                                     lines are marked UNVERIFIED), the machine-side requirements (suspend not shut down, daemon
                                     at login, same LAN), how to find the MAC, and the \`machine peer connect\` command to run here.
                                     Plain text, reads local files only, sends nothing. Exit 0, 3 unknown machine
  requests [--limit <n>] [--all-segments] [--json] the commands peers asked THIS machine to run that were refused because they are not allowed, grouped
                                     by machine, shell and command (count, first and last time), newest first, with the exact command that
                                     allows each (\`machine admin allow <this machine> ...\`, or \`machine policy allow ...\` in mode local).
                                     Read-only: reads this machine's audit.log (hash chain verified, a broken chain is a warning with its
                                     line), no daemon needed. A log cut into segments is read over the last 30 days unless --all-segments (said on stderr). A command the policy allows now is not listed. At most 100 groups (--limit)
  requests [<machine>] --deny <id> [--reason <text>]
                                     refuse a request a peer holds (\`run --wait\`), at once; its caller reads the reason. Without a machine: run it
                                     on the machine that holds the request (its daemon must run). With <machine>: from a machine named in the
                                     notice recipients of <machine> (\`machine admin notify-to\`), over the authenticated channel. No signature,
                                     no passphrase: only restricting
  requests [--full]                  the same, with the whole command (wrapped under its column) and the exact allow command of every row
                                     instead of the template; also for <machine>, --all and --history. --json is always complete
  requests --history [--peer <machine>] [--since <30m|2h|3d|date>] [--event run|refused|session|document] [--limit <n>] [--json]
                                     what happened here: runs (exit code, duration), refusals with their reason, session and document
                                     events; chronological, the last 50 by default (--limit up to 1000); --since 2026-11-20 or 3h
  requests <machine> [--limit <n>]   ADMIN machine only: ask that peer for its pending list over the authenticated channel (one read-only
                                     frame signed with the admin key: the passphrase is asked, nothing is run or changed on the peer; the
                                     peer audits it and allows 6 per minute). A peer that is too old says so: \`machine cli update\` there
  requests --all [--limit <n>]       the same for every trusted peer, one passphrase; a peer that cannot be reached is reported, the others
                                     are still shown (exit 1). Pending list only: the history of a machine is read on that machine
  log [--sent | --received] [--machine <name>] [--since <30m|2h|3d|date>] [--outcome <ran|refused|denied|deadline|timeout|connection-lost|error|unfinished>] [--text <word>] [--limit <n>] [--offset <n>] [--json]
                                     everything this machine SENT with \`machine run\` (to whom, the command as typed, when, how it ended) and
                                     RECEIVED (its audit log), as one list, newest first, 50 per page (--limit up to 500, --offset for the
                                     next page). Read-only, no daemon needed. The sent runs are kept in <config dir>/run-log/ (5 MiB per
                                     file, the newest 5 files); the output of a command and its environment are never stored
  log --follow | -f [--sent | --received] [--since <30m|2h|3d|date> [--limit <n>]] [--all] [--width <40-300>] [--json]
                                     like \`tail -f\`: prints each new entry of this machine's audit log (accepted and run with exit code and
                                     time, refused with its reason, held) and run log as it happens, ONE line each, never wider than the
                                     terminal (100 columns when the output is not a terminal; --width <n> forces it); --received only the
                                     audit log, --sent only the run log; --since shows the history first. Documents, sessions and notices are
                                     hidden unless --all. Starts from now; Ctrl+C stops (exit 0). Read-only, no daemon needed
  peer forget-record <peer>          forget the highest address record seq seen for ONE peer (y/N). Only after confirming
                                     out of band that the peer was reinstalled: it lifts the rollback check for that peer once
  policy install <signed.json>       install a policy for this machine: signed by the admin (mode admin, the default) or by the local policy key (mode local)
  policy local [enable [--hint <text>]]
                                     who manages the allow list of THIS machine. Bare: shows the mode. enable: this machine manages
                                     its own list with its own policy key and a LOCAL passphrase (typed twice, asked every time you
                                     change the list, nothing is cached); admin-signed policies are then refused and the list starts
                                     EMPTY. It never enrols a machine and never lifts a revocation: those stay with the admin
  policy allow [--shell <s>] [--peer <machine>] [--times <n> | --for <duration> | --until <date>] [--renew] -- <command>
                                     mode local: allow ONE command (exact, or a typed template, see admin allow) on THIS machine
                                     (difference, y/N, local passphrase, signed with the local key, installed here, no relay);
                                     --remove withdraws it (by text, or --index <n>); --peer edits the own list of one registered
                                     peer (a new list copies only the PERMANENT default entries and names the ones it leaves out);
                                     --list shows what is allowed with the calls left (read-only, no passphrase, any mode)
  policy block [--shell <s>] [--reason <text>] -- <command>
                                     mode local: BLOCK one command on THIS machine (exact, or typed): refused at once whatever the allow list says, never held
                                     (difference, y/N, local passphrase, signed with the local key, installed here); --remove withdraws it (by text or
                                     --index <n>) and WIDENS what runs here; the blocks are listed after the allowed entries by --list and \`machine allowed\`
  policy delegate                    mode local: give the list back to the admin (asks the local passphrase). The list becomes EMPTY
                                     until the admin signs one; the local key is archived next to its place

Options:
  --json                 machine-readable output
  --count <n>            rounds of machine ping <machine> (1 to 10, one second apart; min/avg/max)
  --relay <url>          relay for \`join\` and \`admin login\` (no default: required the first time, then the stored one is reused; https only, http on 127.0.0.1 for tests)
  --verbose              also show the candidacy code (join, setup, admin approve): internal by default, the admin machine recomputes
                         and checks it itself; the security code is the one to compare
  --prompt-timeout <s>   limit for every question to a person (y/N, passphrase, security code): 1 to 3600 s, default 120; on expiry the
                         question is cancelled, nothing is assumed and nothing is signed, pinned or revoked (join, admin approve|revoke|sign-policy|distribute|register|login)
  --out <file>           write a signed document or bundle to a file (--force to overwrite)
  --name <name>          machine name for init, join, setup when the identity is created (normalised: lowercase letters, digits, hyphens)
  --generate             random admin passphrase for admin init and setup (no question)
  --hint <text>          hint shown at every passphrase prompt, for admin init, setup and policy local enable (optional, max 80 printable ASCII characters, stored in clear in the key file: never write the passphrase in it)
  --config-dir <path>    configuration directory (default: MACHINE_CONFIG_DIR or ~/.config/machine)
  --help, -h             this help
  --version, -v          print the version of this build (stamped in a release bundle) and exit

A reference is a machine name, a network alias, a UUID or a unique UUID prefix of 4+ hex characters.
Everything after "--" in \`run\` is the command, sent exactly as written.

Exit codes: 0 ok, 1 failure (relay failures included, reason on stderr), 2 usage error, 3 unknown or ambiguous machine reference.
\`run\` returns the exit code of the remote command; its own failures (refused by the peer, unknown machine,
no connection) are 255 with the reason on stderr.
\`run --json\` prints exactly ONE document for every outcome (exit codes unchanged). A command that ran: type "result", code, message, id, exitCode (RAW, null when
timed out or cut), stdout, stderr, timedOut, truncated, outputNotUtf8, decodedFrom (only when converted from a code page), durationMs. A refusal or a failure of machine:
type "refused" or "error", code, message, exitCode null, empty output. Stable codes: ok, refused:not-allowed, refused:input-not-allowed, refused:input-too-large,
refused:input-chars, refused:input-format, refused:other, unreachable, timeout, denied, target-too-old, unknown-machine, usage, failed, refused:input-declaration-missing, refused:cannot-be-allowed, refused:deny-listed (a command its owner blocked, never held; shape pinned by tests).
`;

/** The revoked machines of `machine status`, apart from the peers: not trusted here, each with the uuid that names it for `forget-relay-record`. */
function revokedBlock(revoked: RevokedMachine[], nowSeconds: number): string[] {
  if (revoked.length === 0) return [];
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
  if (reenrolled.length === 0) return [];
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
  if (split !== -1) out.passthrough = argv.slice(split + 1);
  for (let i = 0; i < own.length; i++) {
    const a = own[i] as string;
    const valueOf = (flag: string): string => {
      const v = own[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${flag} needs a value`);
      return v;
    };
    if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--version' || a === '-v') out.version = true;
    else if (a === '--force') out.force = true;
    else if (a === '--resume') out.resume = true;
    else if (a === '--no-wait') out.noWait = true;
    else if (a === '--reject') out.reject = true;
    else if (a === '--auto-startup') out.autoStartup = true;
    else if (a === '--no-start') out.noStart = true;
    else if (a === '--no-distribute') out.noDistribute = true;
    else if (a === '--yes') out.yes = true;
    else if (a === '--active') out.active = true;
    else if (a === '--keep') out.keep = valueOf('--keep');
    else if (a === '--segment') out.segment = valueOf('--segment');
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--check') out.check = true;
    else if (a === '--refresh') out.refresh = true;
    else if (a === '--full-access') out.fullAccess = true;
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--verbose') out.verbose = true;
    else if (a === '--generate') out.generate = true;
    else if (a === '--list') out.list = true;
    else if (a === '--remove') out.remove = true;
    else if (a === '--renew') {
      out.renew = true;
    }
    else if (a === '--prune-expired') out.pruneExpired = true;
    else if (a === '--follow' || a === '-f') out.follow = true;
    else if (a === '--log') out.log = true;
    else if (a === '--force-register') out.forceRegister = true;
    else if (a === '--history') out.history = true;
    else if (a === '--all') out.all = true;
    else if (a === '--width') out.width = valueOf('--width');
    else if (a === '--since') out.since = valueOf('--since');
    else if (a === '--event') out.event = valueOf('--event');
    else if (a === '--limit') out.limit = valueOf('--limit');
    else if (a === '--sent') out.sent = true; // run-log
    else if (a === '--received') out.received = true; // run-log
    else if (a === '--machine') out.machine = valueOf('--machine'); // run-log
    else if (a === '--outcome') out.outcome = valueOf('--outcome'); // run-log
    else if (a === '--text') out.text = valueOf('--text'); // run-log
    else if (a === '--offset') out.offset = valueOf('--offset'); // run-log
    else if (a === '--full') out.full = true;
    else if (a === '--all-segments') out.allSegments = true;
    else if (a === '--wait') out.wait = valueOf('--wait');
    else if (a === '--on-refusal') out.onRefusal = valueOf('--on-refusal');
    else if (a === '--reset') out.reset = true;
    else if (a === '--per-peer') out.perPeer = valueOf('--per-peer');
    else if (a === '--per-machine') out.perMachine = valueOf('--per-machine');
    else if (a === '--deny') {
      // `machine admin allow-set <machine> <set-id> --deny` is a flag; `machine requests --deny <id>` takes the id of a held request.
      if (out.positional[0] === 'admin' && out.positional[1] === 'allow-set') out.denySet = true;
      else out.deny = valueOf('--deny');
    } else if (a === '--entries') out.entries = valueOf('--entries');
    else if (a === '--aliases') out.aliasPicks = valueOf('--aliases');
    else if (a === '--all-entries') out.allEntries = true;
    else if (a === '--reason') out.reason = valueOf('--reason');
    else if (a === '--timeout') out.timeout = valueOf('--timeout');
    else if (a === '--minutes') out.minutes = valueOf('--minutes');
    else if (a === '--rdp-minutes') out.rdpMinutes = valueOf('--rdp-minutes');
    else if (a === '--ssh-minutes') out.sshMinutes = valueOf('--ssh-minutes');
    else if (a === '--wake-grace-minutes') out.wakeGraceMinutes = valueOf('--wake-grace-minutes');
    else if (a === '--prompt-timeout') out.promptTimeout = valueOf('--prompt-timeout');
    else if (a === '--yes-final-code') {
      // The security code has five groups of five digits: typed without quotes the shell splits it, the groups are one value again.
      let code = valueOf('--yes-final-code');
      while (/^\d{5}$/.test(code.split(' ').at(-1) as string) && /^\d{5}$/.test(own[i + 1] ?? '')) code += ` ${own[++i] as string}`;
      out.yesFinalCode = code;
    }
    else if (a === '--name') out.name = valueOf('--name');
    else if (a === '--hint') out.hint = valueOf('--hint');
    else if (a === '--to') out.to = valueOf('--to');
    else if (a === '--resend') out.resend = true;
    else if (a === '--via') out.via = valueOf('--via');
    else if (a === '--close') out.closeWindow = true;
    else if (a === '--peer') out.peer = valueOf('--peer');
    else if (a === '--why') out.why = valueOf('--why');
    else if (a === '--explain-pattern') out.explainPattern = valueOf('--explain-pattern');
    else if (a === '--manifest') out.manifest = valueOf('--manifest');
    else if (a === '--status') out.batchStatus = true;
    else if (a === '--withdraw') out.withdraw = valueOf('--withdraw');
    else if (a === '--ttl') out.ttl = valueOf('--ttl');
    else if (a === '--stdin') out.stdin = valueOf('--stdin');
    else if (a === '--stdin-format') out.stdinFormat = valueOf('--stdin-format');
    else if (a === '--stdin-max') out.stdinMax = valueOf('--stdin-max');
    else if (a === '--stdin-chars') out.stdinChars = valueOf('--stdin-chars');
    else if (a === '--times' || a === '--for' || a === '--until' || a === '--index') {
      // The lifetime of an allowed entry and the number of --remove --index: the value is validated by the command that uses it.
      out[a.slice(2) as 'times' | 'for' | 'until' | 'index'] = valueOf(a);
    }
    else if (a === '--out') out.out = valueOf('--out');
    else if (a === '--policy') out.policy = valueOf('--policy');
    else if (a === '--address') {
      const v = valueOf('--address');
      out.addressList.push(v);
      out.address ??= v;
    } else if (a === '--wake') out.wake = true;
    else if (a === '--no-wake') out.noWake = true;
    else if (a === '--show') out.show = true;
    else if (a === '--no-shell') out.noShell = true;
    else if (a === '--type') out.type = valueOf('--type');
    else if (a === '--wake-mac') out.wakeMac = valueOf('--wake-mac');
    else if (a === '--wake-broadcast') out.wakeBroadcast = valueOf('--wake-broadcast');
    else if (a === '--wake-probe') out.wakeProbe = valueOf('--wake-probe');
    else if (a === '--wake-wait') out.wakeWait = valueOf('--wake-wait');
    else if (a === '--wake-max-unicast') out.wakeMaxUnicast = valueOf('--wake-max-unicast');
    else if (a === '--wake-max-broadcast') out.wakeMaxBroadcast = valueOf('--wake-max-broadcast');
    else if (a === '--wake-connect-timeout') out.wakeConnectTimeout = valueOf('--wake-connect-timeout');
    else if (a === '--wake-settle') out.wakeSettle = valueOf('--wake-settle');
    else if (a === '--wake-hedge') out.wakeHedge = valueOf('--wake-hedge');
    else if (a === '--count') out.count = valueOf('--count');
    else if (a === '--shell') out.shell = valueOf('--shell');
    else if (a === '--days') out.days = valueOf('--days');
    else if (a === '--secret-from') out.secretFrom = valueOf('--secret-from');
    else if (a === '--peer-port') out.peerPort = valueOf('--peer-port');
    else if (a === '--api-port') out.apiPort = valueOf('--api-port');
    else if (a === '--peer-host') out.peerHost = valueOf('--peer-host');
    else if (a === '--advertise') out.advertise.push(valueOf('--advertise'));
    else if (a === '--relay') out.relay = valueOf('--relay');
    else if (a === '--config-dir') out.configDir = valueOf('--config-dir');
    else if (a === '--passphrase' || a.startsWith('--passphrase=')) {
      throw new UsageError('a passphrase is never accepted as an argument (it would stay in your shell history and in the process list): it is typed at the prompt');
    } else if (a.startsWith('--')) {
      // A candidacy id is 128 random bits in base64url: one in 4096 starts with "--". After `admin approve` it is kept as the id; the command refuses it when no pending candidacy matches.
      if (out.positional[0] === 'admin' && out.positional[1] === 'approve' && out.positional.length === 2 && /^--[A-Za-z0-9_-]+$/.test(a)) {
        out.optionLike.push(a);
        out.positional.push(a);
      } else throw new UsageError(`unknown option "${a}": see \`machine --help\``);
    } else out.positional.push(a);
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
    if (log === undefined) log = parsed.help || parsed.version || helpRequest(parsed.positional, parsed.help) !== undefined ? undefined : openCliLog(resolveConfigDir(parsed.configDir, env), argv, io.stderr);
  } catch {
    log = io.log;
  }
  if (log === undefined) return runCommandLine(argv, io, env);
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
    io.stderr(`[fail] ${(e as Error).message}\n`);
    return EXIT.usage;
  }
  // `--help`, `help`, `<group> help`, `help <group>`, `<group> <sub> --help`: no configuration directory, nothing logged.
  const help = helpRequest(args.positional, args.help);
  if (help !== undefined) {
    if (help.kind === 'error') {
      io.stderr(`[fail] ${help.message}\n`);
      return EXIT.usage;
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
    io.stderr(`[fail] no command given\n\n${HELP}`);
    return EXIT.usage;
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

  // Commands that take no positional argument refuse one instead of silently ignoring a typo.
  const maxPositional: Record<string, number> = { init: 0, status: 0, list: 0, daemon: 0, stop: 0, resolve: 1, join: 1, setup: 1, ping: 1, wake: 1, 'wake-info': 1, allowed: 1, requests: 1, 'run-defaults': 0, 'hold-limits': 0, log: 0, install: 1, 'batch-allow': 1 }; // run-log
  const allowed = maxPositional[command];
  if (allowed !== undefined && rest.length > allowed) {
    return fail(`unexpected argument "${rest[allowed]}" for \`machine ${command}\`: see \`machine --help\``, EXIT.usage);
  }
  const policyAllow = command === 'policy' && rest[0] === 'allow';
  // The deny list (deny-list.md): `machine admin block` and `machine policy block`. A block has no lifetime, no input and no peer list (DL-2, DL-4, DL-5), and no --list (the lists show it).
  const blockCommand = (command === 'admin' || command === 'policy') && rest[0] === 'block';
  if (blockCommand) {
    const blockProblem = blockFlagProblem(command, args);
    if (blockProblem !== undefined) return fail(blockProblem, EXIT.usage);
  }
  if (args.passthrough.length > 0 && command !== 'run' && !(command === 'admin' && rest[0] === 'allow') && !policyAllow && !blockCommand && !((command === 'admin' || command === 'policy') && rest[0] === 'cmd-alias')) {
    return fail('"--" is only used by `machine run`, `machine admin allow`, `machine policy allow`, `machine admin block` and `machine policy block` (it introduces the command line)', EXIT.usage);
  }
  const peerConnect = command === 'peer' && rest[0] === 'connect';
  if (args.via !== undefined && command !== 'join') return fail('--via only applies to `machine join`: `machine join --via <host:port>` enrolls through a machine of the network (see `machine join --help`)', EXIT.usage);
  if (args.log && command !== 'join') return fail('--log only applies to `machine join --log` (the last lines of the join diagnostic log); `machine log` is the activity log of this machine', EXIT.usage);
  if (args.closeWindow === true && !(command === 'admin' && rest[0] === 'invite')) return fail('--close only applies to `machine admin invite --close`: it closes the introduction window of this machine', EXIT.usage);
  if ((args.to !== undefined || args.resend) && !(command === 'admin' && rest[0] === 'share-key')) {
    return fail(`${args.to !== undefined ? '--to' : '--resend'} only applies to \`machine admin share-key\`: see \`machine admin share-key --help\``, EXIT.usage);
  }
  if ((args.list || args.remove) && !(command === 'admin' && (rest[0] === 'allow' || (rest[0] === 'notify-to' && args.list && !args.remove))) && !policyAllow && !(blockCommand && args.remove && !args.list) && !(peerConnect && args.remove && !args.list) && !(command === 'install' && args.remove && !args.list)) {
    return fail('--list and --remove only apply to `machine admin allow` and `machine policy allow` (`machine admin allow <machine> --list`, `machine policy allow --remove -- <command>`); --remove also applies to `machine peer connect <machine> --remove`', EXIT.usage);
  }
  const installProblem = installFlagProblem(command, rest, args);
  if (installProblem !== undefined) {
    return fail(installProblem, EXIT.usage);
  }
  const adminAllow = command === 'admin' && rest[0] === 'allow';
  const adminAllowSet = command === 'admin' && rest[0] === 'allow-set';
  if ((args.entries !== undefined || args.aliasPicks !== undefined || args.allEntries === true || args.denySet === true) && !adminAllowSet) {
    return fail('--entries, --aliases, --all-entries and --deny (of a set) only apply to `machine admin allow-set <machine> <set-id>` (`machine requests <machine>` lists the sets and their entries; `machine requests --deny <id>` takes the id of a held request)', EXIT.usage);
  }
  const lifetimeFlags: Array<[string, string | undefined]> = [['--times', args.times], ['--for', args.for], ['--until', args.until]];
  const lifetimeFlag = lifetimeFlags.find(([, v]) => v !== undefined);
  // `machine run` also takes --times and --for (and --why): what the CALLER asks of the owner of a held request (the owner decides, decision 96). --until is not a request.
  const runAsk = command === 'run' && args.until === undefined;
  if (lifetimeFlag !== undefined && !adminAllow && !adminAllowSet && !policyAllow && !runAsk) {
    return fail(`${lifetimeFlag[0]} only applies to \`machine admin allow\`, \`machine admin allow-set\` and \`machine policy allow\` (the lifetime of an allowed entry: permanent by default, --times N, --for <duration> or --until <date>) and to \`machine run\` (what you ask its owner for: --times, --for, --why; the owner decides)`, EXIT.usage);
  }
  const allowCommand = adminAllow || policyAllow;
  if (args.stdin !== undefined && command !== 'run' && !allowCommand) {
    return fail('--stdin only applies to `machine run` (--stdin <file|->: the payload for the stdin of the command) and to `machine admin allow` / `machine policy allow` (--stdin text|json: the input the entry accepts)', EXIT.usage);
  }
  if (args.stdinFormat !== undefined && command !== 'run') {
    return fail('--stdin-format only applies to `machine run` (with --stdin <file|->: the rule you declare for your payload, with --stdin-chars and --stdin-max); the format of an allow entry is `--stdin text|json` of `machine admin allow` and `machine policy allow`', EXIT.usage);
  }
  if ((args.stdinMax !== undefined || args.stdinChars !== undefined) && !(allowCommand && args.stdin !== undefined) && command !== 'run') {
    return fail('--stdin-max and --stdin-chars declare the input of an entry: they only apply to `machine admin allow` and `machine policy allow` together with --stdin text|json, and to `machine run` (with --stdin <file|-> and --stdin-format: the rule you declare for your payload) (for example `machine admin allow <machine> --stdin json --stdin-chars letters+digits+space -- <command>`)', EXIT.usage);
  }
  if (allowCommand && args.stdin !== undefined && (args.list || args.remove)) {
    return fail('--stdin declares the input of an entry you allow: it cannot be combined with --list or --remove', EXIT.usage);
  }
  if (args.manifest !== undefined && command !== 'batch-allow') {
    return fail('--manifest only applies to `machine batch-allow` (the JSON document of the commands a tool needs: `machine batch-allow <machine> --manifest manifest.json --check`)', EXIT.usage);
  }
  if ((args.batchStatus === true || args.withdraw !== undefined || args.ttl !== undefined) && command !== 'batch-allow') {
    return fail('--status, --withdraw and --ttl only apply to `machine batch-allow` (`machine batch-allow <machine> --manifest <file|-> --status`, `--withdraw <set-id>`, `--ttl 10m..7d`)', EXIT.usage);
  }
  // `batch-allow` takes --why and --wait too: its own command checks them.
  if (args.why !== undefined && command !== 'run' && command !== 'batch-allow') {
    return fail('--why only applies to `machine run` (the reason you give the owner of the target when your command is held: `machine run <machine> --why "rerun after the fix" -- <command>`)', EXIT.usage);
  }
  if (args.explainPattern !== undefined && command !== 'run') {
    return fail('--explain-pattern only applies to `machine run` (offline: it prints the typed template that would cover a command, nothing is sent: `machine run --explain-pattern "task list -p ab6b11a2"`)', EXIT.usage);
  }
  if (lifetimeFlag !== undefined && (args.list || args.remove)) {
    return fail(`${lifetimeFlag[0]} sets the lifetime of an entry you allow: it cannot be combined with --list or --remove`, EXIT.usage);
  }
  if (args.pruneExpired === true) {
    if (!adminAllow) {
      return fail('--prune-expired only applies to `machine admin allow <machine> --prune-expired` (it signs the policy of that machine without its expired entries and changes nothing else)', EXIT.usage);
    }
    const clash = args.list ? '--list' : args.remove ? '--remove' : args.renew ? '--renew' : lifetimeFlag !== undefined ? lifetimeFlag[0] : args.stdin !== undefined ? '--stdin' : args.passthrough.length > 0 ? 'a command' : undefined;
    if (clash !== undefined) {
      return fail(`--prune-expired signs the policy without its expired entries and changes nothing else: it cannot be combined with ${clash}`, EXIT.usage);
    }
  }
  if (args.renew && !adminAllow && !policyAllow) {
    return fail('--renew only applies to `machine admin allow` and `machine policy allow` (it replaces an entry that is used up or expired, even with the same limits, and starts its counter again)', EXIT.usage);
  }
  if (args.renew && (args.list || args.remove)) {
    return fail('--renew replaces an entry you allow (its counter starts again): it cannot be combined with --list or --remove', EXIT.usage);
  }
  if (args.index !== undefined && !((adminAllow || policyAllow || blockCommand) && args.remove)) {
    return fail('--index only applies to `machine admin allow <machine> --remove --index <n>`, `machine policy allow --remove --index <n>` and the same of `machine admin block` / `machine policy block` (<n> is the number `machine allowed` shows before the entry)', EXIT.usage);
  }
  if (args.peer !== undefined && !policyAllow && command !== 'requests') {
    return fail('--peer only applies to `machine policy allow` (`machine policy allow --peer <machine> -- <command>` edits the own list of a peer) and to `machine requests --history`', EXIT.usage);
  }
  if (args.all === true && command === 'admin' && rest[0] === 'share-key') {
    return fail('unknown option "--all" for `machine admin share-key`: there is no --all, every machine that receives a copy is named with --to', EXIT.usage);
  }
  const requestsOptions: Array<[string, unknown]> = [['--history', args.history], ['--all', args.all], ['--since', args.since], ['--event', args.event], ['--limit', args.limit], ['--full', args.full], ['--all-segments', args.allSegments]];
  const requestsOption = requestsOptions.find(([, v]) => v !== undefined);
  if (requestsOption !== undefined && command !== 'requests' && command !== 'log') { // run-log: --since and --limit are shared with `machine log`
    return fail(`${requestsOption[0] as string} only applies to \`machine requests\` (the requests refused by this machine: pending list, or --history)`, EXIT.usage);
  }
  // run-log: the filters of `machine log` belong to it alone, and it takes none of the `requests` ones
  const logFlagProblem = logOnlyFlagProblem(command, args);
  if (logFlagProblem !== undefined) {
    return fail(logFlagProblem, EXIT.usage);
  }
  if (args.wait !== undefined && command !== 'run' && command !== 'run-defaults' && command !== 'batch-allow') {
    return fail('--wait only applies to `machine run` (`machine run <machine> --wait 10m -- <command>` keeps the request open on the target while its owner allows or denies it, 10 s to 60 min) and to `machine run-defaults --wait 10m` (the duration used when nothing is typed)', EXIT.usage);
  }
  if (args.onRefusal !== undefined && command !== 'run' && command !== 'run-defaults') {
    return fail('--on-refusal only applies to `machine run` and `machine run-defaults` (wait | fail: what to do when the target does not allow the command yet)', EXIT.usage);
  }
  if (args.reset === true && command !== 'run-defaults' && command !== 'hold-limits') {
    return fail('--reset only applies to `machine run-defaults` (it deletes the machine setting of `machine run`) and `machine hold-limits` (it deletes the hold limits setting)', EXIT.usage);
  }
  if ((args.perPeer !== undefined || args.perMachine !== undefined) && command !== 'hold-limits') {
    return fail('--per-peer and --per-machine only apply to `machine hold-limits` (how many requests this machine holds for the `run --wait` of its peers)', EXIT.usage);
  }
  // --no-wait belongs to join (its own wait for the admin) and to run (do not wait for the target's owner); setup and admin approve refuse it themselves.
  if (args.noWait && !(command === 'join' || command === 'setup' || command === 'run' || (command === 'admin' && (rest[0] === 'approve' || rest[0] === 'invite')))) {
    return fail(command === 'run-defaults'
      ? '--no-wait is a flag of one `machine run`; to make every run fail at once use `machine run-defaults --on-refusal fail`'
      : '--no-wait only applies to `machine run` (fail at once instead of waiting for the owner of the target), `machine join` , `machine admin approve` and `machine admin invite`', EXIT.usage);
  }
  if (args.deny !== undefined && command !== 'requests') {
    return fail('--deny only applies to `machine requests` (`machine requests --deny <id> [--reason <text>]` refuses a request a peer holds; the id is shown by `machine requests`)', EXIT.usage);
  }
  if (args.deny !== undefined && args.all === true) {
    return fail('--deny names ONE request: `machine requests --deny <id>` on the machine that holds it, or `machine requests <machine> --deny <id>` from a machine that receives its request notices; it cannot be combined with --all', EXIT.usage);
  }
  if (args.deny !== undefined && rest.length > 1) {
    return fail('--deny takes one machine at most: `machine requests <machine> --deny <id> [--reason <text>]` (the machine that holds the request)', EXIT.usage);
  }
  if (args.reason !== undefined && args.deny === undefined && !blockCommand && !adminAllowSet) {
    return fail('--reason only applies to `machine requests --deny <id>` (the text the agent reads in the refusal) and to `machine admin block` / `machine policy block` (why the command is blocked: the caller reads it)', EXIT.usage);
  }
  if (args.wake && args.noWake) return fail('--wake and --no-wake cannot be combined: --wake forces the wake of a peer that cannot be reached, --no-wake forbids it', EXIT.usage);
  if ((args.wake || args.noWake) && command !== 'run' && command !== 'ping' && command !== 'batch-allow') {
    return fail(`${args.wake ? '--wake' : '--no-wake'} only applies to \`machine run\`, \`machine batch-allow\` and \`machine ping\` (it wakes the peer when it cannot be reached; \`machine wake <machine>\` wakes it now)`, EXIT.usage);
  }
  if (!peerConnect) {
    const settings: Array<[string, unknown]> = [['--show', args.show || undefined], ['--no-shell', args.noShell || undefined], ['--type', args.type], ['--wake-mac', args.wakeMac], ['--wake-broadcast', args.wakeBroadcast], ['--wake-probe', args.wakeProbe], ['--wake-wait', args.wakeWait], ['--wake-max-unicast', args.wakeMaxUnicast], ['--wake-max-broadcast', args.wakeMaxBroadcast], ['--wake-connect-timeout', args.wakeConnectTimeout], ['--wake-settle', args.wakeSettle], ['--wake-hedge', args.wakeHedge]];
    const used = settings.find(([, v]) => v !== undefined);
    if (used) return fail(`${used[0]} only applies to \`machine peer connect\` (\`machine peer connect <machine> ...\` sets how this machine reaches a peer: pinned addresses, Wake-on-LAN)`, EXIT.usage);
    if (args.addressList.length > 1) return fail('--address can be given only once here (the several-address form is `machine peer connect <machine> --address <host:port> --address <host:port>`)', EXIT.usage);
  }
  if (args.generate && !(command === 'setup' || (command === 'admin' && rest[0] === 'init'))) {
    return fail('--generate only applies to `machine admin init` and `machine setup` (a random admin passphrase instead of a chosen one)', EXIT.usage);
  }

  if (args.hint !== undefined) {
    if (!(command === 'setup' || (command === 'admin' && rest[0] === 'init') || (command === 'policy' && rest[0] === 'local' && rest[1] === 'enable'))) return fail('--hint only applies to `machine admin init`, `machine setup` and `machine policy local enable` (a hint shown at every passphrase prompt)', EXIT.usage);
    // The rules that do not depend on the passphrase fail now, before anything is asked.
    const problem = checkHint(args.hint);
    if (!problem.ok) return fail(`--hint: ${problem.message}`, EXIT.usage);
  }
  // --policy is a signed file for `admin distribute --policy <file>` and admin|local for join and setup (decision 70): nowhere else.
  if (args.policy !== undefined && !(command === 'join' || command === 'setup' || (command === 'admin' && rest[0] === 'distribute'))) {
    return fail('--policy only applies to `machine join` and `machine setup` (--policy admin|local: who manages the allow list of this machine) and to `machine admin distribute --policy <signed.json>`', EXIT.usage);
  }
  if (args.policy !== undefined && (command === 'join' || command === 'setup') && args.policy !== 'admin' && args.policy !== 'local') {
    return fail(`--policy must be "admin" (the admin signs the allow list, the default) or "local" (this machine manages its own), got "${args.policy}"`, EXIT.usage);
  }
  if (args.count !== undefined && command !== 'ping') return fail('--count only applies to `machine ping <machine>` (the number of rounds, 1 to 10)', EXIT.usage);
  if (args.advertise.length > 0 && command !== 'daemon') return fail('--advertise only applies to `machine daemon` (it chooses the addresses the daemon publishes in its address record)', EXIT.usage);
  // --verbose is accepted on every command: it only changes what out.detail mirrors on stderr (the candidacy code of join, setup and admin approve is shown by it too).
  if (args.quiet && command !== 'cli') return fail('--quiet only applies to `machine cli self-check`', EXIT.usage);
  if (args.forceRegister && command !== 'cli') return fail('--force-register only applies to `machine cli register`', EXIT.usage);
  if (args.width !== undefined && !(command === 'log' && args.follow)) {
    return fail('--width only applies to `machine log --follow` (the columns the rows are fitted to, 40 to 300)', EXIT.usage);
  }
  if ((args.keep !== undefined || args.segment !== undefined || args.active) && command !== 'audit') return fail('--keep, --segment and --active only apply to `machine audit` (prune --keep <n>, verify --segment <firstSeq> or --active)', EXIT.usage);
  if (args.follow && command !== 'cli' && command !== 'log') return fail('--follow only applies to `machine log` (the live stream of the activity of this machine) and `machine cli logs` (the updater and daemon log)', EXIT.usage);
  if (args.fullAccess && !(command === 'admin' && rest[0] === 'login')) {
    return fail('--full-access only applies to `machine admin login` (a FULL-ACCESS token, which can also manage tokens; without it the admin token is limited to machine rights)', EXIT.usage);
  }
  if (args.noDistribute && !(command === 'admin' && rest[0] === 'sign-policy')) {
    return fail('--no-distribute only applies to `machine admin sign-policy`: it signs the policy for a file only, without telling the target machine', EXIT.usage);
  }
  if (args.noStart) {
    const forEnable = command === 'startup' && rest[0] === 'enable';
    if (!forEnable && command !== 'join' && command !== 'setup') {
      return fail('--no-start only applies to `machine startup enable`, `machine join` and `machine setup` (with --auto-startup): it registers the startup job without starting the daemon now', EXIT.usage);
    }
    if (!forEnable && !args.autoStartup) return fail('--no-start on `machine join` and `machine setup` only has a meaning with --auto-startup (without it no startup job is created and no daemon is started)', EXIT.usage);
  }
  if (args.autoStartup && command !== 'join' && command !== 'setup') return fail('--auto-startup only applies to `machine join` and `machine setup` (to start machine at login by itself, run `machine startup enable`)', EXIT.usage);

  if (args.promptTimeout !== undefined) {
    const seconds = Number(args.promptTimeout);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_PROMPT_TIMEOUT_SECONDS) {
      return fail(`--prompt-timeout must be a whole number of seconds from 1 to ${MAX_PROMPT_TIMEOUT_SECONDS}, got "${args.promptTimeout}"`, EXIT.usage);
    }
    // Refused rather than silently ignored: a command that never prompts has nothing to limit.
    const prompts = command === 'join' || command === 'setup' || (command === 'requests' && (rest.length > 0 || args.all === true)) || (command === 'admin' && ['init', 'allow', 'allow-set', 'approve', 'revoke', 'alias', 'sign-policy', 'distribute', 'notify-to', 'register', 'login', 'forget-relay-record', 'block', 'cmd-alias', 'key', 'share-key'].includes(rest[0] ?? '') || (command === 'peer' && rest[0] === 'forget-record') || (command === 'policy' && (rest[0] === 'allow' || rest[0] === 'block' || rest[0] === 'cmd-alias' || rest[0] === 'delegate' || (rest[0] === 'local' && rest[1] === 'enable'))));
    if (!prompts) return fail('--prompt-timeout only applies to the commands that ask a question: join, setup, admin init, admin approve, admin allow, admin revoke, admin rename, admin alias, admin sign-policy, admin distribute, admin register, admin login, admin forget-relay-record, admin block, policy allow, policy block, policy delegate, policy local enable, requests <machine>', EXIT.usage);
  }

  // `machine policy` alone: no read-only view of the policy exists, so the help of the group (decision 66). Needs no configuration directory.
  if (command === 'policy' && rest.length === 0) {
    io.stdout(groupHelpText('policy'));
    return EXIT.ok;
  }

  try {
    const configDir = resolveConfigDir(args.configDir, env);
    const ctx: CommandContext = { args, rest, io, configDir, env, fail: failPlain, emit, out };

    // Offline and read-only: before the update notice and the leftover warnings, so that its stdout and stderr hold nothing else (a tool reads them in its tests).
    if (command === 'batch-allow') return await runBatchAllow(ctx);

    // The result of a background update, once, on stderr. Not for `daemon` (it reads the state for its update-loop guard) nor `cli` (the updater and post-update).
    if (command !== 'daemon' && command !== 'cli') printUpdateNotice(configDir, io.cliMeta?.version ?? appVersion(), io.stderr);
    // Local aliases were removed: an old state.json is ignored, kept, and named once per command run (cli.test.ts, localAliasLeftover.test.ts).
    warnLocalAliasLeftover(configDir, io.stderr);

    if (command === 'init') {
      // Optional: `machine join` and `machine setup` create the identity themselves. The name comes from --name or from the computer name.
      const choice = chooseMachineName(args.name, io.hostname);
      const m = initMachine(configDir, choice.name);
      if (choice.note !== undefined) out.progress(choice.note);
      out.detail(`init: uuid ${m.uuid}`);
      emit({ uuid: m.uuid, name: m.name }, `[ok] initialized "${m.name}"\n` + nextBlock([['machine setup <relay>', 'on the first machine of the network'], ['machine join <relay>', 'on the others']]));
      return EXIT.ok;
    }

    if (command === 'daemon') {
      const number = (value: string | undefined, flag: string): number | undefined => {
        if (value === undefined) return undefined;
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0 || n > 65535) throw new UsageError(`${flag} must be a port number (0 to 65535), got "${value}"`);
        return n;
      };
      const peerPort = number(args.peerPort, '--peer-port');
      const apiPort = number(args.apiPort, '--api-port');
      // Validated before anything starts: a typo must not cost a daemon that publishes the wrong addresses.
      let advertise: ReturnType<typeof parseAdvertise>;
      try {
        advertise = parseAdvertise(args.advertise);
      } catch (e) {
        throw new UsageError((e as Error).message);
      }
      const daemon = await startMachineDaemon(configDir, {
        ...(advertise.length > 0 ? { advertise } : {}),
        version: appVersion(),
        ...(apiPort !== undefined ? { port: apiPort } : {}),
        ...(peerPort !== undefined ? { peerPort } : {}),
        ...(args.peerHost ? { peerHost: args.peerHost } : {}),
        log: (line) => io.stderr(`[machine] ${line}\n`),
        // The real daemon runs LAN discovery (lan-discovery.md); the in-process daemons of the tests do not unless they ask (they would open a real UDP socket).
        discovery: { ...(io.discoveryEnv ?? {}) },
      });
      const bind = peerBindNotice({ host: args.peerHost ? args.peerHost : DEFAULT_PEER_HOST, explicit: Boolean(args.peerHost) });
      io.stdout(`[ok] machine daemon: local API 127.0.0.1:${daemon.port}, peers on ${bind.host}:${daemon.peerPort} (config ${configDir})\n`);
      if (bind.warning !== undefined) {
        io.stderr(`${bind.warning}\n`);
      }
      await daemon.stopped;
      return EXIT.ok;
    }

    if (command === 'startup') return await runStartupCommand(ctx);
    if (command === 'install') {
      return await runInstallCommand(ctx);
    }
    if (command === 'cli') return await runCliMeta(ctx);
    if (command === 'audit') return await runAuditCommand(ctx);
    if (command === 'wake') return await runWake(ctx);
    if (command === 'wake-info') return runWakeInfo(ctx);
    if (command === 'run-defaults') {
      return runRunDefaults(ctx);
    }
    if (command === 'hold-limits') {
      return runHoldLimits(ctx);
    }
    if (command === 'discovery') return await runDiscovery(ctx);
    if (command === 'log') return args.follow ? await runActivityFollow(ctx) : runActivityLog(ctx); // run-log
    // `machine requests` reads this machine's audit log; `requests <machine>` and `--all` ask the peers (admin machine, handled with the network commands).
    if (command === 'requests' && (rest.length === 0 || args.deny !== undefined) && args.all !== true) return await runRequests(ctx);

    // Bare group (decision 66): `machine peer` shows what `machine list` shows.
    const bareView = command === 'peer' && rest.length === 0;
    const effective = bareView ? 'list' : command;
    if (!bareView) {
      const handled = await runNetworkCommand(command, ctx);
      if (handled !== undefined) return handled;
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
        if (await client.isRunning()) return fail('the daemon did not stop within 5 seconds: end it with `orch kill machine` if orch runs it (`orch stop` would stop the orch daemon, not this job)');
        emit({ stopped: true }, '[ok] daemon stopped\n');
        return EXIT.ok;
      }
      case 'status': {
        const r = (await client.send('status')) as StatusAnswer | NotInitialized;
        if (notInitialized(r)) return fail(r.message);
        // Read only and local (daemon.port.json and a live pid): `status` never starts the daemon and asks no network.
        const daemon = readDaemonState(configDir, io.startup?.isAlive);
        // The version the RUNNING daemon executes (it may keep old code after an update): asked over the local port, only when the port file says it runs.
        const installedVersion = io.cliMeta?.version ?? appVersion();
        const daemonVersion = daemon.running
          ? await checkDaemonVersion({ installed: installedVersion, expectRunning: true, daemonVersion: () => (io.cliMeta?.postUpdate?.daemon ?? daemonControl(configDir, installedVersion)).version() })
          : undefined;
        const daemonVersionText = daemonVersion === undefined ? [] : daemonVersionLines(daemonVersion);
        // Loud but not an error: stderr in both modes, so --json stays one document on stdout.
        for (const line of daemonVersionText) if (isDaemonVersionWarning(line)) io.stderr(`${line}\n`);
        // The setting of `machine run` (what to do when a target does not allow a command yet). A damaged file is a warning here (status stays readable), an error for `run` itself.
        const runLines = ((): { text: string[]; document: Record<string, unknown> } => {
          try {
            const view = runDefaultsView(configDir);
            return { text: [runDefaultsStatusLine(view.wait)], document: runDefaultsDocument(configDir, view.setting, view.wait) };
          } catch (e) {
            if (!(e instanceof RunDefaultsError)) {
              throw e;
            }
            return { text: [`[warn] ${e.message}`], document: { error: e.message } };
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
        const notices = noticeRecipientsStatus(configDir, { uuid: r.uuid, name: r.name }, Math.floor((io.now?.() ?? new Date()).getTime() / 1000));
        // The items installed on this machine by `machine install` (read-only, no sudo): one line, nothing when none is installed.
        const installedItems = await installedItemsForStatus(io, configDir);
        // Whether the admin page module reached app-core: the last recorded outcome, read from a local file (app-core is not called). Never silent.
        const appCore = appCoreStatusView({ configDir, version: r.version, appCoreConfigDir: getAppCoreConfigDir(env) });
        // The audit log: sizes only (stat and the folder listing), a warning with the exact fix when it needs `machine audit prune` or `migrate`. Unreadable: a warning, status stays readable.
        const auditView = ((): ReturnType<typeof auditStatusView> => {
          try {
            return auditStatusView(auditLogFile(configDir));
          } catch (e) {
            const message = `[warn] the audit log cannot be inspected: ${(e as Error).message}. Fix the permissions of ${configDir}, then run \`machine audit verify\``;
            return { lines: [message], document: { activeBytes: 0, archives: 0, archiveBytes: 0, warnings: [message] } };
          }
        })();
        // Whether this machine holds the encrypted admin key (never its content). Local files only.
        const adminCopy = adminKeyCopyStatus(configDir);
        const pendingCopies = pendingCopyLines(configDir);
        const discoveryInfo = await discoveryStatusInfo(ctx);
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
          // The seen record is what the peer announced BEFORE the exchange of that handshake (revocationSync.ts: recorded at the hello, lists sent after): a snapshot, not its state now.
          peersBehind: (r.peersBehind ?? []).map((p) => ({ name: p.name, seen: p.revocationVersionSeen, ago: relativeText(p.seenAt, Math.floor((io.now?.() ?? new Date()).getTime() / 1000)) })),
        };
        // The screen shows the state rows and the warnings; every healthy fact (admin key copy, discovery, audit, run settings, installed items, config folder) goes to the log (--verbose shows it).
        const moduleLines = partitionStatusLines([...(adminCopy === undefined ? [] : [adminCopy.text]), discoveryInfo.line, ...(notices === undefined ? [] : [notices.line]), ...pendingCopies, ...auditView.lines, appCore.warn ? `[warn] ${appCore.line}` : appCore.line, ...runLines.text, ...installedItems.lines]);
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
        emit({ ...r, daemon, ...(daemonVersion === undefined ? {} : { daemonVersion }), ...(adminCopy === undefined ? {} : { adminKeyCopy: { state: adminCopy.state, text: adminCopy.text } }), ...(pendingCopies.length === 0 ? {} : { adminKeyCopyPending: pendingCopies }), auditLog: auditView.document, discovery: discoveryInfo.document, ...(reachability.length > 0 ? { reachability } : {}), runDefaults: runLines.document, appCoreModule: { state: appCore.state, warn: appCore.warn, ...(appCore.stamp === undefined ? {} : { stamp: appCore.stamp }), ...(appCore.at === undefined ? {} : { at: new Date(appCore.at).toISOString() }), ...(appCore.detail === undefined ? {} : { detail: appCore.detail }), stale: appCore.stale, text: appCore.line }, ...(notices === undefined ? {} : { noticeRecipients: { state: notices.state, recipients: notices.recipients } }), ...(installedItems.items.length > 0 ? { installedItems: installedItems.items } : {}) }, `${lines.join('\n')}\n`);
        return EXIT.ok;
      }
      case 'list': {
        const r = (await client.send('list')) as ListAnswer | NotInitialized;
        if (notInitialized(r)) return fail(r.message);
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
          if (!(e instanceof ConnectionsError)) throw e;
          out.warn(e.message);
        }
        const rows = view.peers.map((p) => ({ name: p.name, uuid: p.uuid, aliases: p.aliases, relay: p.relay, presence: presenceOf.get(p.uuid), pinned: pinned[p.uuid]?.addresses }));
        // The facts the lines do not carry go to the log (--verbose shows them): full uuids, revocation versions, record problems, the direct probe.
        out.detail(`list: this machine ${r.self.uuid}`);
        for (const p of view.peers) {
          const facts = [`uuid ${p.uuid}`, ...(p.revocationVersionSeen === undefined ? [] : [`revocations version ${p.revocationVersionSeen} at the last handshake`]), ...(p.relay?.problem === undefined ? [] : [`address: ${p.relay.problem}`]), ...(reach.has(p.uuid) ? [`reachable: ${reach.get(p.uuid)?.text}`] : [])];
          out.detail(`list: ${p.name}: ${facts.join('; ')}`);
          // A missing record is normal (the daemon of that machine has not published yet): the line says `unknown address` and the Fix says what to do. Any other problem (a refused record) is a security signal: always a warning.
          if (p.relay?.problem !== undefined && !p.relay.problem.startsWith(NO_RECORD_PROBLEM)) out.warn(`${p.name}: ${p.relay.problem}`, `check the relay, or pin the address: \`machine peer connect ${p.name} --address <host:port>\``);
        }
        const fix = unknownAddressFix(rows.filter((row) => row.pinned?.[0] === undefined && (row.relay?.addresses.length ?? 0) === 0).map((row) => row.name));
        const lines = [listSelfLine(r.self, r.policyMode), ...rows.map((row) => listPeerLine(row, nowSeconds)), ...(fix === undefined ? [] : [fix])];
        if (r.revocationWarning !== undefined) io.stderr(`[warn] ${r.revocationWarning}
`);
        if (view.relayWarning !== undefined) io.stderr(`[warn] ${view.relayWarning}\n`);
        emit({ ...view, peers: view.peers.map((p) => ({ ...p, ...(reach.has(p.uuid) ? { reachable: reach.get(p.uuid) } : {}), ...(presenceOf.get(p.uuid) !== undefined ? { presence: presenceOf.get(p.uuid) } : {}) })) }, `${lines.join('\n')}\n${r.note ? `${r.note}\n` : ''}${bareView ? 'more: machine peer --help (info, import, connect, wake, forget-record)\n' : ''}`);
        return EXIT.ok;
      }
      case 'resolve': {
        const ref = rest[0];
        if (ref === undefined) return fail('resolve needs a reference: `machine resolve <name|alias|uuid>`', EXIT.usage);
        const r = (await client.send('resolve', { ref })) as ResolveAnswer;
        if ('initialized' in r) return fail(r.message);
        if (!r.ok) return fail(r.message, EXIT.reference);
        emit(r, `${r.uuid}${r.name ? ` (${r.name})` : ''} via ${r.via}\n`);
        return EXIT.ok;
      }
      case 'alias':
        // Removed (2026-11-29, user): loud, with the way out, never a silent no-op.
        return fail(LOCAL_ALIASES_REMOVED_MESSAGE, EXIT.usage);
      default:
        return fail(`unknown command "${command}": see \`machine --help\``, EXIT.usage);
    }
  } catch (e) {
    // A wrong admin passphrase (after the tries of the command): cause and fix on the screen, the key file path in the log.
    if (e instanceof WrongPassphraseError) {
      out.detail(e.message);
      return out.fail('wrong passphrase: nothing was signed or sent', 'run the command again and type the right passphrase', EXIT.failure);
    }
    // No admin relay token: the cause and the fix on the screen, the whole sentence in the log.
    if (e instanceof MissingAdminTokenError) {
      out.detail(e.message);
      return out.fail(e.short, e.fix, EXIT.failure);
    }
    return fail((e as Error).message, e instanceof UsageError || e instanceof MachineNameError ? EXIT.usage : EXIT.failure);
  }
}
