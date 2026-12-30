# Getting started

**Version:** v0.7 (2026-11-20). Implements decisions 51 to 62, 66 and 67. The flows were run against the real relay by `npm run test:relay` (see ux-audit-2026-11-15.md).

The user-facing guide (install, quick start, allow, run, Wake-on-LAN, troubleshooting) is the root `README.md`; it is also the npm package page of `@wadeck-app/machine-cli` (copied into the package by `generate-dist-package`).

## Commands per case

| Case | Commands | Human steps |
|---|---|---|
| First machine (also the admin) | `machine setup <relay>` | choose the admin passphrase (typed twice, asked again after a typo, 3 attempts) and an optional hint; confirm the relay login code in the relay console, once (MACHINE ADMIN: can approve machines, cannot manage tokens) |
| Another machine | `machine join <relay>` there, `machine admin approve` on the admin machine | compare the relay login code with the one in the relay console and approve (nothing is typed); on the admin machine: y/N and the passphrase; on both machines: compare the security code |
| Rename a machine (no new enrollment) | `machine admin rename <machine> <new-name>` on the admin machine; to send again after a failed sending: `machine admin rename <new-name> <new-name>` | y/N and the passphrase; the machine takes its new name when its daemon reads the document |
| Allow a command | `machine admin allow <machine> -- <command>` on the admin machine (a typed template and `--times` / `--for` / `--until`: see "Rules a user meets") | y/N and the passphrase |
| Start the daemon now and at each login (each machine) | `machine startup enable` (`--no-start` registers only; `machine status` shows `daemon: running` or `NOT running` with the fix) | none; never automatic unless `--auto-startup` |
| Stop starting at login | `machine startup disable` | none; also ends the running daemon of the job |
| Test the connection | `machine ping` (path to the relay), `machine ping <machine>` (channel to a peer) | none; runs nothing, needs no allowlist entry |
| Reach a machine that sleeps (same LAN) | `machine peer connect <machine> --address <ip>:<port> --wake-mac <mac>` once, then `machine run` / `machine ping` as usual; `machine wake <machine>` to wake now | type the MAC of the target (never learned from the relay) |

The relay is named once (`<relay>` is a host or URL), then stored. A machine that holds the admin key and runs `machine join <relay>` approves itself (needs `machine admin login` first, or use `setup`). The token of `setup` is the machine token AND the admin token of the first machine (one file content in `relay.json` and `relay-admin.json`); `machine admin login` on another machine adds `<name> admin`. A relay without the `machine-admin` scope fails loudly: update it; `machine admin login --full-access` (a full-access token that can also manage tokens) is the explicit opt-in.

## The codes (decision 55)

