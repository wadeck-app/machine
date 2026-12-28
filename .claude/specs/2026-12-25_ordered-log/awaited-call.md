# Awaited call: `await distribute(...)` (MACH-313)

**Status:** DRAFT v1 2026-12-27, design only: nothing built, nothing run. Marks as in `ordered-log.md`: [V] read in code or spec at the cited place; UNVERIFIED = not checked; INVENTED = a name or rule proposed here. Builds on `ordered-log.md`, `tool-applier-contract.md` (applier contract), `wrapper-contract.md`; rules for tool authors: `docs/tool-integration-rules.md`.

## 1. Goal and decided semantics

A Node/TypeScript caller writes `const r = await distribute('<@queue> push build.done')`. The call comes back by itself when the command has been executed everywhere. No polling by the caller, no blocking CLI, no delay the caller can set.

| # | Semantics | Decision |
|---|---|---|
| 1 | The call resolves when EVERY machine awake at submission has finished: applied, refused (exit 10) or failed | D-QUORUM-AWAKE (only awake machines count) |
| 2 | Sleeping machines are reported `pending-delivered-on-wake` and never block the call | D-QUORUM-AWAKE, D-STORE-FWD |
| 3 | The result is per machine, refusals and failures included, with the divergent marker | owner requirement (MACH-313) |
| 4 | Package name, protocol, compatibility promise | my technical call (sections 4, 5), reversible; the publication question is Q2 |

"Delivered on wake" is today the catch-up of the log (`log-fetch` on start and on contact, `ordered-log.md` section 6): log messages are never queued (`neverQueuedWire`, `logWiring.ts:35` [V]). Same guarantee for the user (the sleeper applies when it wakes), different mechanism than the outbox.

## 2. The key gap and its solution

### 2.1 The gap [V]

| Fact | Where |
|---|---|
| The proposer learns the DECISION (certificate), never the apply outcome of other nodes | `logService.ts` `decide` fan-out (`:852-857`) sends `log-decide`, nothing comes back |
| `result(id)` reads only `applied.results` of the LOCAL node (`outcomeOf`, `logService.ts:331`) | local only |
| `AppliedOutcome` holds `{index, state, kind, reason, fix, note}`: no exit code, no duration, no start time (those are only in the audit `completed` line, `cmdApplier.ts:175`) | `logStores.ts:140` |
| The CLI waits by polling `logResult` every `pollMillis` up to `waitSeconds` (removed by MACH-330, section 4) | `cliDistribute.ts` |

### 2.2 Options

| Option | Idea | Verdict |
|---|---|---|
| A. Push | Each node, after saving its state, sends a signed `log-outcome` app message to the origin; the origin aggregates | RECOMMENDED: no polling, one message per node per command, authenticated by the envelope, store-and-forward for an origin that is off |
| B. Pull | After the decision the origin asks every node `log-outcome-ask` until each answers | rejected: polling between machines, new request/reply frames, N x rounds; kept only as the liveness probe of section 2.5 |
| C. Gossip of applied cursors | Nodes broadcast `applied` index | rejected: gives "applied up to j", not the per-command exit, refusal or failure |
| D. Queue events (MACH-312) | Each machine publishes its own events to its local queue | rejected as the answer: local to each machine, no network view (interim only, already approved) |

### 2.3 Option A in detail

