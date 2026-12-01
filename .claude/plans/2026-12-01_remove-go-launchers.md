# Plan: remove the per-OS Go launcher executables

**Date:** 2026-12-01. Study only, nothing edited, nothing run (read of source and `orch --help`). Origin: peer request from orch-owner (low value, a corporate MDM flags the exes). Paths relative to `machine/` unless prefixed. **[V]** = read, file:line given. **[U]** = not verified.

## 1. Gaps (what could not be verified)

| # | Gap | Why it matters |
|---|---|---|
| U1 | `orch` job running `node <bundle> daemon` hides its window on Windows: only the flags are read (`orchestrator/packages/orchestrator-cli/supervisor-rs/src/proc.rs:14-22`: `cmd.exe /d /s /c`, `CREATE_NO_WINDOW`). No orch doc states the guarantee for a console child. Not run | the one UX risk of the change; needs a 5 minute manual check on Windows before shipping |
| U2 | `restartOnExit` with a node job after `POST /quit`: orch docs are command-agnostic (`orchestrator/docs/daemon-config.md:276-291`), but `packaging.md:228` (untested end to end) is still open for the exe AND would be for node. No machine test uses a real orch for a restart | the update chain (decisions 38b, 122) depends on it |
| U3 | Behaviour of `npm install -g` when the new wrapper drops `optionalDependencies`: does npm remove the old `@wadeck-app/machine-cli-<plat>` package? | leftover exe in `node_modules` (harmless, but MDM still sees it) |
| U4 | Oldest installed version whose updater spawns the NEW bundle's `cli post-update` | the migration runs in new code only if this holds (code says yes, `updater/spawnPostUpdate.ts:6-9`; never run for real, `packaging.md:244`) |
| U5 | A single quote in a path for the plain node form on Unix (orch-owner said unsupported for the env-prefixed form, `packaging.md:299`); `quoteArg` escapes it and `startup.test.ts:24` expects that | edge case, keep the existing refusal if orch cannot carry it |
| U6 | Real job registered on this machine: not read (`machine startup` / `orch show` may start the orch daemon) | which form the owner's machines run today |
| U7 | Whether the corporate MDM also flags `wscript.exe` + `machine-daemon.vbs` (likely, but not known) | the VBS wrapper disappears too, which helps |
| U8 | Windows: running `machine.cjs` from `node_modules` is not locked by `npm install -g` (`packaging.md:173` says "[U] not tested for machine"). orch's own daemon runs the same way (`orchestrator/docs/watchdog.md:3`, node watchdog replaced its Go launcher) | EBUSY on update; the node form removes the only reason staging existed, but the bundle itself is not staged |
| U9 | Decision 77 conflict: `_index.md:98` says WITHDRAWN, not shipped; the code (`startup.ts:153`, commit 1d840eb) and `startup.md:24` ship it | the spec must be reconciled in the same step |

## 2. Facts (1) every dependency on the launcher

