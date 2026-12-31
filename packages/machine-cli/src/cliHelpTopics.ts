// The long per-command texts of `machine help <topic>`: what `machine --help` used to print in full (it is now one line per command, see HELP in cli.ts).
// Every text is kept as it was, grouped by command; `machine <command> --help` prints the topic of a command that is not a group. Pure text.

export const HELP_TOPICS: Record<string, string> = {
  'start': `Command groups (admin, peer, startup, discovery, cli, policy, install, audit):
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
    machine admin allow-set-all --manifest <file|-> [--machines a,b] [--alias-defs <file|->] [--replace-alias <name>] [--drop-alias <name>] [--message-right <topic>:<origin>:<receiver>] [--for 30d] [--check]   the manifest of a tool on SEVERAL machines: one passphrase, one review, one policy per machine; --alias-defs gives each machine the path of its programs, --replace-alias changes a signed alias text, --drop-alias removes an alias and its entries, --message-right adds a message right under the same passphrase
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
`,
  'setup': `  setup <relay> [--generate] [--hint <text>] [--name <name>] [--auto-startup] [--policy admin|local]
                                     the first machine in one command: identity (name from the computer name), admin key
                                     (passphrase typed twice, or --generate for a random one), ONE relay login (a request you
                                     confirm in the relay console: MACHINE ADMIN, it can approve machines and cannot manage tokens;
                                     the token is both the relay token of this machine and its admin token), self-approval
                                     (the passphrase just chosen signs it) and enrollment. Run it again after an interruption:
                                     what exists is kept. Other machines never create an admin key: they use join
`,
  'init': `  init [--name <name>]               create this machine's UUID and identity key only (optional: setup and join do it). The
                                     name is --name or the computer name, normalised to lowercase letters, digits and hyphens
                                     (a note says what was changed); it is the stable reference signed at enrollment, a
                                     friendlier label shared by every machine is \`machine admin alias set <label> <name>\` (on the admin machine)
`,
  'status': `  status                            identity, whether the daemon runs, enrollment state, policy, revocation version and peers last seen, and whether the admin page module is registered with app-core (last outcome, with the fix)
                                     behind on it, the machines revoked here (name, uuid, when), what was left out
`,
  'list': `  list                               this machine and its registered peers (and the revocation version each peer
                                     announced at its last handshake); with a relay also their last known
                                     addresses and whether the relay says they are online (a relay problem is a
                                     warning line, never an error)
`,
  'resolve': `  resolve <reference>                show which machine a reference means
`,
  'allowed': `  allowed <machine>                  what the machine allows: for a peer the last policy signed on THIS machine (entries per shell,
                                     numbered for --remove --index, typed templates tagged [typed], the lifetime of each, the calls
                                     left on this machine; version, when it was signed here) and a line saying the installed list is asked there with
                                     \`machine policy allow --list\`; for this machine the installed policy and its mode. Read-only, no passphrase
`,
  'run': `  run <machine> [--address <host:port>] [--wake | --no-wake] [--shell cmd|ps|bash|sh] [--stdin <file|-> [--stdin-format text|json --stdin-chars <families> [--stdin-max <n>k]]] [--no-wait | --wait <10s..60m> | --on-refusal wait|fail] [--times <n> | --for <duration>|permanent] [--why <text>] -- <command...>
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
                                     --wait (and the default wait) waits for the OWNER'S APPROVAL, not for the command to finish: once allowed, the command runs
                                     and is stopped after 60 s on the peer (exit 255, output so far kept). Machine only starts things, it does not wait for them: start
                                     a long job with a short command that triggers an event, a task or a flow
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
`,
  'batch-allow': `  batch-allow <machine> --manifest <file|-> [--check | --status] [--shell cmd|ps|bash|sh] [--ttl <10m..7d>] [--why <text>] [--wait <10s..60m>] [--address <host:port>] [--no-wake] [--json]
  batch-allow <machine> --withdraw <set-id> [--json]
                                     --allow-msys-paths: an entry that names the Git for Windows folder (C:/Program Files/Git/...) is refused (Git Bash rewrote a "/path" before the manifest was made); the flag sends it anyway, with a warning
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
                                     The owner decides on the admin machine: \`machine requests <machine>\` lists the sets, \`machine admin allow-set\` signs or refuses one. When <machine> manages its own allow list (policy mode local) the owner decides on <machine> itself: \`machine requests\` there, then \`machine policy allow-set\` (one review, the local passphrase) or \`machine policy deny-set\`; this caller text cannot tell which, it never learns the mode (the set acknowledgement is a strict frame).
                                     The Requests page shows the set card and signs it for a machine on the admin list; for a machine in policy mode local it cannot (browser signing with the local key is not built).
                                     NOT BUILT: typed phase 2 values (path, host, ref).
`,
  'run-defaults': `  run-defaults [--on-refusal wait|fail] [--wait <10s..60m>] [--reset] [--json]
                                     shows what \`machine run\` does when the target does not allow the command yet, with where each
                                     value comes from (flag, setting, built-in), and changes the machine setting
                                     (<config dir>/run-defaults.json; a damaged file is an error, never a fallback). --reset deletes it
`,
  'hold-limits': `  hold-limits [--per-peer <1..20>] [--per-machine <1..50>] [--reset] [--json]
                                     shows how many requests THIS machine holds for \`machine run --wait\` of its peers (per calling peer,
                                     default 5; in all, default 10), with where each value comes from, and changes the setting
                                     (<config dir>/hold-limits.json). Per machine must be at least per peer. Local owner command: no peer
                                     or signed policy can raise it. The running daemon applies a change at its next held request.
                                     --reset deletes the setting
`,
  'carry': `  carry [on|off|exclude <machine>|include <machine>|--reset] [--json]
                                     carriers (carriers.md): a trusted online machine keeps sealed, admin-signed documents for the
                                     offline ones and hands them over when they come back. ON by default. \`off\`: this machine
                                     keeps nothing for other machines (it still receives its own); \`exclude <machine>\`: this machine
                                     never hands that machine a document for a third one. Local owner command (<config dir>/carry-settings.json):
                                     no peer or signed document can change it. The running daemon applies a change at its next use.
                                     --reset deletes the setting. Shown by \`machine status\`
`,
  'send': `  send <machine> <topic> --stdin | --file <path> [--key <idempotency-key>] [--lifetime <duration>] [--wake] [--address <host:port>] [--json]
                                     sends ONE application message to ONE machine (the plumbing of the task, queue and flow wrappers; no quorum, no replication).
                                     The payload is opaque to machine: at most 16 KiB, sealed to the addressee, signed by this machine, never put in an audit line.
                                     The message is written to the outbox (app-message-outbox.json) BEFORE the first try and leaves it only on the addressee's
                                     SIGNED acknowledgement, or when it expires (--lifetime 30m, 2h, 7d: 24h by default, 30d at most). The addressee must have a
                                     handler for the topic and the admin must allow it (machine admin message-rights allow <topic> <origin> <receiver>).
                                     --key <k>: the same key from this machine is the same message id, so a resend after a crash is a duplicate the addressee
                                     acknowledges without handling it again; without a key every send is a new message. --wake: when the addressee cannot be
                                     reached, wake it as machine run --wake does (needs machine peer connect <machine> --wake-mac); it is OFF by default,
                                     a sleeping machine is said, not woken. --wake is also kept with the message: only a
                                     message sent with --wake may make the daemon wake its addressee when it delivers it LATER (needs a wake setup:
                                     machine peer connect --wake-mac); without it nothing is ever woken for that message. For what is sent every cycle (a presence
                                     signal) send WITHOUT --wake and with a short --lifetime (e.g. 150s): if the machine is off the message expires, said as a plain
                                     line by machine outbox, never an error. The mark is stored in app-message-wake.json beside the outbox.
                                     Exit 0: acknowledged, or QUEUED (the machine is off, unreachable or did not answer: one line says where the message is kept; the
                                     running daemon delivers it when the machine answers, at its start, after a sleep, on a network change and on the retry schedule;
                                     a [warn] says when no daemon runs here: machine outbox flush delivers it then). Exit 1: FAILED (not allowed, refused, no handler,
                                     bad answer: the cause and the Fix are on stderr, the message stays in the outbox: do not send it again, machine outbox flush does
                                     once fixed). Exit 2: usage (nothing was queued). Exit 3: unknown machine.
                                     --json: one document on stdout for acknowledged, queued and failed alike: {"id","peer","peerUuid","topic","size","status":"acked"|"queued"|"waiting",
                                     "attempts","expiresAt", and "delivery":"handled"|"duplicate" when acked, "reason","message","fix" when queued or waiting (waiting = failed)}.
`,
  'outbox': `  outbox [flush] [--wake] [--json]
                                     the messages sent from this machine and not acknowledged yet, with their state (queued, wake when sent with --wake) and the time of the next try; a message
                                     past its expiry is dropped here with one line "expired before delivery: <id> ..." (--json: "expired":[...]). --json: {"messages":[{"id","peer","peerUuid","topic","size","status":"queued","wake":true|false,
                                     "attempts","expiresAt","enqueuedAt","lastAttemptAt","nextAttemptAt"}]}; size is the bytes of the signed message.
                                     flush: sends again what is due (60 s after the last try, then 2 min, 4 min, up to 1 h; a message past its expiry is removed and audited).
                                     --json: {"results":[<the document of send>],"waiting":<messages still in the outbox>}. Exit 0 when nothing failed (a machine that still
                                     does not answer stays queued), 1 when a message failed (the Fix is on stderr). The daemon runs the same flush by itself (see send).
                                     --wake is OFF by default, as for send.
`,
  'inbox': `  inbox [--topic <topic>] [--json] | ack <id>
                                     the application messages received from other machines (app-inbox.json; the senders were acknowledged when they were stored).
                                     --json: {"messages":[{"id","peer","peerUuid","topic","size","status":"received","attempts":0,"expiresAt","issuedAt","receivedAt",
                                     "payloadBase64"}]}; size is the payload bytes. Read-only and local: no daemon, no network.
                                     ack <id>: the consumer is done with the message, it is removed from the inbox (exit 1 when the id is not there).
`,
  'distribute': `  distribute [--stdin] -- <command words...> | result <id> | status [--acknowledge] [--json]
                                     --actor <name>: the command is a message to that actor, queued on every machine.
                                     --attach <file> (needs --actor, repeatable): the message carries the file, 10 at most, 10 MiB each.
                                     The daemon copies the files before the answer (the sources may then be deleted); every
                                     machine fetches them and gives its actor the path of its own copy. A message waits for
                                     its files; when no machine holds one any more it is removed (result: failed,
                                     attachment-lost) and listed by status. Store: <configDir>/blobs, limits in
                                     log-settings.json: attachmentKeepDays (30, days a file is kept after its last use) and
                                     attachmentStoreMaxBytes (209715200 = 200 MB, per machine).
                                     commands of the ordered log: accepted by the network, then applied in the same
                                     order on EVERY machine.
                                     -- <command words...>: replicates a command (D-LOG-12), an alias or a plain one;
                                     the words are after "--". The text (e.g. <@queue> push build.done) is the same
                                     on every machine, each one expands <@name> with ITS OWN signed alias table and
                                     runs the line only if ITS allow list lets the PROPOSER of the slot run it
                                     (machine admin allow <machine> -- <text>).
                                     --stdin: the standard input (UTF-8 text) is the body, given to the command only
                                     when its entry declares an input. Text 1 to 2048 printable ASCII characters,
                                     text + body, as JSON, at most log.maxCommandBytes (log-settings.json, default 139264).
                                     The command goes to the local daemon (it must run: machine daemon); the wait is
                                     waitSeconds of <configDir>/distribute-settings.json
                                     ({"v":1,"waitSeconds":20}, default 20 s, 0 to 600).
                                     Exit 0: done ("done (entry <n>)"), or still pending (the reason and
                                     "queued as <id>; check with: machine distribute result <id>").
                                     Exit 1: failed (cause and Fix on stderr) or the daemon is not running.
                                     Exit 2: usage (nothing was submitted).
                                     A machine that cannot run it records failed with the fix, the others go on.
                                     The tool gets MACHINE_LOG_INDEX, _PROPOSAL_ID, _AT, _ORIGIN, _PROPOSER, _SELF,
                                     _CATCHUP. Its exit code: 0 done, 10 refused (its own rule, not a failure),
                                     75 unsupported version (update the tool there), any other value or a timeout:
                                     failed.
                                     Timeout and size limits of the tool on this machine: cmdTimeoutMs (30000),
                                     cmdMaxInputBytes (32768), cmdMaxOutputBytes (4096) in log-settings.json.
                                     cmdSlowPercent (25, 1 to 100): a command that succeeds in more than this percent
                                     of cmdTimeoutMs is done with a "slow" note (in result and status): make the tool
                                     faster before one exceeds the timeout, is killed and leaves the machine divergent.
                                     The timeout counts ACTIVE time: a suspend of this machine (sleep) is not counted
                                     (a done note says "a suspend of N ms was not counted"). cmdSuspendTickMs (1000,
                                     1 to cmdTimeoutMs): period of the clock check, also the granularity of the timeout;
                                     cmdSuspendGapMs (5000, 1 to 3600000): a check later than expected by more than this
                                     is a suspend.
                                     Awaited call (SDK machine-distribute-client), log-settings.json of the origin:
                                     awaitProbeIntervalMs (5000) and awaitProbeMisses (3): probes of a silent machine
                                     before it is unreachable; awaitCeilingSeconds (600): from the submit, a machine
                                     still silent is unreachable (outcome unknown, not "not applied");
                                     awaitMaxReasonChars (200): bound of the refusal reason (first stderr line of an
                                     exit 10: never put a secret in it); awaitMaxRejectsPerSender (100): rejected
                                     outcomes audited per sender; awaitMaxWatchers (64): held watch requests of the local
                                     daemon (each held until the call changes). On each machine: outcomeLifetimeSeconds
                                     (86400): an outcome is reported to the origin only while the command is younger.
                                     result <id>: the state of one command (exit 1 when failed).
                                     status: caught up or behind by n, and the divergent marker: the FIRST command that failed here (failed or
                                     unsupported, not refused) leaves this machine different from the others for good: no replay, no resync. Repair
                                     the state of the tool here, then clear the marker with status --acknowledge (audited, nothing else).
                                     --json: {"id","state":"pending"|"done"|"failed","reason","fix","index"}.
`,
  'ping': `  ping [<machine>] [--count <n>] [--address <host:port>] [--wake | --no-wake] [--verbose] [--json]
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
`,
  'daemon': `  daemon [--api-port <n>] [--peer-port <n>] [--peer-host <host>] [--advertise <host[:port]>]...
                                     run the daemon in the foreground (started by orch). With a relay (after join)
                                     it publishes its signed address record: the non-loopback interface addresses
                                     with the peer port, or ONLY the --advertise ones when given (repeatable, up
                                     to 8: a NAT, a hostname, a VPN, an SSH tunnel; without a port the peer port is
                                     used). With nothing to publish it says why and publishes nothing
`,
  'actor-reference': `  actor [list [--json] | set <name> -- <program> [args...] | remove <name>]
                                     the programs of THIS machine that receive the messages of machine distribute --actor <name>. A local,
                                     unsigned setting (<configDir>/actors.json), applied without restart. The program runs without a shell.
                                     A message with files gives the program one line whose "attachments" lists { name, size, sha256, path }:
                                     path is a read-only copy in <configDir>/blobs, to be copied before the program answers "done".
`,
  'discovery-reference': `  discovery [view | enable | disable | scan]
                                     LAN discovery (lan-discovery.md): machines find each other's ip:port without typing it. Active by default on
                                     Windows Private or Domain networks and while \`machine admin invite\` has a window open; elsewhere off until
                                     \`machine discovery enable\`. \`disable\` turns it off whatever the network. \`scan\` lists the machines that
                                     answer (name, address, short key fingerprint). The datagrams carry no command, no secret and no PIN
`,
  'stop': `  stop                               stop the running daemon
`,
  'join': `  join [<relay-host-or-url> | <code>] [--relay <url>] [--force] [--no-wait] [--timeout <seconds>] [--yes-final-code <code>] [--prompt-timeout <s>] [--auto-startup] [--name <name>] [--policy admin|local] | join --log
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
  join --resume [--timeout <seconds>] [--yes-final-code "<security code>"]   (quote the code: it has spaces)
                                     continue after Ctrl-C or a timeout with the saved token (posts a new
                                     candidacy when the previous one expired or was posted without uuid)
`,
  'startup-reference': `  startup [status | enable | disable]  start the daemon at login through an orch startup job named "machine"
                                     (needs orch: npm i -g @wadeck-app/orchestrator-cli). enable creates or refreshes
                                     the job (run it again after moving machine) and starts the daemon now when it is not
                                     running (--no-start: register only); disable removes it; status shows
                                     whether the daemon runs, whether the job exists, its command, the form registered (node + bundle, or legacy: the launcher of an older release, replaced at the next update); a warning when the node of the job no longer exists and whether it is up to date (exit 0 either way).
                                     It never runs \`orch install\`: if orch does not start at login, run it yourself
`,
  'install-reference': `  install [<id> | status] [--dry-run | --check | --refresh | --remove] [--yes] [--minutes <1..1440>] [--rdp-minutes <1..1440>] [--ssh-minutes <1..1440>] [--wake-grace-minutes <1..60>]
                                     set up an item on THIS machine, a LOCAL command run in a terminal on it (never remote, never by the daemon).
                                     Without an id (or \`install status\`): lists what can be installed, where, and its state here. \`install suspend\` (Linux only): the root-owned script
                                     /usr/local/bin/machine-suspend and a sudoers rule for the ONE command \`systemctl suspend\`, written through sudo with
                                     YOUR password (typed to sudo, never read by machine); prints every file and command, then runs them (no y/N question: sudo's password is the confirmation); idempotent;
                                     --dry-run changes nothing, --check reports the state (exit 0 only when installed and up to date), --refresh writes
                                     everything again (repairs a file changed by hand), --remove removes exactly what it installed and checks it. Once allowed in the default list, every trusted peer can suspend this machine
                                     \`install idle-suspend [--minutes <n>] [--rdp-minutes <n>] [--ssh-minutes <n>] [--wake-grace-minutes <n>]\` (Linux only): a root systemd timer (every 30 s, 1 min or 2 min from the smallest of the three minutes) that suspends this machine by itself after n minutes (default 30; 20 min of no input when an RDP connection is open, 20 min of no input on the tty of an ssh session; never within 5 min after a resume) with no
                                     machine peer connection, keyboard/mouse input idle (needs xprintidle), no machine request, low load, no sleep inhibitor and no keep-awake file; a disconnected desktop session does not count; decisions in the journal (journalctl -t machine-idle-suspend)
`,
  'audit-reference': `  audit verify [--active | --segment <firstSeq>] [--json]
                                     verify the audit log in full, segment by segment (the active file and every archive in <config dir>/audit-archive),
                                     the junctions between them and the seal entries; [ok]/[warn]/[fail] per segment, exit 0 clean, 1 broken. Read-only,
                                     no daemon and no passphrase needed. The chain cannot show a cut at the END of the newest segment (T-27)
  audit prune --keep <n> [--dry-run] [--yes]
                                     delete the oldest archived segments and keep the newest n (n >= 1, no default). Lists them, asks y/N (--yes for
                                     scripts), chains an \`audit-pruned\` entry in the log BEFORE deleting. Needs the daemon stopped. The daemon itself never deletes
  audit migrate [--dry-run]          cut an audit.log above 4 MiB into segments (the daemon does it by itself at start): no line is rewritten, the original
                                     sha256 is recorded in the archive folder. Needs the daemon stopped
`,
  'cli-reference': `  cli version                        installed version and the latest published one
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
`,
  'admin-reference': `  admin login [<code>] [--relay <url>] [--force] [--full-access]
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
                                     \`admin resend\`). --reject refuses a candidacy (no passphrase)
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
  admin resend <machine|uuid>    send again what an approval or a revocation sends: the peer documents of a trusted
                                     machine (to it and to each other peer), or the revocation of a machine revoked
                                     here (by uuid). Safe to run again: same ids, nothing duplicated. Admin passphrase
  admin resend --policy <signed.json>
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
                                     approved again; what waited in its inbox is gone (admin resend sends it again).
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
  admin allow <machine> --max-entries <n> [--out <file>]
                                     set how many entries ONE list of the policy of a machine may hold (501 to 1000, default 500; 500 puts the default
                                     back): a whole policy at version 7, y/N and passphrase as for an allow. A machine on an older build refuses it by
                                     name and keeps its previous list (machine cli update there). The 64 KiB sealed policy is the real limit.
  admin allow <machine> --remove --index <n>,<n>,...
                                     several entries (the numbers of --list) leave in ONE signature, e.g. --index 176,175,31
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
`,
  'peer-reference': `  peer info [--out <file>]           this machine's public identity, to give to the admin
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
  peer forget-record <peer>          forget the highest address record seq seen for ONE peer (y/N). Only after confirming
                                     out of band that the peer was reinstalled: it lifts the rollback check for that peer once
`,
  'wake': `  wake <machine> [--address <host:port>] [--json]
                                     send the wake now (the same steps), wait for the peer to answer, print the measured time
                                     and a hint when the answer came late in a probe window. Exit 0 answers, 1 not. The 60 s cooldown
                                     between wakes applies to \`run --wake\` and \`ping --wake\`; this explicit command ignores it (the
                                     packet limits still apply)
`,
  'wake-info': `  wake-info <machine>                checklist to prepare THE TARGET for Wake-on-LAN: what this machine knows (pinned address, MAC),
                                     the BIOS/UEFI and per-system settings (Linux ethtool and NetworkManager; macOS and Windows
                                     lines are marked UNVERIFIED), the machine-side requirements (suspend not shut down, daemon
                                     at login, same LAN), how to find the MAC, and the \`machine peer connect\` command to run here.
                                     Plain text, reads local files only, sends nothing. Exit 0, 3 unknown machine
`,
  'network': `  network use <name> | list [--json] | copy <from> <to>   one COMPLETE connections file per named network
                                     connections.json is the network "default"; the others are connections-<name>.json in the
                                     configuration directory. A name is 1 to 24 of a-z 0-9 and hyphens (single hyphens inside).
                                     use <name>    switch the ONE active network by hand (active-network.json, absent = default);
                                                   every command reads only that file: never a merge, no auto-detection
                                     list          every network, its file, the addresses pinned per peer, the active one marked
                                     copy <from> <to>   duplicate a file, never overwrite: \`machine network copy default vissigen\`
                                                   turns the connections.json you already have into a named network
                                     A switch or a copy never deletes a file. A peer with no entry in the active network but
                                     entries in another one gives a [warn] naming those networks (the relay record is then used).
                                     \`machine peer connect <machine> --network <name> ...\` writes that file (created when new)
                                     Examples: machine peer connect thinkcentre --network vissigen --address 192.168.1.20:47921
                                               machine network use vissigen      machine network use home      machine network list
                                     Exit 0, 2 usage error (an unknown network: the known ones and the creating command are named)
`,
  'requests': `  requests [--limit <n>] [--all-segments] [--json] the commands peers asked THIS machine to run that were refused because they are not allowed, grouped
                                     by machine, shell and command (count, first and last time), newest first, with the exact command that
                                     allows each (\`machine admin allow <this machine> ...\`, or \`machine policy allow ...\` in mode local).
                                     Read-only: reads this machine's audit.log (hash chain verified, a broken chain is a warning with its
                                     line), no daemon needed. A log cut into segments is read over the last 30 days unless --all-segments (said on stderr). A command the policy allows now is not listed. At most 100 groups (--limit)
                                     A refusal whose last attempt is older than 1 day is neither listed nor counted (one line says how many): --include-old
                                     lists them, also for <machine> and --all. Days: <config dir>/requests-settings.json {"v": 1, "refusedKeepDays": 1}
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
`,
  'log': `  log [--sent | --received] [--machine <name>] [--since <30m|2h|3d|date>] [--outcome <ran|refused|denied|deadline|timeout|connection-lost|error|unfinished>] [--text <word>] [--limit <n>] [--offset <n>] [--json]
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
`,
  'policy-reference': `  policy install <signed.json>       install a policy for this machine: signed by the admin (mode admin, the default) or by the local policy key (mode local)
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
  policy allow-set <set-id> (--entries <numbers or ids> | --all-entries | --aliases <names>) [--times <n> | --for <duration> | --until <date>]
                                     mode local: decide ON THIS MACHINE a set of commands a caller asked for (machine batch-allow): ONE review (every entry in
                                     full), ONE local passphrase, ONE policy signed with the local key; the entries not picked are marked declined.
                                     \`machine requests\` lists the sets; the Requests page cannot do it yet (browser signing with the local key is not built)
  policy deny-set <set-id> [--reason <text>]
                                     mode local: refuse the whole set, no signature and no passphrase; the caller reads denied and the reason
  policy block [--shell <s>] [--reason <text>] -- <command>
                                     mode local: BLOCK one command on THIS machine (exact, or typed): refused at once whatever the allow list says, never held
                                     (difference, y/N, local passphrase, signed with the local key, installed here); --remove withdraws it (by text or
                                     --index <n>) and WIDENS what runs here; the blocks are listed after the allowed entries by --list and \`machine allowed\`
  policy delegate                    mode local: give the list back to the admin (asks the local passphrase). The list becomes EMPTY
                                     until the admin signs one; the local key is archived next to its place
`,
  'options': `Options:
  --json                 machine-readable output
  --count <n>            rounds of machine ping <machine> (1 to 10, one second apart; min/avg/max)
  --relay <url>          relay for \`join\` and \`admin login\` (no default: required the first time, then the stored one is reused; https only, http on 127.0.0.1 for tests)
  --verbose              also show the candidacy code (join, setup, admin approve): internal by default, the admin machine recomputes
                         and checks it itself; the security code is the one to compare
  --prompt-timeout <s>   limit for every question to a person (y/N, passphrase, security code): 1 to 3600 s, default 120; on expiry the
                         question is cancelled, nothing is assumed and nothing is signed, pinned or revoked (join, admin approve|revoke|sign-policy|resend|register|login)
  --out <file>           write a signed document or bundle to a file (--force to overwrite)
  --name <name>          machine name for init, join, setup when the identity is created (normalised: lowercase letters, digits, hyphens)
  --generate             random admin passphrase for admin init and setup (no question)
  --hint <text>          hint shown at every passphrase prompt, for admin init, setup and policy local enable (optional, max 80 printable ASCII characters, stored in clear in the key file: never write the passphrase in it)
  --config-dir <path>    configuration directory (default: MACHINE_CONFIG_DIR or ~/.config/machine)
  --help, -h             this help
  --version, -v          print the version of this build (stamped in a release bundle) and exit
`,
  'exit-codes': `A reference is a machine name, a network alias, a UUID or a unique UUID prefix of 4+ hex characters.
Everything after "--" in \`run\` is the command, sent exactly as written.

Exit codes: 0 ok, 1 failure (relay failures included, reason on stderr), 2 usage error, 3 unknown or ambiguous machine reference.
\`run\` returns the exit code of the remote command; its own failures (refused by the peer, unknown machine,
no connection) are 255 with the reason on stderr.
\`run --json\` prints exactly ONE document for every outcome (exit codes unchanged). A command that ran: type "result", code, message, id, exitCode (RAW, null when
timed out or cut), stdout, stderr, timedOut, truncated, outputNotUtf8, decodedFrom (only when converted from a code page), durationMs. A refusal or a failure of machine:
type "refused" or "error", code, message, exitCode null, empty output. Stable codes: ok, refused:not-allowed, refused:input-not-allowed, refused:input-too-large,
refused:input-chars, refused:input-format, refused:other, unreachable, timeout, denied, target-too-old, unknown-machine, usage, failed, refused:input-declaration-missing, refused:cannot-be-allowed, refused:deny-listed (a command its owner blocked, never held; shape pinned by tests).
`,
};