| Item | Rule |
|---|---|
| Topic | `log-outcome`, ordinary app message (signed, acked, deduped by message id, outbox when the origin is off: the sender uses `sendAppMessage` with its outbox, NOT `neverQueuedWire`). Rights: Q1 |
| Body (v1, unknown fields ignored) | `{ v: 1, proposalId, index, node (the sender's uuid, must equal the envelope signer), state: "done"\|"failed", kind?: "refused"\|"unsupported", code, exit?, reason?, fix?, startedAt?, durationMs?, divergent: boolean, divergentSince?: index }` (built and decoded by `machine-core` `awaitOutcomeWire.ts`; a refusal is `state: "failed", kind: "refused"` on the wire, which is what the aggregate reads as `refused`) |
| `code` | short stable code, never free text: `ok`, `refused`, `unsupported`, `not-allowed-here`, `alias-unknown`, `timeout`, `start-failed`, `output-too-large`, `exit-nonzero`, `outcome-unknown-after-crash`, `applier-threw`, `no-applier` |
| `reason` (bounded) | `refused`: the tool's own first stderr line, at most 200 chars, printable ASCII (exactly what `result` already prints [V `tool-applier-contract.md` section 2]). `failed` and `unsupported`: NO reason and NO fix on the wire (decision of W3: the code is the closed answer; the machine's own text stays in `result(id)` on that machine). `note` (exit 0 stderr) is NOT sent |
| `divergent` | the sending node's marker at send time (`applied.divergentSince`, `tool-applier-contract.md` section 11): true on every report of an already divergent node, `divergentSince` = its first index |
| When sent | After `stores.applied.write(next)` (`logService.ts:716` [V]); entries whose `notAfter` passed are not reported (nobody waits any more); an entry applied by a catch-up is reported the same way |
| Crash before the send | `AppliedOutcome` gains `reported?: true`; at start the node re-sends every non-reported outcome of an entry still inside `notAfter` (idempotent: dedupe key `proposalId + sender`) |
| Origin side | Accepts an outcome only if: envelope signature = the named node [V envelope signing, `appMessage.ts`], the proposalId is an await recorded on this machine, the sender is in the frozen set (2.4) or a bonus reporter (stored, not awaited), no outcome from that sender yet. FIRST outcome wins; a different second one is audited (`log.outcome.conflict`) and ignored |
| Origin itself | its own outcome comes from its local apply, same record |
| Persistence | `<configDir>/log/awaits.json`: `{ id, submittedAt, awake[], asleep[], outcomes{uuid: body}, final }`, bounded by `log.resultHistory` [V setting]. Survives a daemon restart; also makes `machine distribute result <id>` show every machine (a CLI gain, same data) |

### 2.4 "Awake at submission" (frozen set A)

| Item | Rule |
|---|---|
| Source | The FIRST fresh probe of the origin's own proposer loop after the submit (`probe()`, `logService.ts:787` [V], `log.probeTimeoutMs`): `A = {self} + reached`. No extra probe, no extra wake |
| Sleepers S | `peers()` minus A, `leftAside` machines included (code `left-aside`, they still catch up on contact): reported `pending-delivered-on-wake` |
| Frozen | A and S never change for this call. A node of S that wakes and reports meanwhile is stored (bonus), never awaited. A node of A that falls asleep afterwards is handled by 2.5 |
| Differs from R | R (the quorum set of the deciding slot, `ordered-log.md` section 7) belongs to the proposer of that slot and can change per round; A is the submitter's view and is what the caller can reason about. A node of A outside R still receives the decision by `log-decide` or fetch |
| First probe delayed | If this machine is not caught up and waits (`logService.ts:799`), A is frozen at the first probe that succeeds; `onProgress` shows the reason meanwhile |

### 2.5 "Finished" and the bounds (no caller-set delay)

Finished for a machine = a `log-outcome` received for it (applied: exit 0; refused: exit 10; failed: exit 75, other, timeout, not allowed, unknown alias). Terminal states of the call:

| Machine state | When |
|---|---|
| `applied`, `refused`, `failed` | outcome received |
| `pending-delivered-on-wake` | machine in S |
| `unreachable` | machine in A, decided, no outcome, and one of the two rules below fired. NOT a verdict that the command was not applied: the node may apply it later and its late outcome is stored (read with `result(id)`) |