| Area | Dependency | Evidence |
|---|---|---|
| Job form | `DaemonForm = launcher \| launcher-wrapper \| development`; `daemonCommand` builds the three; `development` = `"<node>" "<bundle>" daemon [--config-dir]` already exists, already tested for quoting | `startup.ts:44,126-159`, `startup.test.ts:23-24` |
| Planning | `planDaemon` chooses launcher when the platform package resolves, else development with a `formNote` | `startup.ts:205-233` |
| Registered form | `registeredForm` parses legacy commands (env prefixes, wscript, `machine[.exe]`); `isMachineJob` (disable ownership) relies on it | `startup.ts:179-189,513-518` |
| Enable | stages launcher before orch, prunes `bin/<stamp>` after, junction sync, Unix PATH part | `startup.ts:434-452` |
| Status | compares command AND wrapper file AND junction | `startup.ts:624-647` |
| Staging lib | table `PLATFORM_TARGETS`, `findLauncher`, `stageBinary`, `pruneStaged`, `wrapperScript`/`stageWrapper`/`wrapperState` (the VBS), `stagedLauncher` | `platformBinary.ts:11-236` |
| Junction | `<configDir>\bin\<stamp>\node_modules` -> global `node_modules` so the staged exe finds the bundle | `bundleLink.ts` (whole file, 108 lines) |
| CLI text | `FORM_TEXT`, "the job needs Node >= 24 on its PATH: the launcher starts node", pruned-launcher lines | `cliStartup.ts:19-20,34,52-54`; help text `cli.ts:196,218` |
| Post-update | calls `startup.enable` first (command change => `ensure --restart-if-changed` => hard restart), then busy-aware quit; comment names the launcher sentinel | `postUpdate.ts:11,41,55-61` |
| Self-check | `launcher-folder` (writable `<configDir>/bin`) and `platform-package` (installed + exact pin == stamp) are FAILING checks => the updater rolls back a release lacking them | `selfCheck.ts:60-66,77-96`; wiring `cliMeta.ts:14,144-145` |
| Shim | `SUPPORTED` list must equal `PLATFORM_TARGETS` (test) ; shim never runs the launcher | `ci/templates/bin-machine.cjs:7,27`, `packaging/shim.test.ts` |
| Packages | one platform package per OS, `optionalDependencies` pinned, hash-reuse version `<build>-bin.<hash12>` | `packaging/platformPackages.ts:41-57,67-87,93-113`, `packagesWriter.ts:14-24,55-78`, `publishPlan.ts`, `publishFlow.ts` |
| Launcher build | `ci/launcher.config.json`, `ci/launcher-main.go.tmpl`, `ci/launcher-main_test.go`, `ci/scripts/build-launcher.sh`, `dist-launcher/` (gitignored: `.gitignore:21-22`) | files listed |
| CI scripts | `generate-platform-packages.mjs`, `pin-platform-versions.mjs`, `publish-platform-packages.mjs`, `restore-exec-bits.sh` (exists only for launcher exec bits, `restore-exec-bits.sh:2-4`), `smoke-packed.sh` (platform tarball, "platform package absent" case `:178-185`), `verify-lib.sh:67-73` (`assert_platform_package_installed`), `verify-install.sh:22` | listed |
| Workflow | `setup-go` x2 (`publish.yml:57-60,109-113`), `go mod download` (`:67-72`), goversioninfo (`:127-133`), Build Go launchers (`:135-138`), exec-bit step (`:141-151`), generate (`:169-171`), restore-exec-bits (`:210,248`), smoke (`:213`), hash-reuse publish (`:275-280`), verify-install/update (`:290,327`) | `.github/workflows/publish.yml` |
| Tests | `launcherGo.test.ts` (309 l, builds Go), `startupLauncher.test.ts` (277), `startupWrapper.test.ts` (322), `startupBundleLink.test.ts` (169), `bundleLink.test.ts` (148), `platformBinary.test.ts` (216), `startup.test.ts` (launcher cases), `selfCheck.test.ts` (platform cases), `packaging/{ciScripts,packagesWriter,packagingScripts,platformPackages,publishPlan,shim}.test.ts` | line counts via `wc -l` |
| Docs | `README.md:380,397`; `packaging.md` (58 hits: 1.1, 1.6, 3.1-3.8, 6 rows 9.2/9.2a/9.3/9.4/9.8, 8); `_index.md` decisions 1, 38a, 38c, 63, 77 and open row 14; `startup.md:23-27,36`; `evidence.md:142-152`; `detached-jobs.md:201` (Q4) | grep |
| NOT dependent | the daemon (no `config.restart`, no launcher env: grep of `packages/*/src` finds none outside startup/platformBinary/bundleLink); `LAUNCHER_BUNDLE_OVERRIDE` in `backend.realServer.integration.test.ts:57` is shared-cli's `resolveOwnBundlePath` contract, unrelated | grep |

Old features the launcher gave and what replaces them:

| Launcher feature | After removal |
|---|---|
| Job Object (node dies with launcher) | orch supervisor ends the tree: `taskkill /T /F` (`proc.rs:36-45`) / process group |
| `<configDir>/logs/<day>-launcher.log` (node missing message) | orch job log (`orch logs --job machine`); `[hint]` text in `cliStartup.ts:34` and `README.md:397` rewritten |
| `node` found by PATH | absolute `process.execPath` in the command (see risk R3) |
| `config.restart` sentinel | not used by machine (`postUpdate.ts:41`) |

