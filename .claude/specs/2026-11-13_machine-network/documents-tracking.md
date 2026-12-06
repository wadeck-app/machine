# Following the documents: what was sent, stored, installed, and who has what

**Status:** v0.1, 2026-12-05, SPEC ONLY, nothing built (decisions 138 to 143, threat model T-84). Facts read in code at HEAD 923050a plus the uncommitted work of other agents; nothing run.
**Requirement (user, 2026-12-05):** follow the documents from the app-module: what was sent, read, installed, what is pending, which machines have each document and which do not. Without it the user cannot be sure he understands how the system works.

Builds on: distribution.md (documents, inbox, direct delivery), request-notices.md (the `sent` / `confirmed` precedent), peer-fallback.md Part 1 (carriers, proposed), admin-ui.md (pages, retry delivery), threat-model.md (T-25, T-50, hard rules 1, 4, 5, 8, 11).

## 0. Facts read in the code

| Fact | Where |
|---|---|
| Six document kinds. The pair secret is not a kind: it travels sealed inside a `peer` document. A new machine's approval is not an inbox document (it is stored with the candidacy: Candidacies timeline) | `machine-core/src/document.ts:26`, `distribute.ts:206` |
| Every CLI distribution funnels through `put()`: direct attempt first, then `putInboxDocument`; the outcome goes into a `DistributionReport` that lives for one command | `distribute.ts:135-197`, report type `:48-69` |
| Two page paths do NOT use `put()`: the Allow policy and its notice list call `options.direct` and `putInboxDocument` themselves | `policyWeb.ts:324-342`, `:440-447` |
| The daemon keeps what failed or was refused for a retry in MEMORY only; a restart or a fully delivered run forgets it | `deliveryRetry.ts:17,43,46`; route `POST /delivery-retry` (`backend/deliveryRetry.ts`) |
| The app-module shows a distribution result only in the dialog right after an approval, revocation, rename or alias change (and its retry). No page lists documents or their state per machine | `OutcomeDialog.tsx`, `deliveryMachines.ts:14-25`, views `machines, candidacies, requests, allowed, activity` (`dsl-views/`) |
| What the admin machine records durably about sending: the last policy signed per target (`policies/<uuid>.json`), `notice-recipients-sent.json` (`sent` + `confirmed`, 256 machines), `aliases.json`, the revocation lists, `revocation-seen.json` (digest a peer announced at a handshake). A failed admin action leaves one audit line (decision 125). No audit line of a SUCCESSFUL distribution exists on the admin machine (event names grep: only `document-*` events written by the target) | `adminAllow.ts:26-28`, `noticeRecipientsSent.ts:5-12`, `commands.ts:155-159`, `adminFailureAudit.ts:83` |
| A direct delivery is acknowledged by the target (`deliver-ack` `installed` or `already-installed`, id checked, target clock `peerNow`); a refusal carries `reason` and a message (printable, bounded) | `directDelivery.ts:96-120`, `peerService.ts:830-842` |
| The target's inbox loop acknowledges (DELETE) a handled document with `X-Inbox-Outcome` `installed`, `rejected` or `superseded`; a kept document (not valid yet, waiting predecessor, unopenable) is not deleted and sends no outcome | `inboxLoop.ts:167-168, 225-235, 296-313, 318-327`; `relayClient.ts:152-157` |
| The relay records `X-Inbox-Kind` and `X-Inbox-Outcome` in a journal shown in its console (poc-node b8712cb). The machine client has NO call that reads that journal | `distribution.md:48-51`; grep of `relayClient.ts` |
| The listing a machine-admin token may read for ANY machine (`GET /api/machines/{uuid}/inbox`) answers `{ id, document, storedAt }` of the documents still waiting. The envelope is in clear (kind, `to`, id, `issuedAt`, `expiresAt`), the payload is sealed. No fetch time, no reader, no outcome. The admin loop never lists another machine's inbox today (`listInbox` is called only by `inboxLoop` and tests) | `relay-api.md:19`, `relayClient.ts:146-150, 671-695` |
| The target keeps ONLY the ids of installed documents (`inbox-state.json`, 2048, no kind, no time) and writes audit lines `document-accepted`, `document-delivered`, `document-rejected` (reason, detail), `document-deferred`, `documents-unverified`, `document-delivery-refused` in ITS log. No remote read of that log exists (history stays local, decision 74) | `inboxLoop.ts:115-156, 218-261`, `peerService.ts:833` |
| A target tells the admin what it holds in exactly one place: the `requests-list` answer carries `noticeRecipientsSerial` and `policyMode`; the admin records it as `confirmed` (decision 74, request-notices.md "Confirmation"). The request is signed with the ADMIN key, 30 per minute per peer, and the Requests page already asks every 15 s while the key is unlocked (4 of the 30) | `requestsList.ts:35, 134, 209-212`, `requestsView.ts:171`, decision 74 |
| `machine status` shows revocation version, `peersBehind` (digest announced at the last handshake, a snapshot taken BEFORE the exchange), problems, request-notice recipients. `machine list` shows the revocation version seen and the relay presence (`lastSeen`). `machine allowed <machine>` says "remote view: not built yet" for the policy installed on a peer | `commands.ts:150-163`, `cli.ts:92, 940-970`, `listPresence.ts`, decision 71 |
| Nothing a peer reports is read by an authorization path today: `authorize` and `applyPolicy` take only local, signed state | decisions 44, 68 (to keep: test 11 below) |