| Rule | Code | Definition |
|---|---|---|
| U1 no answer | `no-answer` | After the decision, the origin probes each silent node of A every `log.awaitProbeIntervalMs` (INVENTED, proposed 5000, the same probe function as `probe()`); `log.awaitProbeMisses` (INVENTED, proposed 3) consecutive misses = unreachable. A node that answers probes is alive: it is applying (its backlog is bounded by `cmdTimeoutMs` per entry, [V] killed past it), so the wait goes on |
| U2 ceiling | `no-outcome-in-time` | `log.awaitCeilingSeconds` (INVENTED, machine setting, proposed 600, NOT an SDK parameter): from the submit, every node of A still silent becomes unreachable. Bounds an alive node whose report never comes (old build, lost message) |
| Not decided at the ceiling | error `NotDecidedError` | The command is still pending (no quorum). The call rejects with the id: the outcome is UNKNOWN, not "not applied" (an adopted value can be decided after `notAfter`, `ordered-log.md` section 5). The fix text says: read `result(id)` later, do not blindly resubmit |

Result: the call always ends: decision phase and apply phase share the ceiling, nothing waits on the network forever. `notAfter` (at most 30 days [V `DOCUMENT_RETENTION_SECONDS`]) is NOT the bound: far too long for an await.

## 3. Local protocol: daemon <-> SDK

Transport: the existing loopback HTTP + bearer token of the daemon-kit (`createDaemonClient`, `send(command, payload)`; `logClient.ts:12-27` [V]). No new listener (hard rule 1). Long-poll by the DAEMON (held request), so the SDK is woken at the moment of a change; the caller never polls and the SDK never sleeps-and-asks. UNVERIFIED: the per-request `timeoutMs` of the client (`types.d.ts:35`) lets a held request outlive the 5 s default: verify in WP5 before relying on it; the fallback is a streaming route, same payloads.

| Command | Request | Answer |
|---|---|---|
| `distributeSubmit` | `{ protocol, text, stdin? }` | `{ ok: true, id, daemon: { protocol, accepts } }` or `{ ok: false, code, message, fix }`. Does the pre-check of D-LOG-14 on the daemon side (today in `cliDistribute.ts:68`, files read by the CLI) and the size checks, so the SDK needs no access to `allow-cache.json` |
| `distributeWatch` | `{ protocol, id, revision }` | Held until the await changes past `revision` or is final; no timer (MACH-330: a periodic renewal is polling). The ceiling of 2.5 ends it. `{ ok: true, revision, phase: "deciding"\|"applying"\|"final", index?, reason?, awake: [{uuid,name}], machines: [MachineOutcome...], final: boolean }`. STATE, not events: any revision can be re-asked, so a lost answer or a restart loses nothing |

| `distributeRelease` | `{ protocol, watcher }` | `{ ok: true }`. MACH-330: answers the held watch of that caller only (`watcher`, optional field of `distributeWatch`), so an abort leaves no connection open |

| Contract item | Value |
|---|---|
| Version field | `protocol` in every request (SemVer string, absent = refused: no legacy); the daemon states `daemon.protocol` (what it implements) and `accepts` (SemVer range of clients), same scheme as `queue/docs/push-protocol.md` [V] |
| Contract file | `packages/machine-distribute-client/contract/distribute-protocol-1.json` (JSON Schema of the two requests and answers, the code table) + a human page `docs/distribute-protocol.md` in this repo; a test pins code constants to the file (precedent: queue-sdk `contract.test.ts`, `protocol-1.json` [V]) |
| Initial version | `1.0.0` |
| Auth | local bearer token read from `<configDir>/health_token` by the daemon-kit client; the local token never authorizes a peer request (hard rule 2) |

## 4. API: package `machine-distribute-client`

Named by function (it calls `distribute` and waits). Workspace package `packages/machine-distribute-client/`, ESM + CJS, Node >= 24, runtime dependency only `@wadeck-app/singleton-daemon-kit` (`latest`, port file and token discovery, the same as `logClient.ts`). Private or published: Q2.