## 3. Facts (2) detection and migration of an already registered launcher job

| Step | Fact | Evidence |
|---|---|---|
| Detect | `registeredForm(command)` already returns `launcher` or `launcher-wrapper` (legacy wscript with or without the 12 hex hash) or `development`; `status` shows `registered form` and `upToDate = command === expected` | `startup.ts:179-189,645-646`, `cliStartup.ts:106` |
| What orch calls "outdated" | NOT a job state. `outdated` is orch's own start-at-login entry (`orchestrator-cli/src/startup.ts:305-307,469`, re-registered silently, `docs/watchdog.md:5` calls for removing that detection one release after phase C). For a job there is only `ensure`: `added/updated/unchanged`, compares only flags passed | `orchestrator-cli/src/cli.ts:1462-1512` |
| Rewrite | `orch ensure startup machine --command <new> --restart-on-exit --timeout 0 --restart-if-changed --liveness-strategy portFile --liveness-port-file <f> --json` (`startup.ts:444`): command differs => `updated`, then `restart-job` (tree kill, wait up to 15 s, immediate start, not counted in `maxRestarts`; a refused start = exit 1 "updated but not restarted") | `cli.ts:1503-1511`, `packaging.md:297` |
| Who runs it | `cli post-update` of the NEW bundle after every update, only when the job exists (`postUpdate.ts:51-61`); also `machine startup enable` by hand | spawned by `spawnPostUpdate.ts:6-9` |
| Problem found | the migration `ensure` restarts the daemon at once, BEFORE the busy gate (`postUpdate.ts:55-71` runs enable first). An AUTOMATIC update would cut held requests and running commands, defeating decision 122 / T-76, once per installed machine | `startup.ts:444`, `postUpdate.ts:55-71` |
| Staged leftovers | `<configDir>/bin/<stamp>/` (exe, vbs, junction) is pruned only by `enable` and only for other stamps (`startup.ts:448`); the daemon does not prune at start (no call outside startup.ts) | grep `pruneStaged` |

## 4. Facts (3) `--restart-on-exit`

| Item | Fact |
|---|---|
| Documented | generic: restarts after exit 0, failure, signal, timeout; never after `orch kill` / `restart-job`; 10 restarts per 300 s then `restart_abandoned`; use `--timeout 0` (`daemon-config.md:276-291`). `orch --help`: "A job with the default 300 s timeout is killed and restarted every 5 minutes: use --timeout 0" |
| Stored command re-read at restart | orch-owner, from code (`packaging.md:299`): restart re-reads the STORED command string. Good for migration: stored node command is what runs after a `quit` |
| Tested in machine | stored-command round trip with a throwaway job (`startup.md:38-40`); NO test of restart-on-exit for exe or node (`packaging.md:228`). The exe case is equally unverified, so the node form is not worse |
| Node form removes one hop | exit code of node reaches the supervisor directly; the VBS `WScript.Quit code` relay (`platformBinary.ts:177-178`) disappears |

## 5. Facts (4) Windows console window and the VBS wrapper

| Item | Fact |
|---|---|
| Supervisor spawn | `cmd.exe /d /s /c "<command>"` with `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP` (`proc.rs:14-22`). A console child (node.exe) of a no-window console inherits it, so no window is expected; **not stated in any doc, [U1]** |
| Why the VBS exists | NOT window hiding. It exists because `orch.cmd`/cmd cannot carry `LAUNCHER_BUNDLE_OVERRIDE` (`startup.ts:41,144-147`, `platformBinary.ts:174-178`); window style 0 is a side property. The Go exe is a GUI (`-H windowsgui`, `packaging.md:14`) so it needed no hiding either |
| User doc `C:\Users\Wadeck\.claude\docs\windows-hidden-process.md` | read: about starting a process FROM node without a terminal (`windowsHide` unreliable through cmd/npx chains). Does not cover a job started by the Rust supervisor; it supports keeping `CREATE_NO_WINDOW` in the supervisor as the answer, not the VBS |
| Existing evidence for node under orch | orch's own watchdog starts `node` hidden, detached (`docs/watchdog.md:12`); the machine `development` form is the current fallback of checkouts (`startup.ts:212-217`) |
| After the change | no wscript, no vbs, no junction, no `LAUNCHER_BUNDLE_OVERRIDE` in any job |

