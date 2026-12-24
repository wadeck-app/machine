# Allow flow: UX map and audit (MACH-176)

**Status:** review v0.2, 2026-12-24. Spec + audit only, no code changed. Tasks T1-T13 created (table below); Q1-Q3, Q8, Q9 decided; Q4-Q7 wait for the user (gated tasks).
**Scope:** a caller needs a command (or a set) allowed on a target; the owner decides; the target installs; the caller learns the result. Entry points: single request, batch/set. Policy modes: admin, local. Surfaces: CLI, Requests page.
Related: `requests.md`, `allow-set-request.md`, `request-notices.md`, `policy-mode-exposure.md`, `app-module-parity.md` (P2.7), `policy-read-from-target.md` (written by another agent: the stale-base cause is specified there).

## Method and limits

- Page: real page of the dev server (port 4893, `--scenarios`), headless agent-browser, 1280x900, shots in `.claude/scratch-mine/shots-flow/` (`*.png` + `*.txt` page text). The data are MOCKS: they prove what the page renders, not what the backend or a real target does.
- CLI: only `--help` and the read-only `machine requests`. The installed build is `2026.12.23-520-f8f28899`, older than HEAD: it has no `machine admin notify-to`, no `machine policy allow-set/deny-set` (MACH-172, MACH-168). Signing commands were not run.
- Not reproduced (no scenario): stale-base (MACH-174), "Needs admin key" chip (MACH-172). Their cause is from code reading only, marked "(code)".

## Vocabulary target (one life, same words in page and CLI)

`Waiting` -> `Signed` -> `Delivered` -> `Installed` | `Not delivered: <cause>` | `Denied` | `Expired` | `Failed: <cause>`; a set adds `Partly allowed (n of m)`. Today the page has Waiting now / Refused / Not delivered / Installed (card) and the CLI has none of them for a request after the allow.

## Step map

Legend: P = page, C = CLI. Rows say what exists today (observed or code), then the target.

### 1. Request made (caller)

| | Today | Dead end / gap | Target |
|---|---|---|---|
| single | `machine run --wait` holds; caller reads refusal text | caller is not told in the CLI who will be notified or how long it is held (not checked) | `run --wait` prints once: held, who was notified, how to reach the owner |
| set | `machine batch-allow <m> --manifest`; answers per-entry states (waiting, already-allowed, renew-needed, different, declined, refused...) and exits 4/5/6/7/8 | `--help` still says "NOT BUILT: the Requests page card of a set" (stale, the card exists) | fix the help; same state words as the page |
| local-mode target | target accepts and stores the set, nobody can approve it from the page | caller sees "waiting" with no hint that only the target owner can decide | target answer carries `decidedBy: local passphrase on <machine>`; caller line says so |

### 2. Owner told (notice)

| | Today | Gap | Target |
|---|---|---|---|
| notice | the target sends a notice to its recipients (`request-notices.md`); rows from a notice carry a "Reported" badge | a machine that does not list the admin as recipient: chip "Needs admin key", tooltip names `machine admin notify-to <machines>` which does not exist in the installed CLI (MACH-172, tooltip text from the ticket, chip not reproduced) | the page offers the fix (button: add this machine as recipient / unlock the key), the command exists, the tooltip says what happens next |
| no push | the page polls every 15 s and on Refresh | no OS/browser signal, the badge in the sidebar is the only one | open question Q6 |

### 3. Owner finds it in the list

Observed (`requests-two-peers`, `requests-network-mixed`, `requests-peer-unreachable`, `requests-peer-too-old`, `requests-notices`):

- Filters All / Waiting now / Refused, search, sort State/Asked, "Allow for" selector, machine chips (green online, grey offline, red unreachable) with Details.
- Waiting row: `Waiting now` + countdown ("9 min left", sets "71 h 59 min left"), From -> To, command, read-only/stdin badges, Allow (check) and Deny (x) icons, no text on the icons.
- Issues:
  1. Peer unreachable: the scenario hint promises a line "mac-m2 is unreachable: its requests are not shown." with Retry; the rendered page shows only a red chip, no line, no Retry. The cause ("cannot reach mac-m2: cannot connect to "mac-m2": 192.0.2.10:7411 no answer ... see: machine peer connect mac-m2 --show") is in the chip detail only.
  2. Sidebar badge says 9 with 7 table rows (`requests-set-partly-renew`) and stays 9 after the set was allowed (6 rows). Cause unknown: may be the mock. Must be checked with the real backend.
  3. Table "Type" column (Single / Batch) appears only when a set exists: the layout shifts.
  4. The scenario filter and the extension toggle persist between pages (browser storage): the Refused filter was still active when another scenario opened.