```ts
// Plain functions: nothing is kept between calls (the daemon-kit client re-reads port file and token on every send).
export interface MachineOptions { configDir?: string; reconnectGraceMs?: number; reconnectPauseMs?: number }

/** Resolves when every machine awake at submission has finished. Never resolves early, never polls. */
export function distribute(command: string, options?: MachineOptions & { stdin?: string; signal?: AbortSignal; onProgress?: (p: Progress) => void }): Promise<DistributeResult>;
/** The same result for an id, final or in progress (it does not wait). */
export function result(id: string, options?: MachineOptions): Promise<DistributeResult>;

export type MachineState = 'applied' | 'refused' | 'failed' | 'pending-delivered-on-wake' | 'unreachable';

export interface MachineOutcome {
  machine: string;            // name
  uuid: string;
  state: MachineState;
  code: string;               // section 2.3 codes, plus left-aside, no-answer, no-outcome-in-time
  reason?: string;            // bounded, printable ASCII; never raw stderr beyond the refused line
  fix?: string;
  exit?: number;              // exit code of the applier when it ran
  divergent: boolean;         // the node is marked divergent (this command or an earlier one)
  divergentSince?: number;    // index of the first failed entry
  startedAt?: string;         // ISO, spawn time on that node
  durationMs?: number;        // active time, suspend not counted
}

export interface DistributeResult {
  id: string;
  index?: number;             // log slot
  complete: boolean;          // true: no machine is still awaited (unreachable and sleeping ones are terminal)
  machines: MachineOutcome[]; // one per enrolled machine, origin included, sorted by name
}
```

| Item | Rule |
|---|---|
| Resolve vs reject | Per-machine `failed`, `refused`, `unreachable`, `pending-delivered-on-wake` RESOLVE: they are data (the call did its job). Rejections are only: the command was not submitted or the wait itself broke |
| `command` | the alias command text (`<@queue> push build.done`), 1 to 2048 printable ASCII [V `cliDistribute.ts:129`]; body in `stdin` (UTF-8 text) |
| Errors | all extend `MachineDistributeError { code, message, fix, id? }`; never thrown from a timer, never swallowed |
| `AbortSignal` | aborting rejects `AbortedError` with the id and the text "the command was NOT cancelled: it may still be decided and applied; read `result(id)`". Nothing is revoked (the log cannot un-submit) |
| `onProgress` | called on each daemon revision: `{ phase, awaiting: names[], reason? }`; optional, for logs and UI; no effect on the result |
| Connection lost mid-wait | the SDK re-asks `distributeWatch(id, revision)` (state is persisted by the daemon) for a fixed internal grace of 30 s (constant of the contract, not a parameter), then rejects `DaemonLostError` with the id |

| Error class | Cause | Fix text |
|---|---|---|
| `DaemonNotRunningError` | no daemon | `machine startup enable` or `orch restart-job machine` |
| `DaemonTooOldError` | `Unknown command "distributeSubmit"` or `daemon.protocol` below the SDK minimum | `machine cli update`, then restart the daemon |
| `SdkTooOldError` | the daemon `accepts` excludes the SDK protocol major | update `@wadeck-app/machine-distribute-client` |
| `NotAllowedError` | pre-check refused: per machine cause + `machine admin allow ...` (same text as the CLI) | nothing was submitted |
| `CommandTooLargeError` / `InvalidCommandError` | size, not ASCII | numbers and the reference-by-id advice [V `cliDistribute.ts:135,162`] |
| `NotDecidedError` | ceiling reached before the decision | `result(id)` later; do not resubmit blindly |
| `AbortedError`, `DaemonLostError` | see above | `result(id)` |
| `StartingError` | daemon log still starting | ask again in a moment |

MACH-330 (2026-12-28): `machine distribute` uses `distributeSubmit` + held `distributeWatch` and reads `logResult` after each change; it still returns once THIS machine applied, at most `waitSeconds` later (one timer, then `distributeRelease`). `pollMillis` is removed.

## 5. Compatibility promise