## 6. Facts (5) security review

| Question | Answer |
|---|---|
| Trust the staged exe path and platform pin gave | Integrity of three unsigned native binaries from the same publish token, pinned by exact version in the wrapper (`platformPackages.ts:93-113`). No signature or provenance exists for ANY package (T-23, AR-9, decisions 38/38a) |
| T-rows that name the launcher or staged exe | None. `threat-model.md` grep: only a sibling kit row (`:51`) and T-23/AR-9 (update channel, not the exe) |
| Did the launcher verify the bundle? | No: kit Go sources have no hash or signature check (grep of `go-launcher/*.go`); it ran whatever bundle `LAUNCHER_BUNDLE_OVERRIDE` named, from `node_modules`. The code executing in the daemon is identical in both forms |
| What replaces it | Absolute node path + absolute bundle path in the orch job command (`registry.json` of orch, user-owned). Bundle lives under `<npm root -g>` (user-owned on Windows `%APPDATA%\npm` and nvm; may be root-owned on system installs). Same principal as before: the user's own processes (already able to edit orch's registry and `node_modules`) |
| Widening of rights | None. No peer, request or signed document influences the command (hard rule 4 unchanged). `isMachineJob` must keep accepting legacy commands so `disable` still removes migrated and unmigrated jobs |
| Net effect | Smaller trusted set: three native binaries and a script host dependency removed; T-23/AR-9 unchanged (same channel) |
| Spec needed | one new decision (next free: 126) and a T-79 delta row: "no native binary is shipped, job runs node + bundle; widens nothing; AR-9 unchanged". Add to AR-9 wording that the supply chain has one fewer artifact class |

## 7. Design

New default form (all OS): `"<node>" "<bundle>" daemon [--config-dir "<dir>"]`, i.e. the existing `development` form, renamed `node` and no longer "development".

| Choice | Recommendation | Alternative |
|---|---|---|
| Node path | absolute `process.execPath` of the process that runs `enable` (already tested). Post-update uses the updater's node, so an automatic update refreshes it | `node` by name (follows `nvm use` like the launcher, but PATH of the job is unverified, decision 77 history) |
| Platform gate | keep `SUPPORTED = win32-x64, darwin-arm64, linux-x64` as one constant in a small module (shim + self-check), no package behind it | drop the gate (machine-exec has per-OS code, decision 39 matrix is a product statement) |
| Wrapper package | still generated (`bin/machine.js`, `machine.cjs`, `machine-updater.cjs`, `app-module/`), no `optionalDependencies` | - |
| Legacy parsing | keep `registeredForm` legacy detection for at least the migration window, new form names `node` / `legacy-launcher` / `legacy-launcher-wrapper` | - |
| Migration restart | when `registeredForm` is a legacy form and the update is AUTOMATIC: `ensure` WITHOUT `--restart-if-changed` (new ctx flag), then the existing busy-aware `restartForUpdate`/`quit` restarts through the STORED (new) command (`packaging.md:299`). Manual: keep `--restart-if-changed` plus the existing warning | accept an immediate restart once (cuts holds) |
| Staged leftovers | `enable` removes the whole `<configDir>/bin/` once orch accepted the job (skipped entries reported and retried: a running exe is not deletable on Windows); daemon start also prunes it (not done today) | leave to the user |

## 8. Order of work (TDD, P-7: each test written first, seen failing)