## 1. Decisions

### D-1 (decision 138): states, and the source of truth of each

Per document and per addressee. A "source" is the party that said it; the page shows it.

| State | Meaning | Source of truth | Admin machine can see it today? | After this spec |
|---|---|---|---|---|
| `never-sent` | the admin signed or holds an expected version, no send recorded | derived (expected, below) minus ledger | no | ledger + derived expected |
| `failed` | no direct ack and the relay did not store it (or the run aborted before it); cause kept | `DistributionReport.failures` | only in the dialog, then memory (`deliveryRetry.ts:43`) | ledger entry `failed` + cause |
| `stored` | PUT answered 204 or `id_conflict` (already there); waits for the machine | the PUT answer; then the relay listing (id still present, `storedAt`) | PUT answer once; listing never read | ledger `inbox` + live listing of that machine |
| `delivered-direct` | the target acked `installed` or `already-installed` over the mutual TLS channel | `deliver-ack` | in the dialog only | ledger `direct`, outcome, ms; counts as confirmed for that id |
| `read` | the machine fetched it | NOT observable: the listing has no reader and no fetch time, the journal is console-only | no | shown as "gone from the inbox = handled, outcome unknown" (see below), never as a separate step |
| `installed` | applied | the machine itself: ack, the `installed` snapshot of its answer, relay journal outcome (console) | notice list serial and revocation digest only | snapshot per kind (D-3) |
| `rejected` | refused for good, with cause | the machine: `refused` answer (direct path, cause text), its audit `document-rejected`, journal outcome | only in the dialog after a refused direct delivery | direct-path cause kept in the ledger; inbox-path cause stays on the target (see OQ-1) |
| `superseded` | nothing changed, newer or same content already in force | ack `already-installed`, journal outcome | no | ack kept; otherwise from the snapshot (confirmed version above this document's) |
| `waiting` | in the listing for longer than expected: offline, deferred (clock, predecessor policy) or unopenable | listing age vs `reachability` probe; the cause is on the target only | reachability only | badge with age and the reachability text; cause named "see <m> audit" |
| `expired` | `expiresAt` passed, never confirmed (relay keeps 30 days) | envelope dates, ledger | no | derived |
| `handled-unknown` | gone from the listing, no ack, no snapshot proves the version | listing absence | no | derived; the page offers "Ask <m>" (unlocked key) to turn it into installed, behind, or ahead |

Decision: these are the lifecycle states of ONE document (ten, `read` is merged away); the cell states of section 2 (`current`, `behind`, ...) are derived from them per kind and machine by one pure function in `machine-core` (no I/O) with four inputs: expected, sent (ledger), confirmed (snapshot or ack), listing (relay). The user's "read" step is merged into `handled-unknown` because no code or relay API proves a fetch.

| Option | Why not |
|---|---|
| Show `read` from the relay journal | the machine client cannot read it (OQ-1); the state would be guessed |
| Infer `read` from the machine's heartbeat or presence | presence says nothing about one document; fabricated certainty |
| Add a read receipt from the machine | needs a new message for no decision a person can take |

Reverse: delete the derivation function and the page; the ledger file stays harmless.

### D-2 (decision 139): the ledger on the sender, expected derived, nothing stored twice

- **Expected** (what each machine SHOULD hold) is derived from what this admin machine already stores, never copied: policy version = `policies/<uuid>.json` (`adminAllow.ts:28`); revocation = `revocationState(configDir)` digest and version (`network.ts:440`); aliases = serial of `aliases.json`; notice list = serial of `notice-recipients.json`; `peer` = for each ordered pair (A, B) of trusted machines, the serial of B's registration in `peers.json`; `self-registration` = the machine's own serial.
- **Sent** is a new ledger `<configDir>/documents.json` (v1, 0644, no secret), written in ONE funnel: `put()` and the two `policyWeb.ts` call sites are changed to go through it (a send that bypasses the funnel is a bug: test 3). Entry per (`to`, `kind`, `id`): `version` (policy version or serial, a number the admin knows when it signs, the id formula carries it: `distribute.ts:214,263,364,407,457,510`), `issuedAt`, `expiresAt`, `bytes` (of the envelope), `sentAt`, `path` (`direct`, `inbox`, `none`), `directOutcome`, `directCode` (a `DirectCode`, `directDelivery.ts:25`), `stored` (bool), `failure` (one printable line, 200 characters, as `DeliveryMachine.cause`, `deliveryMachines.ts:27-33`), `sentBy` = this machine.
- **Never recorded:** the document, the sealed blob, the payload, a pair secret, command text of a policy (the version and the id only; the text is in `policies/<uuid>.json`, already shown by the Allowed page), tokens, the passphrase. Sealed content is never opened for display: the admin cannot (it is sealed to the addressee), and the page reads only the clear envelope fields.

| Option | Choice | Why |
|---|---|---|
| A. Ledger file on the sender, expected derived | chosen | same pattern as `notice-recipients-sent.json` (display only, locked atomic write, bounded, corrupt file = loud error with the fix); survives a daemon restart, unlike `retainedDelivery` |
| B. Events in the audit hash chain only | rejected for the state, kept for a summary (D-5) | the chain is evidence, append-only and rotated by segments (audit-rotation.md); a view that must be rewritten (pruned, superseded) does not belong in it |
| C. No ledger: derive sent from the relay listing | rejected | the listing holds only what still waits; after the machine read it, nothing remains (no tombstone, distribution.md "Deployed behaviour") |
| D. Keep the sealed documents on disk to make Retry survive a restart | not now (OQ-4) | `deliveryRetry.ts:17` chose memory on purpose; 256 documents of 16 KiB was 4 MiB of sealed data, and 4 MiB is still the relay cap per inbox (documents are now up to 64 KiB) |

Limit stated, not hidden: the ledger knows only what THIS admin machine sent. A document sent by another machine that holds the admin key (decision 23) appears only in a live listing (kind, id, dates; a document does not name its sender: `adminUuid` is inside the sealed payload) and is labelled `sent elsewhere`. Expected values are derived locally, so the matrix is correct for this machine's view of the network.

Reverse: delete `documents.json` and the ledger writer (the funnel stays, the matrix then lacks the sent column).

### D-3 (decision 140): what a machine tells, and what the page says about it

- **Direct ack** (exists): per id, authenticated by the channel (pinned key, pair proof), counts as `installed` for that id.
- **Snapshot** (new, one optional field of the existing answer): the `requests-list` answer gains `installed`: `{ policy: version | null, revocation: { digest, version } | null, aliases: serial | null, noticeRecipients: serial | null (already sent as `noticeRecipientsSerial`, kept), registration: serial, peers: [{ uuid, serial }] }`, `peers` capped at 64. `policyMode` is already in the answer and decides whether the `policy` cell is `n/a` (mode local). Each value is read from the real store the machine enforces from (policy state, revocation state, aliases, own registration, peers), never from a second record. The admin stores the latest snapshot per machine with `asOf` (overwrite, no history). Older peers omit the field: the cell stays `unknown (older build)`; an older ADMIN ignores it (the answer reader names the fields it reads: `requestsList.ts:161-245`).
- **No new polling.** The 30 per minute per peer budget is shared with the Requests page (4 used). One module-scope poller (the Requests poll, same 15 s, key unlocked) feeds both pages and the CLI `machine documents --ask`; the daemon records every answer it forwards (as `confirmFromAnswer` does, `noticeRecipientsSent.ts:137`). A locked key shows the last snapshot with its age and an `Unlock to ask` hint.

| Option | Choice | Why |
|---|---|---|
| A. Field on `requests-list` | chosen | one wire change, optional, no new parser surface (hard rule 1), no new rate budget, same trust as the notice confirmation |
| B. New frame `documents-state` | rejected for v1 (OQ-2) | cleaner name, but a new parser, a new limiter, a second poll against a 30 per minute shared cap |
| C. Relay journal outcomes | not available (OQ-1) | the client cannot read it; also relay-reported, so weaker |
| D. The machine pushes its state to the admin through the relay | rejected | machine tokens cannot write another inbox (decision 74, "Rejected") |

**What the page must say (honesty rule).** A machine can lie about what it installed (a stolen identity key, a modified build): its word is shown as its word.

| Cell source | Wording |
|---|---|
| ack | `Installed, acknowledged directly 3 min ago` |
| snapshot | `Installed, reported by <m> 3 min ago (not verified)` |
| listing | `Stored by the relay, waiting 3 h (the relay said so 10 s ago)` |
| ledger only | `Sent from this machine 3 h ago, not confirmed` |
| derived | `Expected version 7` |

Rules: no green "safe" claim beyond the wording above; the relay is untrusted (T-25), so its listing is shown as "the relay said" and never gates a button; a reported revocation digest equal to ours reads "reports the same revocations", never "isolated" or "protected"; no code that authorizes, refuses or installs reads any of this (test 11). A false "installed" can only mislead the display (each machine enforces from what it verified itself); a false "behind" costs one idempotent resend. No new authority: nothing signed, no right widened (hard rule 4).

Reverse: stop writing the field (the cell becomes `unknown`), remove the reader; the field stays ignored.

### D-4 (decision 141): the Documents page

One page `documents.yaml` (route `GET /documents`, daemon command `documents`: local files, the ledger, the snapshots, `reachability`, and the relay listing of machines that have something in flight only; relay failure is a warning on the page, never an error of it) mounting one wrapper `machine:DocumentsTracking` that composes only standard dsl-ui components, as every page of this module does: `DataTable`, `Badge`, `Tabs`, `CompactSelect`, `SearchBar`, `RefreshButton`, `Notice`, `Collapsible`, `VerticalTimeline` / `TimelineStep`, `InfoTip`, `ButtonAction`, `Text`, `Card`. No custom drawing, no new style. The wrapper exists only because the retry call needs the module header (as `POST /delivery-retry` today) and the shared poller needs the unlock store (OQ-6).

| Part | Content |
|---|---|
| Tab `By machine` (default) | `DataTable`, one row per trusted machine and this machine. Columns: Machine, Reachable (existing text), Policy, Revocations, Aliases, Notices, Own registration, Peers (`3 of 4 known`). Each cell a `Badge`: `current`, `behind`, `in flight`, `failed`, `unknown`, `n/a`, `ahead`, with the version (`v7`) in the text. Fits 1280 and 1024 px (`npm run check:layout`, CLAUDE.md) |
| Tab `Peer matrix` | machines x machines: who holds whose registration and pair secret (the answer to "who knows whom"); cells `current`, `behind (serial 2 of 3)`, `missing`, `unknown`; a missing pair names the command `machine admin distribute <machine>` |
| Tab `By document` | one row per kind and version still of interest (the newest expected one and any in flight): addressees with a state badge each, counts (`4 current, 1 in flight, 1 failed`) |
| Row expansion (as `CandidaciesTable`) | for the clicked cell: id, kind, version, addressee, size, created (`issuedAt`), expires, signed by (`admin key <id8>`: the pinned one; the envelope names no signer), sent by (this machine or `elsewhere`), then a `VerticalTimeline`: Signed, Sent (direct or inbox, time), Stored (`storedAt`, from the listing), Handled (gone from the inbox), Installed or Rejected or Superseded (with the source badge and the cause text when known). A step with no proof is drawn pending, never done (the rule of `candidacyTimeline.ts`) |
| Filters | `CompactSelect` for kind and state, `SearchBar` (machine, id prefix), URL parameters like `search` on Allowed |
| Actions | `Retry delivery` on a `failed` cell, exactly the existing `POST /delivery-retry` (sensitive, module header; works while the daemon still holds the documents). When it holds none, the cell shows the command `machine admin distribute <machine>` with a copy button, as `OutcomeView` does (admin-ui.md "Result and progress UX"). `Ask <machine>` (unlocked key) refreshes one snapshot. Nothing else: no sign, no allow, no new route that spends authority |
| Empty and error states | one machine alone: `Nothing to track yet` with the next step (as Machines); ledger unreadable: `Notice` with the path and `Delete it: ...`; relay down: warning above the table, the ledger and snapshots still shown; daemon down: the standard failed-source alert of the module |

**Peer carrier plug-in (peer-fallback.md Part 1, unbuilt).** Reserved, not implemented: a ledger entry and a snapshot may carry `via: { carrier: uuid }` and `source: 'carry-ack'`. A `carry-ack { id, to, outcome }` signed by the addressee identity key and seen through a carrier is stronger than a channel statement (it is transferable) and goes into the same `confirmed` slot; `carry-have` inventories (what a carrier holds for whom) add a column `held by <carrier>` in the row expansion and the state `carried` (stored on a peer, not yet at the addressee). Until the carrier exists the field is absent and nothing is shown.

Reverse: remove the view, route and wrapper; no data depends on them.

### D-5 (decision 142): the CLI twin and the parity map

| Command | Does |
|---|---|
| `machine documents [<machine>]` | read-only, no passphrase, no daemon needed: the matrix of D-4 from the ledger, the derived expected values, the stored snapshots and, with a relay admin token, the listing of the machines with something in flight. One line per machine, then `[warn]` lines for `failed`, `behind` and `in flight` older than 1 h, each with the exact next command (`machine admin distribute <m>`, `machine cli update` on `<m>` for an older build) |
| `machine documents --ask` | also asks every reachable peer for its snapshot (one admin passphrase for all, unreachable ones reported, exit 1 as `machine requests --all`, decision 74); same shared 30 per minute budget |
| `machine documents <id or 8+ character prefix>` | the detail and timeline of one document (ambiguous prefix: refused with the candidates) |
| flags | `--kind`, `--state`, `--json` (one document: `machines[].cells[kind]` with `state`, `expected`, `confirmed`, `source`, `asOf`, `sentAt`, `path`, `cause`, `id`), `--limit` |
| `machine status` | adds one line, `documents: 1 failed, 2 in flight, 1 behind (machine documents)` or `documents: all current as last confirmed` (and `documents` in `--json`); local files only, as the `request notices` line |
| exit codes | 0 shown, 1 read or ask failure, 2 usage, 3 unknown or ambiguous machine (decision 49 conventions for a view) |

Parity (`app-module-parity.md`): new row P1.11 "Documents", size M; acceptance: agent-browser on the real page shows, for the same config dir, the same states and wording as `machine documents --json` (fake relay with a stored, a consumed and a missing document), and the `status` line equals the page header count. P2.4 (Distribute, retry) already covers the retry button; this row reuses it.

Reverse: delete `cliDocuments.ts` and the `status` line.

### D-6 (decision 143): what is recorded from now on, and its bounds

| Item | Where | Bound | Rotation interplay |
|---|---|---|---|
| Ledger `sent` entries | `documents.json` (admin machine) | newest 4 per (machine, kind), 256 machines, file at most 1 MiB; over it, superseded entries go first, then the oldest, and `machine status` says `[warn] documents ledger trimmed (N entries)`; never silent | none: not in the audit chain |
| Snapshot per machine | same file, `confirmed` | one per machine, overwritten, `asOf` | none |
| One audit line per admin action `documents-sent` (action, kinds, machines, `direct`, `inbox`, `failed` counts, no ids, no text) | the admin machine's audit chain | one per approval, revocation, rename, aliases, policy or distribute run | normal chained entry: it ages into archived segments (audit-rotation.md), the daemon never deletes them (ROT-6); a lost or trimmed ledger leaves this trace of what was done and when |
| Relay listing | not stored: read live, for machines with something in flight, at most once per page refresh | 256 documents per inbox | none |
| Target side | nothing new: the snapshot is read from the stores that enforce | none | the target's own audit rotation unaffected |

Never recorded: see D-2. Text from a peer (a refusal cause) goes through `printable()` and 200 characters before it is stored or shown.

Not chosen: recording `installedAt` on the target (a new file written by the applier). The page shows "reported <age>", which is what is known; the install time stays in the target's audit (`document-accepted` `ts`). Reverse: add the file later; the snapshot field is optional.

The audit event name is the one irreversible part (a chained line cannot be removed, only superseded by later readers): choose it once (OQ-5).

## 2. Data model of the view (pure function in `machine-core`, no I/O)

```
cell(kind, machine) = {
  state: 'current'|'ahead'|'behind'|'in-flight'|'failed'|'never-sent'|'handled-unknown'|'expired'|'rejected'|'unknown'|'n/a',
  expected: number | null,  // version or serial, derived (D-2)
  confirmed: { value: number|null, source: 'ack'|'snapshot'|'carry-ack', at: number } | null,
  sent: { id, sentAt, path, outcome?, stored, failure? } | null,   // newest ledger entry
  listing: { id, storedAt, bytes } | null,                          // relay, live
  cause: string | null                                               // printable, 200 characters
}
```

| Kind | expected | confirmed by | n/a when |
|---|---|---|---|
| `policy` | version of `policies/<uuid>.json` | ack of that id, snapshot `policy` | the machine reports mode `local` (a claimed mode shows as such), or no policy was ever signed for it (`never-sent` is then shown only if the admin has a record) |
| `revocation` | digest and version of the local union | snapshot `revocation.digest`; hello digests (`revocation-seen.json`, labelled "at its last handshake") | no revocation exists |
| `aliases` | serial of `aliases.json` | snapshot `aliases` | the admin holds no list |
| `notice-recipients` | serial of the stored list | snapshot (`noticeRecipientsSerial`, existing) | the admin holds no list |
| `self-registration` | serial of the machine's registration here | snapshot `registration` | serial 1 (never renamed or renewed) |
| `peer` | per pair, serial of B's registration | snapshot `peers[]` | the pair involves a revoked machine |

State rule, in order: failed ledger entry for the expected version -> `failed`; confirmed >= expected -> `current` (above -> `ahead`, which is also what a newer policy signed on another admin machine looks like); listing holds the expected id -> `in-flight`; expected id expired -> `expired`; ledger says stored or direct ack but the listing no longer has it and nothing confirms -> `handled-unknown`; confirmed < expected and nothing in flight -> `behind`; no ledger entry for the expected version -> `never-sent`; no data -> `unknown`.

`rejected` is set only where the cause was SEEN (a direct refusal, or a future journal read); it otherwise appears as `handled-unknown` plus a `behind` snapshot, and the page then says `still behind after the document was handled: it was probably rejected or superseded; see the audit of <m> or run machine documents <m> --ask`.

## 3. Test plan and scenarios (TDD, P-7: each test first, seen failing)

1. core: the state function, one case per row of the table in D-1 and the order of the rule above; version `ahead`; mode `local` gives `n/a` for policy; expired; `never-sent` with and without a record.
2. core: parser of the `installed` field: strict shape, `peers` over 64 refused, an absent field accepted (older peer), a wrong type is the same loud "incompatible version" error as the other fields (`bad()`).
3. cli: ledger writer: every send path writes exactly one entry (direct acked, direct refused then inbox, inbox only, `id_conflict`, relay 401 aborting the run, build failure); a test that greps `putInboxDocument(` outside the funnel fails (the two `policyWeb.ts` sites move first).
4. cli: ledger bounds (4 per kind, 256 machines, 1 MiB, the trim warning), corrupt file (loud error naming path and fix, the other commands still run), concurrent writers (lock), no secret in the file (sealed payload and policy text asserted absent).
5. cli: snapshot writer: every admin-signed answer, from the CLI and from the page route, updates the machine's snapshot; an answer without the field leaves `unknown`; overwrite not append.
6. peer side: the answer's `installed` comes from the real stores (install a policy, an aliases list, a revocation, a rename; read it back); a peer in mode `local` reports `policy: null` and its mode.
7. relay listing: two real in-process daemons plus the fake relay: stored, then consumed (gone), then still behind -> `handled-unknown` then `behind`; a relay that withholds the document shows `in flight` never, `handled-unknown` with the "relay said" wording; `npm run test:relay` adds one case against the real relay: machine-admin token lists ANOTHER machine's inbox (not covered today, see section 5).
8. budget: the shared poller never exceeds 6 `requests-list` per minute per peer with both pages open (fake clock).
9. wording: each source maps to its sentence of D-3; no cell says "safe", "protected" or "isolated"; a machine that claims a version never turns a cell green when the ledger says `failed` for a newer one.
10. module: backend route answers the matrix, a relay failure is a warning field, a daemon failure the standard failed source; the wrapper renders every state in jsdom; `npm run check:layout` at 1280 and 1024 px with `--scenarios`; agent-browser pass on the real page.
11. security: a test that fails when anything under `authorize`, `applyPolicy`, `installPolicy`, the inbox and deliver paths imports the snapshot or ledger readers (as test 9 of policy-mode-exposure.md).
12. CLI: `machine documents` text and `--json` equal the page data for the same fixtures; `status` line; `--ask` with one unreachable and one older peer (exit 1, causes named).
13. audit: the `documents-sent` line is written once per action, with counts only, and survives a segment rotation in the reader.

Scenarios for the page (`commons/scenarioList.ts`, ids in kebab-case):

| Id | Shows |
|---|---|
| `documents-all-current` | every cell `current`, one acknowledged directly, one reported |
| `documents-one-offline` | machine not reachable; policy `in flight` for 3 h, other cells `current`; badge text with age |
| `documents-one-rejected` | direct refusal kept with its cause (`not-yet-valid`, clock 3 min behind), then the inbox copy `in flight` |
| `documents-superseded` | ack `already-installed`; a second admin machine signed policy v8 (`ahead`) |
| `documents-never-sent` | policy signed (record v5), no ledger entry |
| `documents-failed-not-stored` | relay 401 aborted the run; `Retry delivery` visible; and the variant with an empty daemon memory showing the CLI command |
| `documents-expired` | stored 31 days ago, never confirmed |
| `documents-handled-unknown` | gone from the inbox, nothing confirmed; `Ask` offered |
| `documents-locked-key` | stale snapshots with their age and `Unlock to ask` |
| `documents-older-build` | one peer without the field: `unknown (older build)` and `machine cli update` hint |
| `documents-relay-down` | warning, ledger and snapshots still shown |
| `documents-ledger-corrupt` | error with path and fix |
| `documents-peer-matrix-gap` | machine D lacks the `peer` document about C |
| `documents-many` | 60 machines: paging, layout |
| `documents-alone` | one machine: empty state with the next step |

## 4. Open questions (each self-contained)

| # | Question | Why it matters / what it blocks |
|---|---|---|
| OQ-1 | Ask the relay owner (poc-owner): can a machine-admin token READ the inbox journal (per document: stored, fetched, deleted, `X-Inbox-Outcome`, `X-Inbox-Kind`, times)? The machine client writes these hints (b8712cb) but no route to read them is documented here. | With it, `read` becomes a real step and `rejected` / `superseded` get a source for documents that went through the inbox; without it they stay `handled-unknown`. It is relay-reported (untrusted): shown as such. Nothing in this spec waits on it |
| OQ-2 | Wire choice: the `installed` field on the existing admin-signed `requests-list` answer (decision 140, chosen), or a dedicated `documents-state` frame? | The field name and shape become fixed for every build in the field once released (an optional field can be added to later, not renamed). The dedicated frame costs a parser (hard rule 1, a new T row) and a second 30 per minute budget. Cheap to switch BEFORE release |
| OQ-3 | Must the state be visible with the admin key LOCKED? Today asking a peer needs an admin-signed request (key unlocked in the page, passphrase in the CLI). Option: a read-only query any trusted peer may send (no admin signature) | It would show fresh state without unlocking, but every trusted machine could then read what each other machine holds (versions, peers list); today only the admin can. The choice changes who may know the network layout |
| OQ-4 | Keep the sealed documents on disk (at most 256 x 16 KiB = 4 MiB, 0600) so `Retry delivery` survives a daemon restart? | Today a restart forgets them (`deliveryRetry.ts:17`) and the page falls back to the CLI command. Persisting is not secret-leaking (sealed) but widens what a stolen disk shows (metadata of every send) |
| OQ-5 | Name and fields of the audit event of D-6 (`documents-sent`) | A chained audit line is permanent; a wrong name stays readable forever. Decide with `audit-rotation.md` readers in mind |
| OQ-6 | "Standard dsl-ui components only": is the module-owned wrapper `machine:DocumentsTracking` (composed of standard components, like `machine:MachinesTable`) acceptable, or must the page be pure DSL YAML? | A pure YAML page cannot send the module header of the retry call nor share the unlock-store poller. Pure YAML would drop Retry and `Ask` from the page |
| OQ-7 | Ledger scope with several admin machines (decision 23): each keeps its own ledger. Accept, or synchronize ledgers through an admin-signed document? | Accepting costs `sent elsewhere` labels; a synchronized ledger is a new document kind (parser, T row, downgrade rules) and an irreversible format |
| OQ-8 | Revocation wording: is "reports the same revocations as this machine" enough, given that a thief of a machine can lie about it? | A false claim cannot weaken enforcement but could reassure the admin about a revoked machine's reach; the real control stays the grow-only merge at every handshake |

## 5. Not grounded in code

- No code reads the relay journal; its content and any API for it are known only from the comments of `relayClient.ts:152-157` and `distribution.md:48-51`.
- That a machine-admin token may list ANOTHER machine's inbox is the written contract (`relay-api.md:19`); no test or code path in this repo exercises it (`listInbox` has only the inbox loop and fakes as callers). The real relay behaviour (answer for an unbound uuid, paging past 256) was not checked.
- Whether each store a snapshot needs exposes its version cheaply (`policy-state.json`, `aliases.json` serial, the peers directory with registration serials, the own registration serial) was checked for aliases, notice list and revocation (`aliasesStore.ts:18`, `noticeRecipientsStore.ts:24`, `network.ts:440`); the field names of the peers directory and of `identity.json` for the serial were not read. That a peers entry always holds registration AND pair secret together (the page's "pair secret present" meaning) was not verified in `importPeer`.
- The size of a snapshot against the frame cap: the cap is 1 MiB (`machine-transport/src/channel.ts:11`) and the answer builder trims `pending` to fit (`requestsList.ts:144-152`); that 64 peers plus the rest always fit with 100 pending groups was not computed.
- Whether a `DataTable` row expansion can host a `VerticalTimeline` (the candidacies page does something similar through its own component); the dsl-ui component list was taken from the imports of `dsl-lib-machine/src/components`, not from the dsl-ui documentation.
- Behaviour of old builds was read from code order, no old binary was run.
- The failure path of the Allow button in `policyWeb.ts` (lines 324-342) records the signed policy before sending; whether an interrupted send there leaves a record the ledger would call `never-sent` was not traced.