| Item | Promise |
|---|---|
| Protocol version | own SemVer (`1.0.0`), independent of package versions, constants in the contract file |
| MINOR/PATCH | optional request fields, new response fields, new `code` values: old SDKs ignore unknown fields. SDK code treats an unknown `code` as the opaque string and an unknown `state` as `failed`-like: it is NEVER mapped silently to `applied` |
| MAJOR | removal, rename, new required field; the daemon keeps the previous MAJOR in `accepts` for at least one release cycle |
| Daemon older than the SDK | rejects `DaemonTooOldError`, fix `machine cli update` and restart the daemon; nothing is submitted |
| Daemon newer than the SDK | within `accepts`: works. Outside: `SdkTooOldError` with the package to update |
| Peers (`log-outcome` `v`) | `v: 1`; unknown fields ignored; a body with an unknown `v` is refused with the cause in the audit (not applied as v1). MIXED BUILDS: a node without `log-outcome` never reports; the origin shows it `unreachable` after U2 with `no-outcome-in-time` (the fix text names "update every machine together", `tool-applier-contract.md` section 6). No capability negotiation between machines: UNDESIGNED (risk R3) |
| What the result is | what each node REPORTS, not a certified proof (crash-fault model, `ordered-log.md` T-xxx-b) |

## 6. Security

| Item | Rule |
|---|---|
| Exposed to the SDK | state, code, exit, bounded reason, timings, divergent marker; no applier stdout, no stderr other than the refused first line (200 chars, already readable by `result`), no args, no stdin body, no env, no paths. The machine's own cause texts carry no child output [V `cmdApplier.ts` builds them] |
| Tool rule (new) | the first stderr line of an exit-10 applier travels to the origin machine (and the SDK caller): it must never contain a secret. Goes to `tool-integration-rules.md` |
| Who may call | a local process able to read `<configDir>/health_token` (same as every verb, hard rule 2); unchanged exposure: it could already run `machine distribute`. The allow list of every node still decides what runs |
| Rights (Q1) | DECIDED, Option A (user ruling D-LOG-OUTCOME-IMPLIED, 2026-12-27): `log-outcome` is one of the topics implied by enrolment (`LOG_TOPICS` in `messageRights.ts`, read by `impliedByEnrolment`; D-LOG-13): no admin signature, NO message-right entry anywhere (no manifest row, no N x (N-1) rows), effective at release; one source of truth, pinned by the test that counts the log topics (8: the 7 of the log and `log-outcome`, `messageRights.test.ts`) and by an e2e test where a rights document that does not list it still lets the message through. Widening check (hard rule 4): the right only lets a node tell a machine an outcome; the receiver acts on it only for a proposalId it submitted, from a node of the frozen set. It grants no execution. Option B (explicit rows signed once) is NOT built |
| Hard rules | 1 no new listener (peer channel and loopback only); 2 loopback token never authorizes a peer request, the peer message is handled by code in a separate path; 3 `log-outcome` handler registered by code, creates no handler; 4 see Rights; 5, 11 no relay: app message sealed to the addressee; 8 audit lines carry `proposalId`, node, state, code, never reason text or args; 9 unchanged (appliers still run scrubbed, bounded); 10 see the threat row |
| New threats (PLANNED ids after T-xxx-o; `threat-model.md` not edited; rule 10: none Open at ship) | T-xxx-p forged or replayed outcome: signature = named node, frozen set, known id, first wins, dedupe `proposalId + sender`. T-xxx-q node lies about its result: not mitigated, same as T-xxx-b, documented in the result type. T-xxx-r outcome flood: accepted only for open awaits, per-sender cap `MAX_APP_MESSAGES_PER_MINUTE` [V]. T-xxx-s leak through `reason`: closed set of codes, bounded refused line, machine-written causes only. T-xxx-t DoS by held requests: `distributeWatch` is token-gated, at most `log.awaitMaxWatchers` concurrent (INVENTED, 64), each ends at the next change, at final or at the ceiling; a dead caller's request keeps its slot until then (accepted) |

## 7. Test plan (P-7: test first)

Core (pure, `machine-core`, no I/O, fake clock): `awaitAggregate` = reducer over `{ frozen(A,S), decided(index), outcome(node, body), probe(node, ok), tick(now) }`.