| Step | Work | First failing tests |
|---|---|---|
| 0 | Reconcile spec: decision 126 (remove launchers), T-79, fix decision 77 inconsistency, mark packaging.md sections superseded (do not delete history), `startup.md`, README. Ask the user the section 11 questions first | none (docs) |
| 1 | `startup.ts`: `planDaemon` always node form; `daemonCommand` drops launcher branch; `registeredForm` returns legacy names; `StatusResult.registeredForm` legacy labelled "outdated: replace with `machine startup enable`" | `startup.test.ts`: enable with a platform package resolvable still writes the node command; status of a stored launcher/wrapper command is `upToDate:false`, `registeredForm:'legacy-launcher'`; `isMachineJob` still true for legacy forms |
| 2 | Migration: `restartIfChanged:false` path for automatic update; `postUpdate` passes `automatic`; prune whole `bin/` after `ensure` returned 0 (order rule `packaging.md:299` kept: ensure BEFORE prune) | `postUpdate.test.ts`: automatic + legacy form + busy daemon => enable called without restart flag, daemon not quit before the gate; `startup.test.ts`: `bin/` removed only after exit 0, skipped entries reported |
| 3 | Self-check: remove `launcher-folder` and `platform-package`; add nothing | `selfCheck.test.ts`: install without platform package passes; old checks gone |
| 4 | Delete code: `platformBinary.ts` (keep the platform constant), `bundleLink.ts`, wrapper/VBS functions, `cliMeta.ts` `findLauncher`, `cliStartup.ts` launcher text, `cli.ts` help | deleting the tests below makes `npm run typecheck` fail on every dangling import first |
| 5 | Delete tests: `launcherGo.test.ts`, `startupLauncher.test.ts`, `startupWrapper.test.ts`, `startupBundleLink.test.ts`, `bundleLink.test.ts`, `platformBinary.test.ts`; trim `startup.test.ts`, `selfCheck.test.ts`, `shim.test.ts` | - |
| 6 | Packaging: `packagesWriter` writes only the wrapper; `platformPackages.ts` loses `platformPackageJson`/`pinPlatformVersions`, `wrapperPackageJson` has no `optionalDependencies`; delete `publishPlan.ts`, `publishFlow.ts`, `generate`/`pin`/`publish-platform` scripts, `restore-exec-bits.sh`, build-launcher, template, config, Go test, `dist-launcher` ignore | `packagesWriter.test.ts`: wrapper manifest has no `optionalDependencies`, no platform folders, no launcher input needed; `ciScripts.test.ts` / `packagingScripts.test.ts` updated to the remaining scripts |
| 7 | Workflow: remove setup-go x2, go mod download, goversioninfo, Build Go launchers, exec-bit step, restore-exec-bits x2, platform publish step; wrapper published directly; `smoke-packed.sh` drops platform steps (keep `--version`, `--help`, `self-check`); `verify-lib.sh` drops `assert_platform_package_installed`; keep `verify-update` | `ciScripts.test.ts` parses the workflow: no `setup-go`, no `launcher`; the smoke script has no platform package block |
| 8 | New verification job step (Windows runner, and Unix): register the node form with a real orch is NOT available in CI; instead add a manual checklist (section 10) and, if orch-owner agrees, a `test:relay`-style opt-in test | - |
| 9 | First release with the new wrapper; check `verify-update` (previous = launcher version, current = node) green on 3 OS | CI |
| 10 | Owner checks (section 10) on Windows x2, Mac, Linux; then decide on deprecating old platform packages | manual |

Work 1-3 can ship before 4-7 (one release that already migrates while still publishing launchers is NOT needed: step 1 alone changes the job form; the packages can follow in the next release). Recommended: ship 1-3 first (small, reversible, migrates every registered job), then 4-7 in a second release so a rollback to the first stays inside code that still has the staging helpers.

## 9. Test plan summary

| Layer | What |
|---|---|
| Unit (fake orch, existing harness `startup.test.ts` ctx) | new default form on win32/linux/darwin; quoting of spaces, parentheses, single quote; legacy command parse; status/enable on a legacy job; ownership for disable; automatic vs manual migration restart flags; `bin/` prune order |
| Unit | self-check without platform package; shim platform gate |
| Script/CI tests | wrapper manifest; workflow free of Go; smoke script |
| Real orch (manual, needs user approval, throwaway id via library-only `id`/`restartOnExit` options, `startup.md:38`) | Windows: job with node form, no window; `orch kill` ends the tree; daemon `quit` => orch restarts with the stored command; legacy to node migration on a copy of the old job (one machine) |
| Not automatable here | U1, U2, U3, U8 |

