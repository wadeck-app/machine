# Real run request: `machine distribute -- <command>` (yoga6 + mac-m2)

Status: PREPARED, nothing signed or run. Supersedes `2026-12-25_distribute-v1-real-run-request.md` (obsolete: note/tally and message rights are gone).

Builds: all machines on 2026.12.25-624-1606916e or later (check `machine --version` on both).

## What the admin signs (4 commands, one passphrase each, from yoga6 in Git Bash)

The test command is read-only: `<@machine> --version`, the alias `machine` is the machine CLI itself.

1. Alias on yoga6: `machine admin cmd-alias set yoga6 machine "C:/App/nodejs/node.exe C:/App/nodejs/node_modules/@wadeck-app/machine-cli/bin/machine.js"`
2. Alias on mac-m2: `machine admin cmd-alias set mac-m2 machine "/Users/wadeck/.nvm/versions/node/v24.11.1/bin/node /Users/wadeck/.nvm/versions/node/v24.11.1/lib/node_modules/@wadeck-app/machine-cli/machine.cjs"`
3. Allow on yoga6: `machine admin allow yoga6 --shell cmd --for 1d -- '<@machine> --version'`
4. Allow on mac-m2: `machine admin allow mac-m2 --shell sh --for 1d -- '<@machine> --version'`

Both allows go in each machine's default list (every peer); they expire after one day. Neither path contains a space, so the alias guard accepts them. The yoga6 path is `C:/App/nodejs`, read from this machine's installed daemon command.

## Run and expected result (nothing signed here)

| Step | Command | Expected |
|---|---|---|
| 1 | `machine distribute -- '<@machine>' --version` from yoga6 | pre-check passes, `done (entry n)` |
| 2 | same from mac-m2 (ssh) | `done`, entry n+1 |
| 3 | `machine distribute result <id>` on each machine | `done`, note empty |
| 4 | a command that is not allowed: `machine distribute -- '<@machine>' --help` | refused BEFORE submit, names the machine and the `machine admin allow` fix |
| 5 | `machine distribute status` on each machine | caught up, not divergent |

Not covered: thinkcentre (its tool path is unknown to me and its allowlist is closed), a sleeping peer, a mixed-build network.

## Rollback

Allows expire by themselves after 1d. Remove the aliases with `machine admin cmd-alias rm <machine> mver`.