| # | Test | Pass when |
|---|---|---|
| p1 | Property: any permutation, duplication and replay of the same outcomes | same final result (commutative, idempotent) |
| p2 | Property: any event sequence ending with a tick past the ceiling | every machine of A terminal; `complete` true; never an infinite wait |
| p3 | Sleeper (node in S) never blocks and never counts; its late outcome is stored, the returned result unchanged | holds for all orders |
| p4 | First outcome wins; a different second one is flagged, not applied | holds |
| p5 | Outcome from a node outside A that is not a bonus reporter, or for an unknown id | ignored, audited |
| p6 | U1: 3 probe misses = `unreachable/no-answer`; a miss followed by an answer resets the count | exact timestamps with the fake clock |
| p7 | Awake node failing (exit 1, timeout, unsupported 75) | `failed` with code, `divergent` true, later reports of it carry the marker |
| p8 | Node refusing (exit 10) | `refused`, reason bounded to 200, ASCII only |
| p9 | Undecided at the ceiling | `NotDecidedError` data, no result |

Daemon level (`logTestCluster.ts` [V], 3 nodes): outcome sent after the write, resent after a crash before the send (`reported`), origin off then woken receives it (outbox), a node asleep at submit (S) then waking reports into the stored result, daemon restart mid-await resumes by id, `distributeWatch` wakes within the same tick as the change (no sleep), protocol refusals (old daemon: unknown command; accepts range). SDK level: fake daemon answering scripted revisions, abort, connection loss for under and over 30 s, every error class with its fix text, `contract.test.ts` against `distribute-protocol-1.json`.

Acceptance (DEL-3, real run, 3 machines, one session of the user, not a loop): (a) all awake, 2 aliases: one OK, one exit 10; (b) one machine asleep: call returns without it, it shows `pending-delivered-on-wake`, then wakes and `result(id)` shows its outcome; (c) one machine with an alias that fails: `failed` + `divergent`; (d) a machine killed after the decision: `unreachable/no-answer` within about 3 x 5 s; (e) restart of the origin daemon during the call; (f) latency measured from the last applier exit to the resolve.

## 8. Phasing (dependency order)

| WP | What | Testable alone |
|---|---|---|
| W1 | `machine-core/src/awaitAggregate.ts`: types, reducer, codes, p1 to p9 | yes, pure |
| W2 | Outcome enrichment: `ApplyHint`/`AppliedOutcome`/`cmdApplier` carry `code`, `exit`, `durationMs`, `startedAt`, `reported`; `logOutcomeWire.ts` encode/decode v1 with caps and ASCII filter; `result` prints them (also shows the CLI the exit and duration) | yes: unit tests, existing log tests stay green |
| W3 | Node side: send after write, resend at start, skip after `notAfter`; topic implied by enrolment (Q1 decided A). BUILT 2026-12-27: `awaitOutcomeWire.ts`, `logService.ts` (`reportOne`, `reportPending`, `log-outcome` case), `logWiring.ts` (outbox wire, tracker); settings `log.outcomeLifetimeSeconds` (the "notAfter" of an entry: the command age, default 1 day) and `log.awaitMaxRejectsPerSender`; the origin of a command never sends to itself (its own outcome is W5) | `logTestCluster`: origin receives; origin off then woken |
| W4 | Origin side: frozen A/S at the first probe, `awaits.json`, handler checks, U1 probes, U2 ceiling, audit lines | cluster with the fake clock |
| W5 | Daemon commands `distributeSubmit` (pre-check moved), `distributeWatch`, protocol constants, `contract/distribute-protocol-1.json`, `docs/distribute-protocol.md`; verify the held-request timeout. BUILT 2026-12-27: `log/distributeCommands.ts`, `log/distributeProtocol.ts`, `distributePrecheck.ts` (shared with the CLI), tracker `watch`/`fail`/`close`, service `submit(cmd, { awaited })` (A and S frozen at the first probe, own outcome fed locally, `fail` when maxAttempts is exhausted), daemon timer `startAwaitTimer` (step every `log.awaitProbeIntervalMs`); setting `log.awaitMaxWatchers` (64). MACH-330 (2026-12-28) removed the hold (`log.watchHoldSeconds`, `daemon.watchHoldMs`): the SDK passes `timeoutMs: 0`; the kit HTTP server sets no response timeout; a forgotten or unsaved change also answers the held request. `distributeSubmit` returns no `index` (unknown until decided): `watch` carries it | in-process daemon with the real commands |
| W6 | Package `machine-distribute-client`: client, errors, abort, reconnect, README/reference/troubleshooting (queue-sdk layout) | fake daemon + the W5 in-process daemon |
| W7 | Docs: section 9 updates; CLI migration to the same commands is a separate task | review |
| W8 | DEL-3 acceptance of section 7 | real run |