### 4. Reads what it grants

Observed dialogs (`requests-allow-offline`, `requests-set-partly-renew`, `signer-extension-absent`):

| Case | Text seen | Problem |
|---|---|---|
| single | title "Allow systemctl status <unit:name(dot)> on thinkcentre for Once" while the row says `systemctl status nginx` | the grant (typed template) is wider than the row: nothing says "also any other unit"; shell not shown |
| set | title "Allow 1 request on thinkcentre?", body "1 selected request, one lifetime for all.", "Set "flow remote" from mac-m2: 1 of 6 entries ticked. The entries you did not tick are marked declined for the caller.", then "Every trusted peer may then run exactly this command on thinkcentre once (the next matching call, from any peer, uses it up)." | the command is never named ("this command"); the entry list is only on the page behind the modal; "1 request" for a set of 6; the line "One lifetime for every entry: the hints of the callers are shown on the entries, they are not applied here" is small print while the entry hint (20 calls) differs from the default Once |
| form placement | single: the signing form opens BELOW the table (page bottom); at 900 px the Sign button is at the fold | the owner may not see it open after pressing Allow |
| extension absent | banner "Signing needs the Machine signer extension, which this browser does not report", Install the extension, Check again, "Without the extension, use the command line, which needs none: machine admin allow <machine> -- <command>" | the CLI line keeps placeholders although machine and command are known |
| lifetime | one global "Allow for" selector above the table plus a second one in the set dialog | two places decide the lifetime; a row never shows the lifetime it will get |

Target: the dialog (or card) always shows, in this order: machine, shell, exact text (and the typed template with "also matches: ..."), stdin rule, lifetime in words ("once", "30 days", "until <date>"), then the passphrase. Same block for single and set (per entry).

### 5. Decides (allow / deny / allow for a duration)

| Action | Today | Gap |
|---|---|---|
| Allow single | icon, dialog, passphrase, "Sign and allow" | icon without label; fine after hover (title "Sign this command as allowed, for the lifetime of "Allow for"") |
| Allow set | per-entry checkboxes in the expanded row; row Allow signs ticked entries; unticked entries are marked declined | the consequence "declined for the caller" is correct but only shown in the modal; entry states (Renew needed, Different shell, Declined, Cannot be allowed) are readable at a glance (good) |
| Deny | red x; reason asked; for a Refused row it only HIDES in this browser ("nothing is sent"), same icon | two meanings for one icon |
| Allow on a Refused row | signs a policy for a caller that no longer waits | no hint that nobody is waiting; fine if the intent is "allow for next time" but the row does not say so |
| local-mode target | Allow is DISABLED (grey) with a hover tooltip: "thinkcentre manages its own allow list (policy mode local): an admin signature would be refused. Run the command shown in each row on thinkcentre (`machine policy allow`, it asks the local passphrase)."; the single row prints `machine policy allow --shell sh -- systemctl status nginx` in small type | tooltip only (wall of text on hover, no touch/keyboard path); no Copy button; the row checkbox stays tickable |
| local-mode set | card shows the notice, clamped to 4 lines with "Show more": "...this set is decided on thinkcentre itself, from the CLI (not on this page yet). Approve it there with `machine policy allow-set <set-id> --entries <numbers> \| --all-entries` ... or refuse it with `machine policy deny-set <set-id>` ... `machine policy delegate` ..." | `<set-id>` is not filled (the id is known); no Copy; the whole thing is a wall of text; the installed CLI cannot run it yet (task 168 landed after this build) |
| Deny a set | one reason for the set, no passphrase | fine (`requests-set-resolved`) |

### 6. Signs

- Passphrase field (hint, eye icon), "Keep unlocked for 5 min", `Unlocked < 5 min` chip in the header after a success (good: state visible).
- Extension path: toggle "Sign with the extension" (state "Not installed"), Install steps, Check again.
- Gaps: no progress state seen while signing (`approve-slow-sign` exists for candidacies only, not requests); wrong passphrase wording not audited here.

### 7. Document delivered (admin mode)

Observed with `requests-allow-offline` (Allow midgard2 -> thinkcentre, then Details, then Retry delivery):