## 10. Risks and rollback

| # | Risk | Mitigation |
|---|---|---|
| R1 | Window flash on Windows (U1) | manual check before release; fallback = keep the VBS only (no exe) in the plan if it flashes |
| R2 | Migration cuts held requests (section 3) | step 2 |
| R3 | Absolute node path breaks after `nvm uninstall` / node upgrade: job fails at start, backs off, `restart_abandoned` after 10 in 300 s (`packaging.md:299`). The launcher looked node up by PATH | automatic update re-registers with the updater's node; `status` shows outdated when another node runs it; document in README; consider `[warn]` in self-check when the registered node path no longer exists (read-only check of the job command) |
| R4 | Old platform packages still installed (U3) | none needed for function; list in README how to remove (`npm rm -g`) |
| R5 | Rollback `machine cli rollback` to a pre-change version: old code re-stages a launcher from the old pinned platform packages | do NOT unpublish old platform package versions; the old wrapper pins them exactly (`platformPackages.ts:93-113`). Rollback then re-registers the launcher form through the old `post-update` |
| R6 | Hand-registered or unknown commands | `registeredForm` returns `unknown`: untouched, as today |
| R7 | `README.md:397` troubleshooting row and `[hint]` mention the launcher | rewrite to the orch job log |

Rollback path for a machine already migrated: `machine cli rollback` (previous version, previous form), or `npm i -g @wadeck-app/machine-cli@<old>` then `machine startup enable` (old code re-registers the launcher form). A registered node-form job also keeps working on the OLD bundle (it is just `node <bundle> daemon`).

## 11. Questions only the user can answer

| # | Question | Default recommendation |
|---|---|---|
| Q1 | Old `@wadeck-app/machine-cli-<platform>` packages on GitHub Packages: unpublish, deprecate, or leave? Unpublish is irreversible and breaks `machine cli rollback` to any version that pins them (R5) | leave; optional `npm deprecate` message later, never unpublish |
| Q2 | Existing installs: accept that every machine migrates at its next update (restart once), or require a manual `machine startup enable` first? | automatic, with step 2 |
| Q3 | Absolute node path (R3) or `node` by PATH in the job? | absolute |
| Q4 | Keep the three-platform gate as a constant? | keep |
| Q5 | Two releases (migrate, then delete) or one? | two |
| Q6 | May I (or orch-owner) run the manual real-orch checks of section 9 on this Windows machine (registers a throwaway job id, no stress)? | yes, with a throwaway id |
| Q7 | Does the corporate MDM also flag `wscript.exe`/`.vbs` (U7)? Not needed to decide | informational |

## 12. Side effects and equivalents to check (sibling repos)

| Where | What |
|---|---|
| orch | already removed its launcher (commit `6eeb094`, `docs/watchdog.md:3`); its migration of a login entry is the precedent (silent re-register, `startup-check.ts:59-63`). orch also still ships a platform binary for the supervisor (`supervisor-rs`, Rust): their request is about machine only |
| queue, task, flow, project | same pattern (launcher only for `start`); machine's shim never used it. Suggest to the user: tell them machine no longer needs `ci-templates` `generate-platform-packages` |
| `singleton-daemon-kit` | `main.go.tmpl` route no longer used by machine; kit questions in `packaging.md:280-282` moot |
| `ci-templates` | hash-reuse publish script suggested for extraction (`packaging.md:300`): not needed by machine anymore |

## 13. Recommendation

Do it. The launcher gave no integrity (section 6), its only job-time function (finding the bundle with a PATH-looked-up node, killing the tree) is covered by orch, and the node form already exists, is tested at command-string level and is what orch itself moved to. Cost is concentrated in one real risk (R2 held requests cut on migration) and one unverified UX point (U1 window). Ship in two releases: (1) node form + migration + self-check relaxed, packages unchanged; (2) delete Go, packages, CI. Do not unpublish old packages. Before release 1, run the Windows manual check (U1, U2) with a throwaway job.
