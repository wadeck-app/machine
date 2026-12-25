# MACH-282: one admin signature per tool for the whole network

Status: option B implemented (`machine admin allow-set-all`, `packages/machine-cli/src/adminAllowSetAll.ts`). Deviations: no core `planNetworkSet` (the pure steps reuse `planSetEntries`/`nextPolicyBodyMany`, entry building lives in the CLI); no `--sign-on-copy` and no `--out-dir` (an unreadable machine is skipped with the fix); `--check` uses the copies held here, no passphrase; this machine is a target by default. `--alias-defs <file|->` (per-machine alias definitions, user correction) added: replaces the manifest `aliases` per machine, so per-OS paths need no per-OS manifest. Spec: `tool-applier-contract.md` section 12. Not done: work package 3 (`allow-set-request.md`, `distribution.md`).

## Findings (facts)

- A policy body is bound to ONE target and to its version chain: `target`, `baseVersion`, `version = baseVersion + 1`, compare-and-set (`policy.ts:134-148`, `:474`, `:581`, `:567`). One signed document cannot serve two machines. A signature is a signature of one body.
- `defaults` already applies to every peer WITHOUT an own list: `effectiveList` (`policy.ts:699-702`); `authorize` uses it (`policy.ts:860`); the replicated-command apply and the `distribute` pre-check use it through `authorizeInShells` / `allowViewFor` (`allowView.ts:10-12`).
- `machine admin allow`, `allow-set`, `cmd-alias set` write ONLY `defaults`: `planSetEntries` reads `current?.defaults` ("the DEFAULT list is where an Allow writes", `allowSetAdmin.ts:47,105`); `nextPolicyBodyMany` edits "the DEFAULT list" (`policyEdit.ts:445-450`). There is no `--default` flag because default is the only target of the admin CLI; the per-peer edit (`peer` in `policyEdit.ts:47-58`) is reached only by the local `machine policy allow --peer` (`adminAllowSet.ts:194`).
- So N x (N-1) is NOT the real cost today for machines without own lists: it is N signatures (one per target), K commands of a tool in ONE body via `allow-set` (`nextPolicyBodyMany`), aliases in the same body (#388, `allowSetAdmin.ts:38`, `policyEdit.ts:454`).
- The N x (N-1) cost only exists for a target that has an own list for the proposer: it uses ONLY that list (`policy.ts:147`), and the admin CLI warns "NOT affected by this change" (`adminAllowSet.ts:191-196`). Seeding an own list copies only permanent defaults (`policyEdit.ts:307`).
- Remaining pain = N passphrase prompts, N reads of the base, N review screens, one `allow-set` decision per machine.
- Manifest v1 has one alias table per manifest (`manifest.ts:61`), no per-OS field (grep `platform` in `manifest.ts`: none). Alias text per OS is not expressible today; a tool must give a text valid on every OS, or use one manifest per OS family.
- Admin CLI refuses fan-out by design elsewhere ("there is no --all, each one is confirmed by name", `adminShareKey.ts:40,127`); that rule is for key copies, not policies, but sets the UX precedent: name the machines on screen.

## Options

| | A. `defaults` only (today) | B. batch sign: one unlock, N bodies | C. new network document kind | D. carried document |
|---|---|---|---|---|
| Signatures | N (one per target), N prompts | N signatures, ONE prompt | 1 | N (carry changes transport only) |
| Admin sees | N screens | ONE screen: per-machine diff table, one y/N | one screen | as A or B |
| New code | none | `machine admin allow-set-all` in machine-cli, reuses `prepareEditBase` (pair reuse, `editBase.ts:34-38`), `nextPolicyBodyMany`, `signPolicy`, `sendSignedPolicy`; about 2 files, 250-350 lines + tests | new document kind, domain, version counter, store, merge in `authorize`, allow-sync, expiry, removal, local-mode rule, spec; about 15 files, 1500+ lines | none useful: carriers only forward sealed docs (`carry.ts:3-5`) |
| Offline machine | base unreadable: explicit choice to sign on last verified copy (`editBase.ts:14-15`); signed doc goes to inbox (30 d) or carriers; stale-base on apply means re-sign | same as A, but listed in the one screen with its state | would apply on contact, no base conflict | already the carriers' job |
| `distribute` pre-check | unchanged: each target re-sends its view (`allowSync.ts:16-31`) on install | unchanged | overlay must be merged into `allowViewFor` or pre-check lies | unchanged |
| Threat model | none | none: hard rule 4 intact (admin signature, CAS per target); hard rule 3 intact (entries per list, exact/typed) | amends hard rule 4 ("A policy needs the signature chosen by the mode of the target ... `local` ... that machine only"): a network-wide document bypasses mode `local`, and a target-less signature widens rights on every machine at once; also hard rule 3 ("matches an allowlist entry for that peer"); needs T-entry + user confirmation | none |
| Own-list targets | still unsolved (A, B both write `defaults`) | shown as `[warn] not affected` per machine in the one screen | solved | unsolved |

## Recommendation: B

One admin unlock, one review screen, N independent signed policies. Needs no consensus (admin signs), no new trust object, no hard-rule change. It removes N-1 prompts and N-1 reviews, which is the actual pain once `defaults` is used.

Not chosen: C widens hard rule 4 and mode `local` semantics for a UX gain B gives without it. D does not reduce signatures.

### CLI (admin)

```
<tool> plugin distribute manifest | machine admin allow-set-all --manifest - [--machines a,b,c | all-trusted] [--for 30d | --times n | --until <date>] [--out-dir <dir>]
machine admin allow-set-all --manifest manifest.json --check      # offline: validate, show per-machine plan, sign nothing
```

- Default scope = every trusted machine listed on screen; `--machines` narrows. No silent scope: the screen names each machine (precedent `adminShareKey.ts:127`).
- Flow: validate manifest (existing `parseManifest`) -> unlock key ONCE -> per machine: read base, `planSetEntries`, `nextPolicyBodyMany` -> ONE table (machine, new/renew/already-allowed/refused, own-list warning, unreachable) -> one y/N -> sign and deliver each (direct, else inbox) -> per-machine result lines, exit 1 if any machine failed, 0 only if all installed or queued.
- A machine whose base cannot be read: listed `unreachable`, skipped unless `--sign-on-copy <names>` (explicit, mirrors D-193-1); never automatic.
- A machine in mode `local`: listed `manages its own list`, skipped with the `machine policy allow-set` fix (as `adminAllowSet.ts:98`).
- One audit line per signed policy (existing `policyAuditVia`).

### Plugin side

- Task `distribute allow-set` and queue `plugin distribute manifest` keep printing batch-allow manifest v1 unchanged. Only the final instruction changes: `queue plugin distribute manifest | machine admin allow-set-all --manifest -`.
- Entries must be valid for every machine (same text per shell). Per-OS alias text is NOT supported by manifest v1: either one manifest per OS family (`--machines` per family) or an extension of manifest v1 (out of this design).

### Risks to flag

- N-body signing in one prompt means one confirmation covers N documents: the screen must show every machine and every entry (one table, not a summary count).
- Delivery is not atomic: partial success is normal (offline machines); the result must list who is installed, queued, failed.
- Own-list targets stay out of reach of A and B; list them and give the local command (`machine policy allow --peer`). A later `admin allow --peer` is a separate decision.

### Work packages (TDD, P-7)

1. Core: none expected (reuse `nextPolicyBodyMany`); add a pure `planNetworkSet(machines, bases, manifest)` returning the per-machine rows (about 80 lines, test first).
2. CLI: `adminAllowSetAll.ts` + registration + tests with the fake peers harness used by `adminAllowSet.test.ts` (about 200-300 lines).
3. Spec: `allow-set-request.md` section for the fan-out, `distribution.md` note; threat-model unchanged (state it).
4. Plugin docs: the one-line change above.