| Code | Looks like | Where it comes from | What you do with it |
|---|---|---|---|
| Relay login code (admin) | `X35M-M87M` | printed by `setup` and `machine admin login` with MACHINE ADMIN (can approve machines, cannot manage tokens) | compare it with the code the relay console shows (Tokens page lists the request "<name>" or "<name> admin"), check the source address is this computer, then approve (one click; in the relay's opt-in strict mode a different code denies the request and you run the command again): nothing to copy |
| Relay login code (machine) | `X35M-M87M` | printed by `join` | compare it with the code the relay console shows (source address too), then approve (one click): it only gives this machine access to the relay |
| Pairing code | 8 digits | relay console, Tokens, Add token, "Limited to scopes", machine-admin | only for scripts (`machine admin login <code>`); with `--full-access` on a relay that predates the full-access login (`[warn]` line, then it is asked, WITHOUT "Limited to scopes") |
| Security code | `31447 56532 70010 53274 49389` | printed on the admin machine after it signs, and on the new machine | compare the two: it must read exactly the same on both. If not, `machine admin revoke <name>` |

The candidacy code (base32, `XXXX-XXXX-XXXX-XXXX`) is internal: the admin machine recomputes and checks it, nothing to compare. `--verbose` (join, setup, admin approve) and `--json` show it.

Security code: 25 digits, 83 bits. `--yes-final-code` takes it quoted or as five words.

## What the new machine and the admin see

New machine (`machine join <relay>`), about 12 lines; the exact text is in `joinSetupBudget.test.ts`, `joinScreens.test.ts` and `stepHeaders.test.ts`:

```
Relay login:
  Code   TH9B-3MHH
  Page   <relay page>
Approve it in the relay console (compare the code and the source address). Waiting up to 5 min, Ctrl-C stops.
[ok] joined <relay> as "laptop"; candidacy posted, it expires in 15 min (12:01)
Waiting for the admin, up to 15 min (Ctrl-C stops). On the admin machine run: machine admin approve
Security code   31447 56532 70010 53274 49389
This pins the admin key ab5e.... Same code on "desktop"? [y/N]
```

Admin machine (`machine admin approve`):

```

  New machine   laptop   (192.168.1.9)

  Admin passphrase (Enter alone cancels):

  Approved: "laptop"

      Security code   31447 56532 70010 53274 49389

  It must read the same on "laptop". If not, run:   machine admin revoke laptop
```

Through an introduction (`admin invite` / `join --via`) there is no security code on either side (decision 188).

## Why the security code is compared on the joining machine

**What it is.** 25 digits computed from three values: the key of the new machine, the admin key and a random value of this enrollment. The admin machine computes it from its own key; the new machine computes it from the admin key it received in the approval.

**The attack it catches.** The relay sits between the two machines. If it answers the new machine with its own admin key (and registrations signed by it), everything the new machine can check still looks valid. Only the code differs: the new machine shows a code for the relay's key, the admin machine shows the code for the real one. Two different codes mean the admin key offered to the new machine is not the admin's.

**What you do.**

1. Read the code on the new machine and the code on the admin machine (each names the other machine). Use your own eyes, or a channel the relay does not control (voice, in person, another device of yours).
2. Same digits: answer `y` on the new machine. It then pins the admin key.
3. Different digits: answer `N`. Nothing is pinned. On the admin machine run `machine admin revoke <name>` (the registration it signed for the new machine exists until then).

**Why a message from the admin through the relay cannot replace it.** The new machine has no secret shared with the admin before the enrollment, so it cannot tell a real "the code is fine" from one the relay wrote. Any confirmation that travels through the relay can be forged by the relay. The decision is also taken on the new machine because that is where the key is pinned: an approval of the admin side alone cannot stop a pin the relay induced.

**`y/N` versus `--yes-final-code`.** At the `[y/N]` question the machine cannot know that you compared. With `--yes-final-code "<code>"` (for a script or a run without terminal, on `join` or `join --resume`) you type the code read on the admin machine and the new machine checks it against its own: a mistyped code, or a code of another key, stops the pin. It still cannot know where the typed code came from: copying it from a message that crossed the relay brings the forgery back.

**What is not protected if you answer `y` without reading.** The admin key you pin is the relay's. A pinned admin key signs the policies and registrations this machine accepts (threat model T-05, hard rule 4), so the relay becomes the administrator of this machine. No other check on the new machine can detect it: they verify against the admin key the approval itself carries. The prompt names the key on the line before: `This pins the admin key <id>.` then `Same code on <admin>?   [y/N]`. The first machine of a network (`setup`) created the admin key itself: there is no code to compare.

Technical side: threat-model.md, T-05 and "Security code on the joining machine".

## Help and usage errors (batches B6, B7)

- `machine --help` is one line per command, grouped (about 100 lines). The long text of every command is `machine help <command>` (also `machine <command> --help`); `machine help start` (getting started, the three kinds of code), `options`, `exit-codes` and `<group>-reference` (admin, peer, startup, discovery, cli, install, audit, policy: the earlier long text of the group) hold what the global help used to print. Group and subcommand help (`machine <group> --help`) is unchanged. Nothing was deleted: helpTopics.test.ts checks that every parsed flag is named in a help text.
- A usage error (a flag where it does not belong, a stray argument, an unknown option or command, a flag without its value) is `[fail] <cause>.`, `Fix: <the exact command to type>` and `Details: <log>`: three lines, no usage block. The longer explanation goes to the command log (`--verbose` shows it). flagScope.ts builds them (pure); `machine run --json` also prints its error document, whose message is "<cause> Fix: <fix>". B6b: the missing or extra argument of a subcommand and the unknown subcommand of `admin`, `peer`, `policy` (cliNetwork.ts, cliPolicy.ts), `requests`, `startup`, `audit`, `cli` and `machine run` (exit 255 kept) are the same three lines; the old usage line and the list of subcommands go to the log (usageFail.ts, pinned by usageSubcommands.test.ts). B6c: the remaining `usage: ...` lines (`log`, `log --follow`, `admin key`, `admin share-key`, `admin allow-set`, `admin invite`, `admin`/`policy cmd-alias`, `wake`, `wake-info`, `allowed`, `ping`, `requests <machine>`, `peer connect`), the `--index` error and the "words with spaces or quotes" error (`admin`/`policy` `allow`/`block`, `run`) are the same three lines (pinned by usageCommands.test.ts). B6e: the flag conflicts and missing values of `join`/`setup`, `admin` (approve, login, register, revoke, rename, alias, `--days`), `batch-allow`, `run --explain-pattern`, the stdin declaration of `machine run` and the allow-list `--stdin*` declaration, `--wake`/`peer connect` MAC checks and the refused `requests --deny` ids are the same three lines (usageFinal.test.ts); the dev-build refusal of `cli update`, the audit runtime failures and the name errors carry a `Fix:` too. Still cause-only: errors that come with their advice from a lower layer (peer address records, connection files, relay errors).

## Step headers (decision 67)

The multi-step commands print `  Step n/N   <title>` between their steps, after a blank line (none above the first), with no separator line, and only when the path has at least 4 steps (batch B5: shorter paths print no header). Identity and the final summary are not steps. They go to the same stream as the text around them (stderr with `--json`), are plain ASCII and never reach the command log. There is no `--quiet` for these commands.

Numbering rule, the same everywhere: N counts the steps of the path this run takes.

- A step that is already done (identity, admin key, relay token or received approval already there) is counted and printed as one line, `  Step 1/5   Identity (already done)`.
- A step that does not exist on this path is not counted: no code comparison when this machine approves itself or with `--no-wait`; no distribution when nobody is there to tell.
- A path of one step prints no header: listing, `--reject`, `admin login <code>`, a usage error.

| Command | Steps (full path) |
|---|---|
| `setup` | Identity, Admin passphrase, Relay login, Enrolment of this machine, Allow list, Summary and next steps (6) |
| `join` | Identity, Relay login, Allow list, Candidacy posted (waiting for the admin, or approved by this machine), Security code comparison, Done (6; 5 without the comparison; `--no-wait` ends with Next steps; `join --via` has no comparison, decision 188) |
| `admin approve` | Pending candidacy, Passphrase and signature, Security code, Documents distributed (4; 3 when nobody is left to tell) |
| `admin init` | Admin passphrase, Done (2) |
| `admin login` (console) | none: one wait, the screen (code, page) then one `[ok]` line (changed 2026-12-22, B4: a header and a Done step around one wait were noise) |

## Testing the connection (decision 61)

```
machine ping                      this machine -> relay: relay.json, relay answers (ms, version), token accepted + access level,
                                  local daemon running, own address record published (age, presence). Exit 0 only if no step fails
machine ping <machine> [--count 3] [--address host:port] [--json]
                                  this machine -> peer: address(es) tried, mutual TLS handshake (ms), hello round trip (ms),
                                  registration (serial, admin key id), revocation lists same or exchanged. Nothing is executed
```

- `[fail]` lines go to stderr with cause and fix; a stopped local daemon fails the first form (it publishes the address and receives commands) although `machine run` does not need it.
- First form: the relay time includes DNS and TLS setup (first request); the token time is on the warm connection. A full-access token is a `[warn]` (a machine never needs it); a loopback-only address record is a `[warn]` (peers refuse it).
- Second form, a failure names each address with its error: nothing listens (daemon stopped there), no answer (firewall, asleep), another key answers (wrong address), refused during authentication (not registered there, revoked, clocks, pair secret), no record on the relay (`machine startup enable` there). Exit 1; unknown or ambiguous machine 3; usage 2.
- `--count n` (1 to 10) opens n connections one second apart and prints min/avg/max; the hello is sent in the first 4 only (a peer allows 30 revocation exchanges per minute).

## Waking a sleeping machine (decision 62)

Same LAN only: the packets are sent from THIS machine, so the caller and the target must share a subnet (a machine on another network gets an explicit error and nothing is sent). Nothing is verified on real hardware yet: tune it per peer.

```
machine peer connect <machine> --address 192.168.1.40:47921 --wake-mac aa:bb:cc:dd:ee:ff
    pins the address (it wins over the relay record) and the MAC (typed by you); machine run and machine ping then wake the machine
    when it cannot be reached (type ping-if-not-reachable-magic-packet; --type direct keeps it manual, then --wake wakes on demand)
machine peer connect <machine> --show        the effective values, "(default)" marks what nobody set
machine peer connect <machine> --remove      forget the settings of that peer
machine wake <machine>                       wake now, wait for the answer, print the measured time (ignores the 60 s cooldown)
machine wake-info <machine>                  checklist to prepare THE TARGET: its BIOS/driver/system settings, daemon at login, how to find its MAC,
                                             and the command above filled with what this machine knows (reads local files, sends nothing)
machine run <machine> --wake|--no-wake ...   force or forbid the wake for this command (same on machine ping <machine>)
```

| Setting | Flag | Default | Range | Meaning |
|---|---|---|---|---|
| `probeSeconds` | `--wake-probe` | 5 | 1 to 60 | probe window after each packet |
| `waitSeconds` | `--wake-wait` | 90 | 10 to 600 | total wait for the answer |
| `maxUnicast` | `--wake-max-unicast` | 4 | 0 to 8 | unicast packets at most |
| `maxBroadcast` | `--wake-max-broadcast` | 4 | 0 to 8 | broadcast packets at most |
| `connectTimeoutMs` | `--wake-connect-timeout` | 3000 | 200 to 10000 | one probe attempt (connect and handshake) |
| `settleSeconds` | `--wake-settle` | 0 | 0 to 120 | pause after the answer, before the command |
| `hedgeMs` | `--wake-hedge` | 500 | 0 to 5000 | the first packet leaves when the first attempt has not answered by then, while it goes on (0 = off) |
| `wake.broadcast` | `--wake-broadcast` | the broadcast of the shared subnet | an IPv4 | only needed when no IPv4 address of the peer is known |

- Order (broadcast first since 2026-11-22, measured on one box only): directed broadcast, probe, unicast to the pinned (or last known) IPv4 address, probe, alternating; success stops at once. A flag changes that value and keeps the others.
- Hedge (decision 97): with a MAC, the first packet does not wait for the first attempt to fail (its timeout): it leaves after 500 ms if that attempt is still pending. An awake peer answering within 500 ms gets none; one that is awake but slower can get one harmless packet. `--wake-hedge 0` restores the old order. A wake prints `first attempt at 0.0 s, first packet at 0.5 s (hedged, attempt still pending), answered at 7.9 s`; `machine wake-info` and `--show` show the value.
- Tuning: a wake prints `[ok] "box" answered after 14 s` (the detail `woken by unicast (probe window 3, 4.2 s into its 5 s)` is in the log, `--verbose` shows it); after more than 80% of a window it warns with the command that raises `probeSeconds`. "By unicast" names the last packet before the answer: Wake-on-LAN gives no acknowledgement.
- Only an unreachable or silent peer is woken, never an authentication, registration or revocation failure. A refused connection is not woken either (the host answered at TCP level), but it is probed for the whole wait window in case the daemon is only restarting (for instance right after `machine cli update`); if it stays refused the output says to run `machine ping <name>` once more, then start the daemon there (`machine startup enable` or `machine daemon`). A second wake of the same peer within 60 s by `run --wake` or `ping --wake` sends no packet (it still waits); `machine wake` is explicit and ignores that cooldown (the packet limits still apply).
- The target must SLEEP, not be shut down: its daemon starts at login, so a machine woken from power-off without auto-login does not listen. BIOS/UEFI and driver Wake-on-LAN settings are on the target (on Linux `ethtool <interface>` shows `Wake-on: g`); Wi-Fi targets are unreliable. `machine wake-info <machine>` prints this checklist for the target (macOS and Windows lines are marked UNVERIFIED).
- Trace: `<configDir>/wake-audit.log` (who woke what, how many packets, hash-chained); the settings are in `connections.json` (no secret).

## Who manages the allow list of a machine (decision 68, asked at join: decision 70)

`machine join` and `machine setup` ask it in the step "Allow list", before the candidacy is posted (decision 135), on one line:

```
  Who manages the allow list of "laptop"?   [1] the admin (default)   [2] this machine

  Choice [1]:
```

`--policy admin|local` answers it (scripts). Without a terminal and without the flag the default is `admin` and a `[warn]` says so. Choosing 2 asks the local passphrase once the machine is enrolled. The summary shows `allow list: managed by the admin (policy mode admin)` (or local); `machine status` shows it later. No admin signature is involved: the choice is local to this machine.

| Mode | Who signs the list | Edit with | Use for |
|---|---|---|---|
| `admin` (default) | the admin key | `machine admin allow <machine> -- <command>` on the admin machine | machines you administer from one place |
| `local` | the machine's own policy key, local passphrase | `machine policy allow -- <command>` on that machine | a machine that must not depend on the admin machine (work laptop) |

```
machine policy local enable [--hint <text>]   this machine manages its own list: new policy key, passphrase typed twice; the list starts EMPTY
machine policy allow [--shell s] [--peer <machine>] -- <command>   difference, y/N, local passphrase, signed and installed here (no relay)
machine policy allow --remove -- <command>    withdraw        machine policy allow --list   read-only, no passphrase, any mode
machine policy delegate                       give the list back to the admin: EMPTY until the admin signs one; local key archived
machine status                                shows "policy mode"; machine list shows it for this machine (peers: unknown)
```

- The passphrase is asked every time; nothing is cached. It cannot be recovered.
- Mode `local` refuses admin-signed policies (inbox or `policy install`, audited), mode `admin` refuses locally signed ones. It never enrols a machine and never lifts a revocation: trust still comes from the admin.
- `machine admin allow <machine>` cannot tell that the target is in mode `local` (a peer's mode is not published): the target refuses the document and says why. Allow on the target itself: `machine policy allow`.
- Forgotten local passphrase: the list stays as it is. To go back to the admin: stop the daemon (`machine startup disable`, or `orch kill machine`), delete `policy-mode.json` and `policy-local.json` in the config dir and `_secrets_/policy.key.json`, start the daemon, then have the admin sign a policy (`machine admin allow <this machine> -- <command>`).

## Not retyping the passphrase in the browser (decision 92)

On the Requests page the admin passphrase is typed once: the unlocked key is then kept in the memory of the page and the next Allow signs with ONE click, whatever the lifetime; the optional switch "Safer mode: confirm risky lifetimes" (off by default) asks a second click ("Confirm allow") for a permanent, 50-calls-or-more or over-7-days lifetime. In dialog style the dialog still shows machine, shell, exact command and lifetime; there is no passphrase field. A request whose command is recognised as read-only (a whitelist: `hostname`, `systemctl status x`, `ethtool <iface>`, `cat /sys/...`; never a command with a shell metacharacter) starts from Permanent, with a chip that says why; any other starts from Once (or the last choice); the select can always be changed (decision 99).

- A green bar shows `Admin key unlocked, locks in 4:32` and `Lock now`. Every signature restarts the countdown.
- `Keep unlocked for` sits next to the passphrase field: 1, 5 (default), 15, 30 min, or `Ask every time` (keeps nothing, the passphrase is asked for each signature).
- It locks on: `Lock now`, no signing for the chosen time, closing or reloading the tab. Moving between the pages of the module does not lock it.
- Nothing is stored: not the passphrase, not the key, not the choice (it is back to 5 min after a reload). The CLI is not affected: it always asks the passphrase.
- Risk while unlocked: a hostile script in the page could sign; see threat T-63. Use `Ask every time` or 1 min on a shared screen.

## Requests: what peers asked and could not run (decisions 73 and 74)

A command a peer sends that is not allowed is refused and written to the audit log of the target. `machine requests` reads that log; nothing is run or changed.

```
machine requests                  the pending list of THIS machine: refused because not allowed, newest first, with the exact command to allow each
machine requests --history [--peer <machine>] [--since 30m|2h|3d|2026-11-20] [--event run|refused|session|document] [--limit <n>]
machine requests <machine>        admin machine: the pending list of a peer (asks the admin passphrase; nothing is run on the peer)
machine requests --all            the same for every peer, one passphrase; a peer that cannot be reached is reported, the others are shown
```

```
requests waiting for approval on laptop (2 commands refused because not allowed, newest first):
  thinkcentre -> sh "df -h"  1 time, first 21:59 (1 min ago), last 21:59 (1 min ago)
      machine admin allow laptop --shell sh -- "df -h"
  thinkcentre -> sh "ls"  3 times, first 18:55 (3 h ago), last 21:55 (5 min ago)
      machine admin allow laptop --shell sh -- ls
```

- Pending groups are (machine, shell, command). A command the policy allows now is not listed. Up to 100 groups (`--limit`), the total is shown.
- In mode `local` the next command is `machine policy allow ...`, to run on that machine. In mode `admin`, `machine admin allow` allows the command for every peer (the default list).
- A broken audit log is a `[warn]` with its line and the verified part is still listed; what follows the break is marked `[UNVERIFIED]` and never pending. Keep a copy, then move the file away (the daemon refuses to start on a broken log).
- The remote view needs the admin key on the machine that asks and a peer that runs this version (`peer too old: update it with machine cli update`). It lists the pending requests only; a peer allows 6 such lists per minute and audits each one. The history is read on each machine.
- **`machine run` waits by default (decision 81).** A not-yet-allowed request is held up to 10 min instead of being refused at once. **A script that relied on the immediate refusal now waits up to 10 min: add `--no-wait` to its `machine run` calls, or run `machine run-defaults --on-refusal fail` once on the machine that runs it.** Flags: `--no-wait` (= `--on-refusal fail`), `--wait <10s..60m>` (implies `--on-refusal wait`), `--on-refusal wait|fail`; `--no-wait` with `--wait` is refused. Precedence: flags, then the machine setting (`machine run-defaults [--on-refusal wait|fail] [--wait 10m] [--reset]`, file `run-defaults.json` in the config folder, a damaged file is an error naming the fix), then the built-in default (wait 10m). `machine run-defaults` and the last line of `machine status` show the effective value and where it comes from. When the wait comes from the default or the setting, stderr says once, when the target has not answered after 2 s (an allowed command prints nothing), `no answer yet: waiting for approval on <machine> or still running, up to 10m (default; --no-wait to fail at once)`. The hold limits (5 per peer, 10 per machine by default; the owner of the target changes them with `machine hold-limits`, 1 to 20 and 1 to 50) apply to default runs: `hold-limit-peer` / `hold-limit-machine` say to wait for the owner to answer the pending ones, or to use `--no-wait`. A target that runs a version without the hold refuses at once and the caller warns (`did not hold the request`, update it with `machine cli update`). **An entry that used up its `--times` calls or expired is held too** (the owner sees `renew: entry used 1 of 1 call(s)` / `expired at <time>` and the entry it renews); `--no-wait` refuses it at once with `exhausted` / `expired` and the fix. **The caller can say what it would like** (`machine run <machine> --times 3 --why "rerun after the fix" -- <command>`, or `--for 30m`, `--for permanent`): the owner sees it as `asked by the caller` (never as its own choice) in `machine requests` and on the Requests page, the Allow starts from it (lifetime pre-filled, `machine admin allow ... --times 3` suggested), permanent or large asks are flagged, and nothing is applied until the owner edits and signs. A value out of range is refused by the target at once; a target older than this version refuses the request (`machine cli update` there); `--no-wait` with these flags is refused (nobody would read them).
- `machine run <machine> --wait 10m -- <command>` (10 s to 60 min; the target caps it at 30 min by default and says so) keeps a not-yet-allowed request open instead of refusing it at once: the owner sees it first in `machine requests` and on the Requests page (time left, Allow, Deny). An Allow (the same signed entry as always, even `--times 1`) runs it at once; `machine requests --deny <id> [--reason <text>]` (no passphrase; the Deny button of the Requests page takes the same optional reason) answers `refused by <machine>: denied: <reason>` (or `denied by the owner, no reason given`); the deadline answers `refused: not-listed` with `waited 10m, nobody answered`. 5 held requests per peer and 10 per machine by default (`machine hold-limits` on the target, no restart); a restart of the target daemon ends them (the caller sees the connection end and can resend). Progress goes to stderr every 30 s, `--json` stdout stays one document. Spec: hold-for-approval.md.
- `machine requests <machine>` and `--all` also list what the peer HOLDS (WAITING NOW, with the exact `machine admin allow` command: it reaches the target directly, or through the relay inbox (5 s poll while it holds a request), and the held run then proceeds). Deny a held request on the target (`machine requests --deny <id>` there). `--full` shows whole commands. If a held request uses `cmd` and the target is Linux/macOS, the caller needs `--shell sh`.
- Direct delivery (decision 86): `machine admin allow`, the Allow button, revoke, approve and `notify-to` first hand the signed document to the machine over the peer channel; the output says `Delivered directly to <m> (installed, 0.4 s)`, or `<m> is not reachable directly: stored in the relay inbox ...` with the cause. `machine list` and the Machines page show `reachable:` per machine. After Allow the page lists the steps (signed, delivered, installs, released) with a progress bar; it shows a success only when the target reports the end of the hold, else `no confirmation from <m>` after 3 minutes.
- The Requests page shows this machine and, on the admin machine, a "Load the other machines" button (PIN, admin passphrase each time) that adds the held and refused requests of every peer, with a machine filter and Allow per machine.
- Request notices (decisions 83, 84): a target that holds or refuses a request tells the machines of an admin-signed list, without any passphrase on the target. A machine that joins receives the list with its approval (nothing to run). `machine status` shows `request notices: sent to <machines>` or `no recipient list yet`. On the admin machine `machine admin notify-to --list` shows the recipients and, per machine, whether it holds the current list (`machine requests <machine>` confirms it); `machine admin notify-to <machine>...` chooses the recipients and sends the list to every trusted machine. A machine on an older build deletes the list unread: `machine cli update` there first. Spec: request-notices.md. A refused or expired notice on the Requests page is removed with its Dismiss button (no PIN; "Clear expired" removes the expired ones), or at once by Allow when the command is already allowed; it never touches the audit log (decision 100).

## What was sent and received: `machine log` and the Activity page (decision 82)

- `machine run` records every run it sends in `<config dir>/run-log/` (when, to whom, the command as typed, how it ended). 5 MiB per file, the newest 5 files are kept. Never put a secret in a command: it is stored.
- `machine log` lists what this machine sent and received, newest first: `machine log --sent --since 2h`, `machine log --machine nas --outcome refused`, `machine log --text df --limit 100 --offset 100`, `--json` for scripts.
- Watch a target live: `machine log -f` on it (`--received` for what peers ask it, `--sent` for its own runs, `--since 10m` to see the last minutes first). Each new entry is one line as it happens, never wider than the terminal (`--width <n>` forces it, 40 to 300): accepted (`running`), then its exit code and run time, refusals with the reason, holds. Documents, sessions and notices are hidden unless `--all`. Ctrl+C stops. `[warn]` lines name a damaged line or a broken audit chain; `[info]` says when a log was cut or rotated. See run-log.md.
- Columns: RESULT (ran, refused, denied...), EXIT (the code; green 0 and red otherwise on the page, `timed out`, `killed`, `-` when nothing ran), RAN (run time of the command on the target; `~` = estimate for an entry written before it was recorded), WAITED (time held for the owner).
- The module page Activity shows the same list with direction, machine, outcome and period filters, 25/50/100 rows per page, first/previous/next/last, and the exact count (`1-25 of 1,234`). Filters and page are in the address: copy it to share the view.
- `page N is beyond the last page`: ask a lower page. `recounted from the start`: a log file was changed other than by appending, the totals were recomputed.
- `[warn] this run is NOT recorded in the run log`: the run itself went through; fix the permissions or free the disk of the folder named. See run-log.md.

## Setting up the target: `machine install` (decision 87)

Run in a terminal ON the target (a local command, never remote). Items, Linux only: `suspend` (see `install.md`) and `idle-suspend` (the box suspends by itself when really idle, see `idle-suspend.md`).

```
machine install                      one block per item: state, what it does, last decision (alias: machine install status; --json)
machine install suspend --dry-run    every file and command, nothing changed (no terminal needed)
machine install suspend              the same, then sudo (your own password is the confirmation, Ctrl-C stops; no y/N question, --yes is kept and does nothing) installs the script and the sudo rule
machine install suspend --check      the state of this item, no password; exit 0 only when installed and up to date
machine install suspend --refresh    write both files again even when up to date (repairs a script or a rule changed by hand)
machine install suspend --remove     remove exactly what it installed, then check that the state reads "not installed"
machine install idle-suspend --dry-run             the three files (script, systemd service and timer) and every command, nothing changed
machine install idle-suspend --minutes 30          install; the box suspends after 30 min of real idleness (1..1440, default 30)
machine install idle-suspend --minutes 5 --refresh change the idle time (5 min to test), restarts the timer
machine install idle-suspend --rdp-minutes 20      with an RDP window open, suspend once the keyboard/mouse input has been idle that long (1..1440, default 20)
machine install idle-suspend --ssh-minutes 20      with an ssh terminal open, suspend once it has had no keystroke that long (1..1440, default 20); a login without a terminal (scp, rsync, Herdr) keeps the box awake while it moves 2048 B/s or more
journalctl -t machine-idle-suspend -n 20           every decision with its reason; keep awake: touch /run/machine-keep-awake
sudo apt install xprintidle                        needed to read the keyboard/mouse input idle time (without it an open RDP window always keeps the box awake)
machine install idle-suspend --refresh             after an update of machine (status says "outdated") or after installing xprintidle
```

With xprintidle installed the keyboard/mouse input idle time decides: with an RDP connection open the box suspends once the input has been idle for `--rdp-minutes` (default 20) and the other checks pass (the suspend comes `--rdp-minutes` + 1 to 2 checks after the last input: 21 to 22 min with the defaults; the timer runs every 30 s, 1 min or 2 min from the smallest of `--minutes`, `--rdp-minutes`, `--ssh-minutes`, and every check writes one journal line); without one the input must be idle for `--minutes` and the usual timer applies (about twice `--minutes`). After every resume nothing suspends for `--wake-grace-minutes` (default 5, 1..60; journal `not idle: wake grace (N min left)`). `--dry-run` and `status` print the delay computed for your options. Every established ssh connection is tested: one WITH A TERMINAL keeps it awake while its last keystroke is more recent than `--ssh-minutes` (default 20; the most recent terminal counts; its traffic is ignored); one WITHOUT a terminal (scp, rsync, `ssh host command`, the permanent Herdr stream) keeps it awake while it moves at least 2048 B/s on average between two checks (an idle Herdr stream is about 200 B/s) and on its first check. Anything unreadable counts as activity, the journal says why. A slow job under 2 KB/s with a low load can still be cut: run it with `ssh -t`, under `systemd-inhibit --what=sleep` or with a keep-awake file. Machine peer connections always keep it awake. Without `xprintidle`, or when it cannot be read: an RDP connection counts as activity (`not idle: rdp connected (xprintidle is not installed: sudo apt install xprintidle)`), and without RDP the timer alone applies and every line says `(input idleness not checked: ...)`.

States: `not installed`, `installed` ("installed, up to date"), `outdated`, `partial` (names the missing part), `foreign` (a file machine did not write: never touched), `unsupported here`. `machine status` prints one line for the installed items (`installed: suspend (up to date)` or a `[warn]` with `--refresh`), nothing when none is installed. See `install.md`, "Lifecycle".

It then prints the line for the admin machine (`machine admin allow <machine> --shell sh -- /usr/local/bin/machine-suspend`), how to run it and how to wake the machine (`machine wake <machine>`). Once allowed in the default list, every trusted peer can suspend the machine; a per-peer list restricts that. Windows and macOS: `not supported on <platform> yet (supported: linux)`.

## Rules a user meets

- Rename (decision 115): `machine admin rename macbook-pro-de-wadeck mac-m2` shows `old -> new`, the uuid and the serial, asks y/N and the passphrase, then sends the re-issued registration to the other machines and to the machine itself (a document of its own kind, `self-registration`). The expiry is unchanged. Policies, aliases and connection settings follow through the uuid; `machine run <old-name>` stops working; run-log lines already written keep the old name. A name used by another machine, a lookalike (hyphens only) or an alias of another machine is refused. The Machines page has a Rename action on every row. This machine (the admin machine) is renamed the same way (decision 120): it holds no registration of itself, so ONE new registration (valid 365 days from now, not the old expiry) replaces the one each peer holds; this machine takes the name at once, each peer gets a normal `peer` document with the pair secret unchanged, so sessions and sleeping peers keep working; a sleeping peer shows the old name until it reads its inbox. If a sending failed: `machine admin rename <new> <new>`.
- Network aliases (decision 116): `machine admin alias set box thinkcentre` on the admin machine shows `box -> thinkcentre`, the uuid, asks y/N and the passphrase, signs the list and sends it to every machine (document kind `aliases`); `box` then resolves on every machine that installed it (`machine resolve box` says `via network-alias`). `rm <alias>`, `list` (no passphrase) and `send` (sends the stored list again: the retry printed after a failed sending, and the retry of a machine that missed it) complete it; a machine approved later receives the stored list with its approval. An alias points to a uuid, so a rename keeps it; it is refused when it equals or looks like (hyphens, case) a machine name or another alias, or for an unknown or revoked machine; repointing is `rm` then `set`. Local aliases (`machine alias ...`) were removed (2026-11-29): the group fails with exit 2 and points to `machine admin alias set`; `machine list` shows the aliases. Pending: a real-network check.
- Command groups (decision 66): `machine <group>` alone shows the current state, read-only: `admin` the candidacies waiting for approval (never asks, never approves; `machine admin approve [<id>]` does), `peer` the peers, `startup` the job status, `cli` the versions, `alias` the aliases, `policy` its help. `machine <group> --help` (or `machine <group> help`, `machine help <group>`) is the help of the group, `machine <group> <subcommand> --help` of one subcommand. An unknown subcommand is a usage error (exit 2) with the list.

- Name: the computer name, lowercase (`Midgard2.local` becomes `midgard2`); `--name` overrides it at creation. It is the signed reference. A friendlier label on every machine: `machine admin alias set <alias> <machine>` (decision 116).
- Passphrase: 12 characters minimum, a warning below 20; a typo or a too-short entry is asked again (3 attempts, then nothing is created); prompts are short, the explanation is printed above them; `--generate` or an empty answer gives a random one, shown once. It cannot be recovered.
- Signing commands (B3, 2026-12-22): `admin allow`, `allow-set`, `block`, `cmd-alias`, `alias`, `rename`, `notify-to`, `share-key`, `sign-policy` and `policy allow|block|cmd-alias|delegate` ask a wrong admin (or local) passphrase again, 3 tries in all, with the hint each time (`Wrong passphrase, try again (2 left)`); the third failure is `[fail] wrong passphrase: nothing was signed or sent` + `Fix:` + `Details: <log>`. After the passphrase `Signing...` is printed at once, then one delivery line per machine (`laptop   delivered`). A successful allow is the entry line, `Signing...`, the delivery line and `Then: machine run ...` (4 lines for one machine); block, cmd-alias and rename are 3. The version, uuid, validity, size, shell choice and rollout notes go to the command log (`--verbose` shows them).
- Passphrase hint (decision 57): optional, asked after the confirmation (Enter = none) or `--hint <text>` (admin init, setup); 80 printable ASCII characters, never the passphrase itself (refused if it contains it). Shown as `Hint: ...` above every unlock prompt on every machine. Stored in clear in the key file: see the threat model.
- Times are local with a relative hint (`expires in 15 min (16:07)`); `--json` keeps ISO strings and epoch seconds.
- Typed entries and lifetimes (decision 79): `machine admin allow <machine> --shell sh --times 5 -- "orch logs <job:name> --tail <n:int(1,500)>"`. A placeholder is `<label:type>` (types `int(min,max)`, `duration(min,max)`, `name`, `port`, `hexid(n)`, `uuid`, `enum(a|b)`), each accepting only a short whitelist of characters; a value never starts with `-`. Before the passphrase the command prints the template, the lifetime and two accepted and two refused examples; a typed entry on `sudo`, `git -c`, `orch add` ... is signed only after a loud `[warn]`. Lifetime: permanent by default, `--times N`, `--for 2h`, `--until 2027-02-01` (at most 10000 calls / 365 days); allowing again with other limits replaces them; `--renew` replaces an entry that is used up or expired even with the SAME limits and starts its counter again (it is what the Allow of a held renewal does; a renewed entry makes the policy version 2). `--remove` takes the text or `--index <n>` (the number `machine allowed` shows); a text held under several shells is listed, nothing signed. A policy with a typed entry is version 2: the target needs `machine cli update` first. Details: `typed-parameters.md`.
- The shell is part of the exact entry (decision 71). From a Windows machine to a Linux target: `machine admin allow thinkcentre --shell sh -- ls`, then `machine run thinkcentre --shell sh -- ls`, or once `machine peer connect thinkcentre --shell sh` (default shell of that machine on this one; `--no-shell` removes it). `machine admin allow` prints the exact `machine run` that matches. A `not-listed` refusal says when the same command exists under another shell. `machine allowed <machine>` lists what the policy signed here allows (read-only). The module page Allowed (next to Requests) shows the same lists in the browser for every machine, with a search and a machine filter and the line `N entries on M machines`; it says when a list is what the admin signed here and may differ from the one installed on the target, and why the calls left are not shown for it. It has no edit or remove button yet: change a list with `machine admin allow` / `machine policy allow`, or with the Requests page for a held request (decision 104).
- `machine run <machine> -- <command>` needs no local daemon. The daemon of the TARGET machine must run (`machine startup enable` there) to receive the policy and the command. `machine list` says so per peer: `On "laptop" run machine startup enable ... then run machine list again here`.
- `no-policy` right after `machine admin allow` (decision 70): the policy is in the relay inbox of the target, not installed yet. A target without a policy reads its inbox every 10 s for the first 5 minutes after its daemon starts, else every 60 s: retry shortly. `machine run` adds `a policy (version N) for <machine> was signed here <age> and sent through the relay: it is not installed yet; retry in about N s` when it recorded one less than 15 minutes ago. Still refused after a few minutes: is the daemon of the target running (`machine list`, `machine startup enable` there)? Is the target in mode local (`machine status` there; it refuses admin-signed policies)?
- `machine admin allow` assumes the target has no policy when none was signed on this machine; a target holding a policy signed elsewhere refuses it ("policy changed, reload").
- After `machine admin revoke`, `machine status` lists the revoked machines apart (`laptop  uuid 5c8179d2  revocation installed here 3 min ago (15:52)`); `machine admin forget-relay-record laptop` and `machine admin resend laptop` take the name, the uuid or a uuid prefix.
- `join --no-wait`, `join --resume`, `admin login <code>`, `admin approve <id>`, `init`, `admin init` stay for scripts and interrupted runs.
- Diagnosis: every command writes a trace into `<configDir>/logs/<day>.ndjson` (the command line, its `[ok]`/`[warn]`/`[fail]`/`[info]` lines, the exit code and duration); `machine cli logs` (`-f` to follow) shows it, together with the updater and daemon lines. 8-digit and 25-digit codes are replaced by `<code>`; passphrases and the generated passphrase are never written. `--help` and `--version` are not traced. A log that cannot be written is a `[warn]` on stderr.