- Row becomes `Not delivered`, line "thinkcentre is offline: signed, not delivered", buttons `Retry delivery` / `Dismiss`, fold `Details`.
- Details (verbatim): "Cause: connect ETIMEDOUT" / "Signed and recorded here (version 1), not delivered yet: thinkcentre cannot be reached (connect ETIMEDOUT). It gets the policy when you press Retry delivery, or run `machine admin distribute --policy ~/.machine/policies/2222....json`, while it is online" / "Policy version 1. `machine allowed thinkcentre` lists it."
- Retry while still offline: the line becomes "thinkcentre is still offline: signed, not delivered" (no spinner or timestamp seen between click and text; unverified whether a progress state exists).
- Good: cause + next step IN the row for the offline case. Remaining gaps:
  1. The row keeps a selection checkbox and loses its lifetime and countdown: the granted lifetime ("Once") is no longer visible anywhere.
  2. "Asked 2 min ago" now counts from the request, not from the signature.
  3. Other failure kinds (target refused, stale-base, asleep, relay refused, relay inbox) have NO scenario: the page text for them was not observed. MACH-174 (user's screenshot): "Not delivered. See Details." with the cause only in Details and in a long red banner ("...mac-m2 refused the document (install-refused): policy refused (stale-base): policy changed, reload: this machine is at version 50, the document was edited from version 0) and this machine has no relay to keep it for later. Run..."). That is the dead end to remove.
  4. Stale-base (code): the page's base is `readPolicyRecord(...)` = "the last one signed here" (`packages/machine-cli/src/policyWeb.ts:164-171`, `:395-412`); an admin machine that never signed for mac-m2 has base 0, so the first Allow is signed from version 0 and the target (at 50) refuses (`packages/machine-core/src/policy.ts:466`). It is recorded as pending version 1 on the admin machine before the target answered (`policyWeb.ts:447`). Whether this leaves the admin record inconsistent with the target is the question of MACH-174 (d): not verified here. Fix direction: `policy-read-from-target.md`.
  5. The CLI side of "signed but pending, NOT in force" (`policyWeb.ts:497`) names `machine admin distribute --policy <file>`; for a stale-base refusal that command can never succeed, yet the same text is used.

### 8. Target installs

- Page shows an "Installed" card in the open row after a success (scenario `requests-after-allow`, layout-checked); success banner for a set: "Allowed 1 entry of the set "flow remote"; entries 2, 3 marked declined." Observed: it says nothing about delivery (delivered/installed/version) or the lifetime granted.
- Local mode: the target installs only what its own passphrase signs; the page cannot show the result of a local approval except by the next refresh.
- Asleep / wake (`--no-wake`, idle-suspend): no scenario, no observed text.

### 9. Caller told

- Single: the held `run --wait` proceeds or exits with the refusal reason. Set: `batch-allow --wait` exit codes 0/4/5/6/7/8 (help).
- Page: nothing shows that the caller was told (no "caller notified" state). Gap only worth a line in the row detail.

### 10. Request leaves the list

- Allowed single: row disappears after the action (observed, set and single). Set: the set card goes, other rows remain. Denied/Refused hidden in this browser: row stays hidden per browser, not per machine state.
- Refresh: auto every 15 s ("Updated 20:05:16"), manual Refresh; after an action the list updated in the mock. Real backend not exercised (see sidebar badge, 3.2).
- A row that is Allowed on the target but still "Refused" in a cached list ("Refused-while-allowed", MACH-174): no scenario.

## Audit: scenarios by state

Present (`packages/app-module-machine/src/commons/scenarioList.ts`, route `/modules/machine/requests?scenario=<id>`; passphrase `scenario-passphrase-2026`):

| State | Scenario(s) | Seen |
|---|---|---|
| waiting, two peers, stdin and read-only badges | `requests-two-peers`, `requests-only-waiting`, `requests-many-rows`, `requests-long-command` | two-peers |
| refused rows, hide, sort | `requests-only-refused`, `requests-refused-hide` | only-refused |
| peer unreachable / too old / offline / online mix / truncated | `requests-peer-unreachable`, `requests-peer-too-old`, `requests-network-mixed`, `requests-network-online`, `requests-truncated` | unreachable, mixed |
| notice-reported rows | `requests-notices` | yes |
| Deny refused by the target | `requests-deny-refused` | not opened (text only in code) |
| Allow to offline target, Retry (3 steps), daemon restarted | `requests-allow-offline`, `requests-allow-offline-restarted` | offline path through Retry 1 |
| Allow rejected by derivation | `requests-bad-placeholder` | not opened |
| set waiting / partly to renew / resolved / ended meanwhile / aliases / unreadable | `requests-set-waiting`, `-partly-renew`, `-resolved`, `-error`, `requests-set-aliases`, `requests-sets-unreadable` | partly-renew (allow end to end), set-error (warning line "Sets of commands on thinkcentre are not shown.") |
| after an allow (banner, Installed card) | `requests-after-allow` | not re-opened (layout check covers it) |
| local mode, peer and self | `requests-local-peer`, `requests-local-self` | both |
| signer extension absent / present | `signer-extension-absent`, `signer-extension-present` | absent |
| history | `requests-history` | no |

Missing scenarios (gaps, each needed to walk a state of the vocabulary):

1. stale-base refusal after an Allow (MACH-174): row text, banner, state of the admin record.
2. Not delivered with the target answering and refusing (install-refused), distinct from offline.
3. Not delivered because the target is asleep (wake attempt) and "relay inbox: will be told when back".
4. Row still "Refused" while the policy already allows it (MACH-174), and the refresh that clears it.
5. Admin page toward a peer whose mode is unknown or changed after load (the batch row with enabled Allow, MACH-174 point 3 at HEAD is fixed only when the mode is known).
6. "Needs admin key" chip (MACH-172) and its fix action.
7. Set allowed to an offline target (Retry delivery for a set), and a set partly delivered / partly allowed (n of m delivered).
8. Set toward a local-mode peer then `policy delegate` (mode changes while the page is open).
9. Expired request and expired set row (countdown at 0, not actionable); `Expired (2)` fold exists in `requests-notices` but no dedicated case.
10. Slow signing (progress) and wrong passphrase on the Requests page.
11. Denied by owner, caller side text (page shows nothing; CLI only).
12. Installed confirmation per machine after Retry succeeds (third retry of `requests-allow-offline`, not exercised in this run).

## Top issues (ordered)

1. Set dialog never names what it signs (command, shell, lifetime per entry) and says "1 request" for a set; hints (20 calls, 7d) are not applied and the default is Once.
2. Delivery failures other than "offline" are unobserved and, per MACH-174, end in "See Details" plus a red wall of text (stale-base cause lives in the base choice, `policyWeb.ts:395`).
3. Admin mode: a first Allow toward a machine whose policy was never read signs from version 0 and is recorded pending before the target answered.
4. No status vocabulary after the Allow: the CLI shows none, the page only Waiting / Refused / Not delivered / Installed; no `Signed`, `Delivered`, `Expired`, `Failed: <cause>`.
5. Local mode: Allow disabled with a hover-only tooltip; set card clamps the fix behind "Show more"; `<set-id>` not filled; no Copy; a page approval does not exist (MACH-177, P2.7).
6. Unreachable peer shows a red chip only: the promised line with Retry is not rendered; cause is in the chip detail.
7. Signing form opens below the table (below the fold at 900 px).
8. Sidebar badge not equal to the rows (9 vs 7 and 9 vs 6), possibly a mock artifact.
9. A Not delivered row loses the lifetime and keeps a selection checkbox; the Deny icon on a Refused row only hides (same icon as a real Deny).
10. Help and tooltip texts name commands the installed CLI lacks (`admin notify-to`, `policy allow-set`); `batch-allow --help` keeps "NOT BUILT: the Requests page card of a set".

## Prioritized tasks

| # | Title | What | Why | Files | Test |
|---|---|---|---|---|---|
| T1 | Stale-base: read the target base before signing, or fail with the fix in place | Ties to `policy-read-from-target.md`: fetch the current policy of the target (or refuse before the passphrase with the one-click fix); never record a pending version that the target will refuse; say whether anything was left half-done | MACH-174 a, d: every first Allow from an admin machine without a copy dead-ends | `machine-cli/src/policyWeb.ts` (`baseOf`, 395-412, 447), `machine-core/src/policy.ts:466`, `app-module-machine/src/backend/allowSets.ts` | core unit test of the base; scenario `requests-allow-stale-base`; real page check |
| T2 | Delivery failure kinds: cause + next step in the row | One table cause -> line -> action (Retry, Reload and allow again, Wait for wake, Copy command) for offline, refused, stale-base, asleep, relay; no "See Details"; the banner and the row say the same sentence | MACH-174 b, MACH-176 rule 2 | `app-module-machine/src/backend/deliveryRetry.ts`, `commons/deliveryRetryMock.ts`, dsl-lib-machine requests row components | scenario per kind (gaps 2, 3), page check, unit test of the table |
| T3 | One life status (page and CLI) | Define the states (vocabulary above) in `machine-core`; the page chip and `machine requests` print the same words; `machine requests` lists signed/pending/installed for what this machine signed | MACH-176 rule 3 | `machine-core/src/requests.ts`, CLI `requests` view, row state mapping in dsl-lib-machine | core test of the mapping; CLI snapshot; scenarios for each state |
| T4 | Allow dialog names the grant | Same block for single and set: machine, shell, exact text, typed-template widening, stdin, lifetime in words, per entry for a set; "n of m entries" in the title; hints of callers applied or an explicit choice | step 4 | dsl-lib-machine allow dialog components, `allowSetResolve.ts` | component test + shot of both dialogs |
| T5 | Valid actions only per row | Hide or explain disabled Allow (visible line, not tooltip); selection limited to actionable rows (no checkbox on Not delivered/local-mode/expired rows); distinct icon/label for "Hide" vs "Deny" | MACH-174 c, MACH-161 | requests table row components, `machinesRequestsState.ts` | scenarios `requests-local-*`, selection test |
| T6 | Local mode text: fill and copy | Fill `<set-id>`, entries and shell in the set notice; Copy button; collapse the note to one sentence + the copy block; until P2.7 | MACH-161, MACH-168 follow-up | `commons/machinesRequestsState.ts:125-129`, `backend/requests.ts:214,366,428` | scenario `requests-local-peer`, shot |
| T7 | Unreachable / needs-key lines in place | Render the promised line with Retry for an unreachable peer; "Needs admin key" offers the fix (add recipient / unlock) and names an existing command; ship `admin notify-to` or change the text | MACH-172, step 3.1 | `backend/requests.ts`, chips component, CLI `admin` | scenarios 6 and unreachable; CLI help test |
| T8 | Refresh truth | Row state equals real state on open and after each action; badge equals rows; clear a cached Refused once allowed | MACH-174 (refused while allowed), step 10 | `backend/requests.ts`, `commons/machinesRequestsState.ts`, sidebar count source | scenario gap 4; real backend check |
| T9 | Signing form placement and progress | Open the form as a modal or scroll into view; show a progress state while signing | step 4/6 | dsl-lib-machine allow form | shot at 900 px; slow-sign scenario for requests |
| T10 | Browser approval in local mode (P2.7) | Local signing domain, key-file route, passphrase prompt, single and set approval, deny | MACH-177 | `app-module-parity.md` P2.7, web crypto package | after T3/T4 share the dialog |
| T11 | Missing scenarios | The 12 gaps above | each task needs a state to check | `scenarioList.ts`, `commons/*Seed.ts` | `check:layout` additions |
| T12 | Machine page items of CORE-83 | The 10 rows of `app-core/.claude/specs/2026-12-23_ux-quality-pass.md` for the machine module (PIN modal on load, activity text wall) | MACH-175 | per row | per row |
| T13 | Stale texts | `batch-allow --help` "NOT BUILT", texts naming commands missing from the installed build | step 1, issue 10 | `machine-cli` help | help test |

Order: T1, T2, T11 (scenarios first for 1, 2), T3, T4, T5, T6, T7, T8, T9, T13, T12, T10.

Created 2026-12-24 (title prefix `[allow-flow T<n>]`):

| T | Key | Status | Gate |
|---|---|---|---|
| T1 | MACH-208 | backlog | |
| T2 | MACH-209 | backlog | |
| T3 | MACH-210 | backlog | |
| T4 | MACH-211 | waiting-user | Q4 |
| T5 | MACH-212 | waiting-user | Q5, Q7 |
| T6 | MACH-213 | waiting-user | Q5 |
| T7 | MACH-214 | backlog | |
| T8 | MACH-215 | backlog | |
| T9 | MACH-216 | backlog | |
| T10 | MACH-217 | backlog | |
| T11 | MACH-218 | backlog | |
| T12 | MACH-219 | backlog | |
| T13 | MACH-220 | backlog | |

## Open questions

1. **Status words.** Decided 2026-12-24: rename to the vocabulary above, one table in `machine-core`, same words in the page and `machine requests` (T3).
2. **Stale-base.** Decided 2026-12-24: closed by the hybrid/fetch-before-sign decision. Single Allow, batch, allow-set and Allowed edit read the target policy first; when unreadable, an explicit "sign on the last verified copy" choice; never sign from 0 (T1).
3. **Pending record.** Decided 2026-12-24: keep it, label it "pending, not yet confirmed by the target", drop it on a stale-base refusal (T1).
4. Decided 2026-12-24 (coordinator, reversible; T4 built on it). Lifetime: dialog only, pre-filled from the caller hint, the default shown in words.
5. Decided 2026-12-24 (T5, T6 built on it). Local-mode page: a disabled button plus a visible copy block with the exact command, with the reason in plain words, until P2.7.
6. Decided 2026-12-24: out of scope for this pass (no owner notification beyond the sidebar badge); listed in `out-of-scope.md`.
7. Decided 2026-12-24 (T5 built on it). Deny icon on a Refused row: rename to Hide with another icon, plain-language label and reason.
8. **Sidebar badge.** Decided 2026-12-24: it counts rows; confirm what the real backend returns before any change (T8).
9. **Extension npm install button / notice-recipients page action.** Decided 2026-12-24: separate tasks after T1-T6: server-side npm install button (MACH-173), notice-recipients page action (MACH-172 part 3). An extension update button now exists (MACH-203).

## Build notes (2026-12-24: T11 scenarios 1-3, T1, T2, T3)

Deviations and facts found while building. Real Chrome and a real daemon were not used (dev-server scenarios, headless agent-browser).

| Topic | Fact |
|---|---|
| T1 already built | D2/D3 of `policy-read-from-target.md` (commits 2dbc4e8, e13e25c) already read the target before a single Allow, batch, allow-set and Allowed edit. Added here: a target that refuses the delivery as stale-base drops the pending record of that version (`dropPendingVersion`, page route `policyWeb.ts` only), kind `stale-base`, sentence names both versions. Not done: the CLI paths (`admin allow` ...) keep the refused policy as pending. |
| Pending label | "pending, not yet confirmed by <machine>" is shown in `machine requests` (SIGNED HERE) and in the Details of a not-delivered row. The Allowed page shows no pending state (not built). |
| T2 table | `machine-core/src/deliveryFailure.ts`: kinds offline, asleep, refused, stale-base, relay-refused, no-route; one line, one next step, one action each. The daemon writes the sentence, the page parses it back (message text only: the page receives no `kind`). Retry delivery is offered only for offline/asleep (the daemon keeps that policy). |
| asleep | The page and daemon never send a wake packet. `asleep` is recognised only from a wake wording in the cause (`offlineKindOf`); with the real daemon it can only appear if a cause carries it. Scenario `requests-allow-asleep` simulates it. |
| Inbox case | A result `delivery: inbox` still reads as done (row leaves). Not changed. |
| Browser bundle | `machine-core` barrel imports `node:crypto`: the page imports `lifeStatus.js` and `deliveryFailure.js` by path (`@wadeck-app/machine-core/src/<file>.js`), guarded by `dsl-lib-machine/src/lib/browserSafeImports.test.ts`. |
| T3 words | Table `machine-core/src/lifeStatus.ts`. Added two words outside the life: `Refused` (refused earlier, nobody waits) and `Answered`. Page: "Waiting now" -> "Waiting", "Answered just now" -> "Answered", Not signed / Not confirmed / Not released -> `Failed`, a denied hold -> `Denied`. Sets with entries already in force: chip `Partly allowed`, line "n of m allowed", full label in the tooltip (narrow column at 1024 px). CLI: `WAITING` section and "N waiting" header; new `SIGNED HERE` section (Signed, Not delivered: cause, Installed) from the policy records and the audit log. Not built: Delivered, Signed and Expired are table words with no page state yet. |
| Defect found | `deliveryConfirmed` (`policyRecord.ts`) reads audit lines as `{event,...}` but the log stores `{seq,prev,entry,hash}`: it can never confirm a legacy record. Not fixed (new `deliveryOf` reads the real shape). |
| Scenarios | Added `requests-allow-stale-base` (refused once, the second Allow succeeds), `requests-allow-install-refused`, `requests-allow-asleep`. T11 gaps 4-12 not built; no `check:layout` case added. |