Every WP ships green on its own; nothing before W5 is reachable by a caller, so W1 to W4 change no visible behaviour except the extra fields of `result`.

## 9. Where `docs/tool-integration-rules.md` must change

| Place | Change |
|---|---|
| Delivery | new `DEL-4`: a tool that needs "executed everywhere" uses the awaited call of the SDK; it never polls `result` and never loops over peers. Decision id D-AWAITED-CALL (to create) |
| NET-1 / NET-3 | add the await semantics: the call waits for the awake machines only; sleepers are `pending-delivered-on-wake` |
| NET-6 and `cmdTimeoutMs` line | add: a slow applier now delays every awaiting caller, up to `log.awaitCeilingSeconds`; U2 marks it `unreachable` |
| Applier contract (summary) | add the mapping exit -> state (`0` applied, `10` refused, `75`/other failed) and the new rule: the first stderr line of an exit-10 or failed command is sent to the origin machine and the SDK caller: no secret in it |
| Header | link to this file |

Same-step updates elsewhere (not done here): `tool-applier-contract.md` sections 2 (state mapping), 6 (what the origin learns), 11 (marker in the result); `wrapper-contract.md` section 1 (second way to submit); `ordered-log.md` section 10 (rights, 8th topic) and section 15 (no change); `_index.md` file table; `messageRights.test.ts` (count of log topics).

## 10. Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | A node falls asleep after applying, before its outcome leaves: shown `unreachable` though applied | documented; the outcome is stored on arrival; `result(id)` is final truth |
| R2 | A suspended laptop (suspend gap) exceeds U1 and is reported `unreachable` | proposed 3 x 5 s to measure (O-8 style); late outcome stored |
| R3 | Mixed builds: a node without `log-outcome` always ends `unreachable` after the ceiling (up to 10 min per call) | update together (existing rule); capability negotiation left open |
| R4 | A held request longer than the daemon-kit default timeout may not work | verified first in W5; fallback streaming route |
| R5 | Outcome volume after a long catch-up (1000 entries) | skip past `notAfter`, cap per sender |
| R6 | `unreachable` is read as "not applied" by callers | name, code and `fix` text say "unknown"; docs section on it |

## 11. Open questions (user only)

| # | Question | Recommendation |
|---|---|---|
| Q1 | DECIDED A (D-LOG-OUTCOME-IMPLIED, 2026-12-27). Rights of `log-outcome`: (A) implied by enrolment like the 7 log topics (D-LOG-13): no admin signature, takes effect with the release; or (B) explicit message-rights rows signed once with `machine admin allow-set-all --message-right` (N x (N-1) rows, N <= 16)? | A: it grants no execution, only "a machine tells the submitter its own outcome", and B adds a signature step on every new machine for no extra protection (the receiver filters by proposalId and frozen set). B is the fallback if you want every new capability to be an admin act |
| Q2 | Is the SDK published (GitHub Packages, `@wadeck-app/machine-distribute-client`, like queue-sdk) or really workspace-only? Tools in other repos (task, flow, queue) cannot import a private workspace package | publish: a compatibility promise (section 5) only has meaning for consumers outside this repo |
| Q3 | Ceiling default `log.awaitCeilingSeconds` 600 and U1 3 x 5 s: acceptable starting values (to be measured in DEL-3)? | yes, values are machine settings, changeable without an API change |
