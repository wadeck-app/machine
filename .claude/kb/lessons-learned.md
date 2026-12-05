# Lessons learned (machine)

### macOS daemon under launchd cannot open outbound LAN connections until node is allowed in Local Network

**Problem:** A request held on mac-m2 never reached the admin; the Mac audit log had `notice-undelivered ... timeout: the connection did not answer within 10000 ms` (3 attempts), yet `machine requests mac-m2` from the admin still listed it and peers could always reach the Mac.
**Fix:** System Settings > Privacy & Security > Local Network: allow `node` (and `orchestrator` if listed). No daemon restart was needed (notice delivered in the same second afterwards, 2026-12-01).
**Context:** macOS privacy blocks LAN access of a non-Apple binary started in the background (launchd job in `gui/<uid>`); no prompt is shown for a background daemon, and ssh sessions are exempt, so the same node connects fine over ssh. Only OUTBOUND connections fail (EHOSTUNREACH in 1-3 ms), inbound works. A full PATH in the job changes nothing (`connect()` does not use PATH). The audit line of `notice-undelivered` names each address and its error (commit a09dc3d).

### Tell a per-program block from a network problem with the same probe in three launch contexts

**Problem:** A connection failure on one machine looks like a network, firewall or PATH problem and costs hours.
**Fix:** Run the same plain TCP-connect probe (a node script, no Python on this machine, target the peer port such as 47921) three ways: node over ssh, node as a launchd job (`launchctl bootstrap gui/<uid>`), and an Apple tool (`nc`, `curl`) under the same job. Node ssh OK + node launchd EHOSTUNREACH + Apple tool launchd OK = a per-program privacy block, not the network.
**Context:** Measured on mac-m2 (macOS 26.5.2, node 24.11.1 via nvm): ssh 4-6 ms, launchd node EHOSTUNREACH, launchd nc/curl connected; after allowing node: launchd node connected (midgard2 5 ms, thinkcentre 76 ms). The same probe also separates a PATH problem (a full PATH in the job did not help).

### A dsl-ui version served by the running shell is not adoptable until the published app-core-cli serves it

**Problem:** dsl-ui 445 was adopted because `localhost:4850/build-info.json` served it; `app-core-cli dev` and `package` then refused the module ("dsl-ui 445 is newer than the one the shell serves (442)") and the bundle (so CI) would have failed.
**Fix:** Before a dsl-ui bump, check `npm view @wadeck-app/app-core-cli dist-tags` (the CLI bundles its own shell and compares against it), not only the running shell; keep the adoption as a patch until the CLI line matches (done for 445 -> CLI 2026.12.1-276).
**Context:** The running shell can be a local build of app-core ahead of its publication; the module check uses the published CLI's bundled version.

### A failure that happens in the browser before any daemon route leaves no audit trace

**Problem:** An Allow refused by the entry derivation in the page ("token 2 is not a valid fixed word ...") was nowhere in any log, so nobody could tell which request or command it was.
**Fix:** The page reports every failed admin action to the daemon (`POST /admin-action-failed`, closed schema, bounded, rate-limited, labelled "reported by the page"), the CLI writes the same event; decision 125.
**Context:** The audit log belongs to the daemon of the machine where the admin acts; anything that fails before the daemon is reached needs an explicit report path.

### A command that can never be allowed must be refused to the caller at request time

**Problem:** A command with a `<name>`-shaped text was held for approval and only failed when the admin clicked Allow, so the caller kept waiting for nothing.
**Fix:** The target classifies the command with the same function Allow uses and refuses at once (`refused:cannot-be-allowed`, names the offending word and the fix); decision 123.
**Context:** Any check that depends only on the command text belongs at request time, not at approval time.

### Held requests do not survive a daemon restart, so an update restart must wait for them

**Problem:** Five "connection ended while the request was waiting for approval" failures were all a self-update restart of the target daemon (held requests live in memory only).
**Fix:** An automatic update restarts the daemon only when nothing is held and no command runs (deferred, rechecked every 15 s, 70 minute cap); a legacy job is migrated without restart (decisions 122, 126).
**Context:** Changing the registered job command with `orch ensure --restart-if-changed` restarts at once; use the no-restart variant on automatic updates.

### A cancelled CI job with no steps and no runner never got a runner

**Problem:** The macOS `build-and-test` job showed "cancelled" after exactly 15 minutes with no log (HTTP 404), which looks like a failure.
**Fix:** Treat it as queue starvation, not a test failure; the next push re-runs everything (the run of a later commit contains the earlier ones).
**Context:** Runs of earlier commits are cancelled by the next push (concurrency), so only the newest run matters.

### The user must never be the blocker of a test: use a scenario on a local dev server

**Problem:** A page action (Deny) only reached its result after the shell's PIN dialog, and the agent asked the user what they saw instead of testing it.
**Fix:** Run the module on a local dev server with `--scenarios` (`app-core-cli dev packages/app-module-machine --port <free> --ab-tests --scenarios`), open `?scenario=<id>` in a headless browser (the SDK answers the PIN step) and observe the result; use the real machines over ssh for what has no UI secret.
**Context:** Checked for Deny: scenario `requests-two-peers` gives "Denied ... nothing was signed. The caller was told: <reason>"; the real page asks the app-core PIN first, which only the user can type.

### Several agents in one working tree: commit by explicit paths and park the half that cannot ship

**Problem:** Overlapping edits by parallel agents made suites show failures that belonged to another piece of work, and one piece (a dependency bump) could not ship while the other was ready.
**Fix:** Save the unshippable piece as a patch with a README (`.claude/plans/parked-<name>/`), restore the tree to HEAD plus the shippable piece, verify it alone, commit by explicit path list, re-apply the patch when its blocker is gone. Always rerun the full suites yourself.
**Context:** `git add -u` is only safe when every modified file belongs to the commit; untracked files are added by name.

### MSYS rewrites a leading Unix path in a quoted argument

**Problem:** `machine run thinkcentre -- "/home/x/bin/node ..."` reached the target as `C:/Program Files/Git/home/x/bin/node ...`.
**Fix:** prefix the call with `MSYS_NO_PATHCONV=1` (or start the command with a word, not a slash).
**Context:** Git Bash converts any argument starting with `/` for native Windows programs, even inside quotes.
