# Exposing the allow-list type (policy mode) of every machine

**Status:** v0.2, 2026-12-05, RELEASE R1 BUILT, R2 NOT (decisions 131 to 137, todo #195). R1 = D-2 rule 1 (readers of the address record accept v1 and v2, writers still write v1), D-5 (the Allow list question before the candidacy, the candidacy carries `policyMode`, the 400 fallback, `--resume`), the candidacy view of `machine admin approve` and of the module (row detail, notice before signing, scenarios `candidate-allow-list-*`), the Machines column `Allow list` (this machine: its daemon `list`; peers: "not reported" with the reason), `machine status` (already showed this machine's mode). NOT built (R2): writing v2, the publisher key and republish on a mode change (D-4), `peer-records.json` storing the claimed mode, `machine list` peers, `admin allow` refusal toward a local peer and `--ignore-peer-mode`, the Allowed page and the Requests page confirmation, TDD items 3, 4, 5, 6 (list/allow part), 8 (Allowed part), 9, 11 (v2 round trip). OQ-5 is answered: poc-node 73b4465 names the field `policyMode`, values `admin` and `local`, an unknown field or value is a 400 `invalid_body` that names `policyMode`. Before this, v0.1 was SPEC ONLY. Amends decision 68, which left the peers' mode as "unknown" because "a `policyMode` hint needs a record version bump and is NOT done (follow-up)": this is that follow-up.
**Requirement (user, 2026-12-05):** EVERY machine exposes which allow list it follows (`admin`: list signed by the admin; `local`: the machine manages its own, decision 68); the information transits through the relay when it is not carried today; the app-module shows it.

## 0. Facts read in the code

| Fact | Where |
|---|---|
| The mode of a machine is read by ONE function; a damaged `policy-mode.json` is reported as `local` (nothing is allowed meanwhile) | `network.ts:616` (`loadNetwork`), `policyMode.ts:43` (`readPolicyMode`) |
| An address record body has exactly `v, uuid, addresses, seq, issuedAt`; any other key throws; `v` other than 1 throws "unsupported version ... run `machine cli update`" | `addressRecord.ts` (`assertKeys`, `assertAddressRecordBody`) |
| That throw becomes `malformed`, so a reader that does not know the record refuses to connect ("the relay gave an address for X that is refused ... pass --address"), and `refresh()` of the publisher treats a record it cannot read as "foreign" | `peerAddresses.ts:134` and `refusalMessage`, `addressPublisher.ts:110` |
| The relay stores the record as is: it checks JSON shape, size (2 KiB) and `body.uuid` = path. Whether it rejects unknown keys INSIDE `body` is not documented | `relay-api.md` "Machines resource" |
| Seq only goes up; a lower seq is `rollback`, the same seq with other bytes is `same-seq` | `addressRecord.ts:190` (`verifyAddressRecord`) |
| The publisher republishes when `JSON.stringify(addresses)` changes (key) or after 7 days; its tick runs at every heartbeat (60 s) | `addressPublisher.ts:178`, `REFRESH_SECONDS` |
| `peer-records.json` keeps per peer `seq, signature, addresses, issuedAt, seenAt`; unknown entry fields are dropped on read | `peerAddresses.ts:48` |
| The peer `hello` frame is parsed strictly: an unknown field is `bad-hello` and the session is refused | `revocationCatchup.ts:17`, `peerService.ts:389` |
| `machine list` prints `policy: <mode>` for this machine and `policy: unknown` for every peer | `cli.ts:992` |
| `admin allow` refuses only when the TARGET IS THIS machine and local | `adminAllow.ts:169` |
| The Allowed page builds every peer with `mode: 'admin'` hard-coded | `allowedAnswer.ts:138` |
| A peer already says its mode on demand, signed channel, in the `requests-list` answer (`policyMode`) | `requests.md` "Answer", `remoteRequestsFlow.ts:20` |
| `join` asks the "Allow list" question after enrollment; `CandidacyPost` has `name, hostname, identityPublicKey, random, uuid`; the relay refuses unknown candidacy fields (400) | `cliJoin.ts:327`, `relayClient.ts:81`, `relay-api.md` "Candidacy uuid" |
| The machines page backend reads the daemon `list` and `reachability`; no relay record lookup was found in `app-module-machine/src` | `app-module-machine/src/backend/index.ts:284-317` |
| The Machines table has Name, Role, Aliases, Reachable, actions; long values go in the row details | `MachinesTable.tsx:61-67` |

## 1. Decisions

### D-1 (decision 131): channel

| Option | Reaches | Verdict |
|---|---|---|
| A. Signed address record, new field `policyMode` | every enrolled machine that publishes, read by anyone with the relay token, signed by the machine, works while the machine is offline (last value) | CHOSEN, source of truth |
| B. Peer `hello` / status exchange | only machines connected to each other now; the admin never learns the mode of an offline machine; the strict `hello` parser makes an old build refuse the SESSION (`bad-hello`), worse than a missing label | rejected |
| C. Candidacy field only (todo #195, poc-owner) | one moment, before approval, not signed (the relay and any token holder can post anything), gone after approval | KEPT as a preview only (D-5), never as the mode of an enrolled machine |
| D. A new inbox document kind signed by the machine | needs a recipient per machine, sealed delivery, a new kind in the strict readers; the admin machine can be offline | rejected: record A already carries signed machine-owned facts |

The `requests-list` answer (live, on demand) already carries the mode of the asked machine: it is used to CONFIRM the shown value on the Requests page (D-6), never as the baseline.
Reverse: remove the field from the record (v2 readers keep reading v1); no other component depends on it.

### D-2 (decision 132): record version and compatibility with old builds

An old build that reads a v2 record refuses it as `malformed` (section 0): no presence-by-record, no address, `machine run` fails with the `--address` hint. Options:

| Option | Effect on old builds | Verdict |
|---|---|---|
| a. Keep `v:1`, add the key | same refusal (strict keys) | impossible |
| b. v2 only when mode is `local` | `admin` and "older build" become indistinguishable: the requirement fails | rejected |
| c. Two records | one record per uuid on the relay | impossible |
| d. Readers first, writers later (two releases) | none while only readers ship; writers ship once every machine reads v2 | CHOSEN |

Rules:
1. Release R1 ("reads v2"): `assertAddressRecordBody` accepts `v` 1 (5 keys) and `v` 2 (the same plus `policyMode: 'admin' | 'local'`, any other value is `malformed`); `verifyAddressRecord` returns `policyMode` (`undefined` for v1). Publishers still write v1. Domain `machine/address-record/v1` unchanged: the signed body carries `v`, so a v1 and a v2 body cannot be confused. `seq` is shared by both versions, so a v1 record replayed after a v2 one is `rollback`.
2. Release R2 ("writes v2"): `buildAddressRecord` writes v2 only; shipped by the maintainer after `machine cli version` shows R1 on every machine of the network (home scale, P-4; the daemon auto-update checks every 30 minutes, decision 122). No build flag, no per-peer negotiation (a record has one reader set).
3. An R0 machine that is never updated cannot connect through the relay to an R2 machine: it already says "run `machine cli update`"; pinned addresses (`peer connect`, decision 62) and `--address` still work. This is stated in the R2 release notes and in the changelog, not hidden.
4. The record stays within 2 KiB: `"policyMode":"admin"` adds 21 bytes; `buildAddressRecord` already refuses an oversize record loudly.
5. Before R2, ask poc-owner to confirm the relay accepts an unknown key inside `body` (open question OQ-1).

Reverse: R2 writes v1 again; v2 readers stay compatible; peers show "not reported".

### D-3 (decision 133): trust semantics

- The value is a CLAIM signed by the machine's identity key (the same key that signs its addresses), verified like the addresses (`verifyAddressRecord`). It is informative.
- Enforcement stays local: `authorize`, `applyPolicy` and the inbox verify every document against THIS machine's own pinned mode (decision 68). No code path may read a peer's claimed mode to decide what is accepted, executed or signed-as-valid; a test enforces it (TDD item 9).
- A lying machine gains nothing: claiming `admin` while local makes the admin sign a policy that the machine refuses (`wrong-mode`, audited, decision 68); claiming `local` while admin only hides the Allow shortcuts for it, and the machine owner can already refuse everything.
- The admin must NOT infer from it: that a list exists or is current (mode `admin` with no policy installed means everything is refused, decision 70); that the machine is reachable or online; that the admin's last signed list for that machine is in force (it is not when the claim is `local`); that the machine runs a build that enforces what its mode implies.
- Stale and rollback: the shown value comes from the highest-seq record that verified; a lower seq is refused as today. A relay can only WITHHOLD a newer record, so the display always carries the age of the record (`issuedAt`, relative text, decision 56) and the page and `list` say "as of <age>" in the details. A record older than 30 days is already ignored (`MAX_ADDRESS_RECORD_AGE_SECONDS`): the value is then "not reported (record expired)".
- A damaged mode file is published as `local` (`network.ts:616`: the safer claim); the publisher calls `loadNetwork` for the value, it never reads `policy-mode.json` itself.

### D-4 (decision 134): when the mode changes

- The publisher key becomes `JSON.stringify({ addresses, policyMode })`, so a change republishes at the next tick (at most 60 s).
- The daemon already reloads its network when a policy file changes (decision 68): that reload also calls `publisher.tick()` at once, so the record follows the enforcement within seconds, not a minute.
- `policy local enable` / `policy delegate` run in the CLI process: they do not publish; they print "the other machines see the new mode within about a minute (the daemon publishes it)"; with the daemon stopped they print `[warn] the daemon is not running: the network keeps showing the old mode until it starts`.
- Meanwhile, observers show the last known value with its age; no "changing" state is invented.
- A publish failure keeps the existing loud behavior (warning once, backoff).

### D-5 (decision 135): join order and the candidacy preview

- `join` / `setup` ask the "Allow list" question BEFORE posting the candidacy (`--policy admin|local` still answers it; headless without the flag keeps the default `admin` with the existing `[warn]`; decision 187 keeps the step, restyled to one line). The step moves in the timeline from after "enrolled" to before "post candidacy". Creating the local key stays AFTER enrollment, as today (`runLocalEnable` needs an enrolled machine: not verified for a non-enrolled one, OQ-2); before it, the machine is `admin` for the daemon and its first record says `admin`; after the key exists, D-4 republishes `local`. The candidacy value is therefore an INTENT; the page labels it "Chosen: local".
- `CandidacyPost` gains optional `policyMode`; `PendingCandidacy` returns it when present.
- Fallback when the relay answers 400 `invalid_body` naming `policyMode` (relay not deployed yet, same precedent as `uuid`): the candidacy is NOT created by a 400, so it is posted again without the field and `join` prints `[warn] this relay does not carry the allow-list type yet: the admin will see "not reported" on the candidacy; tell them you chose <mode>`. The answer is also repeated in the final summary. Any other 400 stays an error. No silent loss, no retry loop.
- `--resume` posts a fresh candidacy: it reuses the answer stored with the pending candidacy; an old pending file without it re-asks the question.
- The candidacy value is not signed: it is shown, never trusted; the first signed record replaces it, and a mismatch (candidate said `admin`, record says `local`) is shown as the record says.
- Reverse: ask the question after enrollment again and drop the field; nothing else depends on the order.

### D-6 (decision 136): app-module UX

Standard `dsl-ui` components only (`DataTable` column, text with a muted tag like the existing "typed" tag, `Notice`); no new primitive.

| Place | Content |
|---|---|
| Machines table | new column `Allow list`, one short value: `admin`, `local`, `not reported`; `nowrap`, fits at 1024 px (run `check:layout`). Row details add `- allow list: local (reported 3 min ago)`; `not reported (older build)` when the record is v1; `not reported (no record on the relay)`; `not reported (record expired)`. The self row reads `loadNetwork` (always known) |
| Candidacies table | row details: `- allow list chosen by the candidate: local` or `not reported (relay or build too old)`; candidacy statuses unchanged |
| Approve dialog (before signing) | when the candidate chose `local`, a `Notice` above the passphrase: "<name> will manage its own allow list. Policies you sign for it will be refused there; you will not be able to allow commands for it from here." The Approve button is not blocked: it is the owner's right (decision 68) |
| Approve report (distribution) | one line "allow list: local, no admin-signed policy is needed or accepted for <name>"; for `admin` or not reported nothing is added |
| Allowed page | the peer block takes its mode from the record (`allowedAnswer.ts:138` stops hard-coding `admin`): for `local`, `canEdit` false, no Allow / Edit action, hint "<name> manages its own allow list (reported <age>). The admin cannot edit it from here: run `machine policy allow` on that machine (or `machine policy delegate` there to give it back)." The last list signed here is shown under "Last signed here, not in force" or not at all (open question OQ-3) |
| Requests page, remote machine | the `requests-list` `policyMode` confirms the value; a mismatch with the record updates the display and says "reported `X` by the record, `Y` by the machine just now" |

### D-7 (decision 137): CLI and JSON

| Command | Change |
|---|---|
| `machine list` | (superseded 2026-12-22, B4: one line per machine, `this machine, policy <mode>` for this machine and no mode for a peer) peers: the old `policy: unknown` is replaced by `policy: admin`, `policy: local`, `policy: not reported (older build)` / `(no record)` / `(record expired)`; details line `  policy reported 3 min ago (record seq 12)` only in verbose view; JSON per peer: `policyMode` (admin, local or null), `policyModeReason` (older-build, no-record or expired) when null, `policyModeSeenAt` (epoch seconds, the record `issuedAt`) |
| `machine status` | this machine unchanged (`policy mode: ...`); adds, when enrolled, `published: policy mode <mode> in record seq N` or `[warn] the relay record says <old>, this machine is <new>: the daemon republishes within a minute` |
| `machine admin allow <machine>` | claimed `local`: refused, nothing signed: `"<name>" manages its own allow list (policy mode local, reported <age>): a policy signed by the admin would be refused there. On that machine run \`machine policy allow -- <command>\`, or \`machine policy delegate\` to give the list back to the admin. If you know the value is stale pass --ignore-peer-mode`; the flag signs and says `[warn]` that the machine may refuse; exit 1 (`EXIT.failure`); not reported or `admin`: unchanged |
| `machine admin approve` | prints `candidate chose allow list: local` before the passphrase, with the same sentence as the dialog |
| `machine join` | the question before the post, the 400 fallback of D-5 |
| JSON of `allowed` | per machine `mode` becomes the claimed mode with `modeSource` (self, record or unknown) |

## 2. Parity map (`app-module-parity.md`)

New row P1.10 "Policy mode of every machine" (S): CLI `list` / `status` / `admin allow` / `approve` messages = module Machines column, Candidacies detail, Approve notice, Allowed hint; acceptance: agent-browser on the real Machines page shows the three values and the reason texts against `machine list --json` of the same config dir (fake relay with a v1, a v2 admin and a v2 local record); the self row equals `machine status`. P1.2 already lists "policy mode of self": extended to peers. Also changes the P2.9 and P2.7 rows only by reference (they may rely on the mode to hide Allow / Block).

## 3. TDD plan (write each test first, see it fail)

1. core: v1 body still verifies (R1), v2 body verifies and returns `policyMode`; `policyMode` other than admin or local is `malformed`; a v2 with a missing `policyMode` is `malformed`; `v:3` names "run `machine cli update`".
2. core: a v1 record replayed after a v2 one is `rollback`; v2 with the same seq and other bytes is `same-seq`; signature over a v2 body does not verify as a v1 body with the key dropped.
3. core: `buildAddressRecord` size refusal with 8 long IPv6 addresses and the 21 extra bytes.
4. cli: publisher republishes when only the mode changed (key), at once after the daemon reload; unchanged mode and addresses do not republish; damaged mode file publishes `local`.
5. cli: `commitRecords` stores `policyMode` and `issuedAt`; an old `peer-records.json` without it reads as unknown.
6. cli: `list` JSON and text for v1, v2 admin, v2 local, expired, no record; `admin allow` refusal and `--ignore-peer-mode`; `approve` prints the line for a `local` candidate.
7. cli: `join` asks before posting; `--policy` answers it; fake relay answering 400 naming `policyMode` gives the warning and a second post without the field; another 400 is an error; `--resume` with and without the stored answer.
8. module backend: machines route carries `policyMode` and reason per row; Allowed answer for a local peer has `canEdit:false` and the hint.
9. security test: no module under the authorize / applyPolicy / inbox paths imports the peer-mode reader (a grep-style test that fails when it does).
10. components: Machines column and details, Candidacies detail, Approve notice, Allowed hint, in jsdom; then `npm run check:layout` at 1280 and 1024 px (a new column) and an agent-browser pass on the real page.
11. real relay (`test:relay`): after R2, a v2 record round trip through poc-node; candidacy with `policyMode` once poc-owner deploys.

## 4. Open questions (irreversible or needing an answer)

| # | Question | Why it cannot be reverted cheaply |
|---|---|---|
| OQ-1 | Does the deployed relay accept an unknown key inside the record `body`? (poc-owner) | If it rejects, R2 cannot ship until the relay changes; no code can find out except a real PUT |
| OQ-2 | Can `runLocalEnable` run on a machine that is not enrolled? If yes the question could also apply the choice before the post | Changes the join order contract (D-5) |
| OQ-3 | The admin's last signed list for a machine that is now `local`: hide it, or show it as "not in force"? | Showing a list that is not enforced may be read as rights |
| OQ-4 | Publish R2 on a date, or when `machine list` shows R1 everywhere? | Once R2 is out, an R0 machine loses relay connections to it until it updates |
| OQ-5 | Candidacy field name and enum as implemented by poc-owner (todo #195 says implemented, not yet communicated): must equal `policyMode` with the values admin and local | A different name means a rename in the client and its tests |

## 5. Not grounded in code

- How the module backend would get peer records (it has no relay lookup today): the plan is a daemon `list` answer carrying the remembered records; not checked that the daemon refreshes records for `list` the way the CLI does.
- The exact 400 body of the relay for an unknown candidacy field (code and message); the doc only gives `invalid_body` for the uuid format.
- Whether `relay-candidacy.json` accepts an extra field, and how `--resume` rebuilds the post.
- Whether the approve distribution sends any policy document to a new machine (the "no policy needed" line of D-6 assumes it does not).
- No old binary was run: the old build behavior is derived from the code order.

## Interim: reported mode kept on the admin machine (MACH-168, decision 200)

Until R2, the admin machine remembers the `policyMode` a peer put in a `requests-list` answer (`<configDir>/peer-modes.json`, written by `machine requests` and `admin allow-set`). `admin allow | block | cmd-alias | allow-set` use it to refuse a local target before the passphrase and to warn when unknown. It is display data (T-83, T-168): nothing authorizes from it; the target still refuses a wrong-mode policy. `machine requests <m>` refreshes it. R2 replaces it with the signed record.
