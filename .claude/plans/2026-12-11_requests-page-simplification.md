# Requests page: simplification plan (task #317)

User order (2026-12-11): the page shows far too much wall of text; it must be very simple and clean, basic useful information only, buttons/toggles for more.
Scope: `/modules/machine/requests`, variant B (default). Includes #313 (wait line), #314 (failure alerts), #315 (Allow at once + lifetime in the table header), #316 (no horizontal scrollbar). Review only: no source file changed.

Evidence: screenshots in `.claude/scratch/shots317/` (real page 1280/1024, 16 scenarios, expanded rows, Allow dialog, offline result card, Allowed banner). Word counts: `visible` = DOM text of `main` minus tooltip nodes (approximate, measured on the snapshots); `tooltip` = text of tooltip nodes (shown only on hover).

## 1. Review

What is already right: one standard DataTable, Badges for enums, dsl-ui tooltips, filters in the table toolbar, history Clear.

What is wrong, in order of weight:

1. Every row repeats fixed explanations. Three `read-only` rows carry the same 62-word tooltip each; the tooltip words (331 on 8 rows) outweigh the visible ones (about 200).
2. One row = 5 text blocks: State badge + countdown, From/To + reachability badge, command + badges + status line + "1 time", Asked + tooltip, Actions. "1 time" is on every row, "direct" on half of them.
3. Explanations of the UI itself: intro paragraph, Safer mode tooltip, "Updated 11:54:05, every 15 s", "Allow only adds the command to the list for next time", Expired explainer, per-entry "Asked by the caller, not decided by you".
4. Failure lines carry addresses, ports and CLI flags in the main line (#314).
5. Results pile up under the table: green "Allowed ... lists it" banner (15 words), progress card, "Not delivered yet" card (35 words), a second "Released" card; nothing leaves by itself.
6. The History table (10 rows of 20 to 26-word sentences, a 15-word tooltip per Kind badge) duplicates the Activity page: `backend/requests.ts` already says "the whole history is on the Activity page".
7. Expired section: heading + 33-word explainer + 24 words per card, in large bold text, for items nobody can act on except Dismiss.
8. Duplicates: "Reported" badge plus the muted word "reported" under it; "Waiting now" badge plus "9 min left" plus the Asked column (three clocks per row).

## 2. Ten biggest wall-of-text offenders

| # | Element | Words | Where shown | Source |
|---|---|---|---|---|
| 1 | Widens rights + Once + flagged lifetimes (row Details) | 64 | on Details click, per row | `HeldDetails.tsx` |
| 2 | read-only tooltip, per row | 62 (x3 rows) | hover | `HeldStatusRow.tsx`, `lib/quickAllow.ts` readOnlyVerdict |
| 3 | stdin tooltip, per row | 44 | hover | `StdinBadge.tsx` |
| 4 | Allow dialog, typed pattern ("Accepts ... Refuses ...") | 41 | dialog | `AllowDialog.tsx` |
| 5 | Offline result card | 35 | always, stays | `RequestProgressCard.tsx`, `OfflineRetryPanel.tsx`, `lib/deliverySummary.ts` |
| 6 | Expired explainer | 33 (+24 per card) | always | `ExpiredNotices.tsx` |
| 7 | Batch panel header + per-entry "Why / Asked by the caller" | 30 + 26 per entry | on expand | `AllowSetCard.tsx`, `CallerAskNote.tsx` |
| 8 | Page intro | 30 | always | `requests.yaml` |
| 9 | Safer mode tooltip | 27 | hover | `SaferModeSwitch.tsx` |
| 10 | History sentences (daemon stopped 26, refused/unknown-message 17) x 10 rows + 15-word Kind tooltips | about 200 | always | `backend/requests.ts` historyRow, `RequestsOverview.tsx` |

Next: peer unreachable alert 24 words with addresses (#314), Allow dialog 37 words, Allowed banner 15, Reported tooltip 14.

Per state (visible / tooltip), now: two peers 203 / 331; peer unreachable or too old 212 / 319; only waiting 179 / 327; only refused 146 / 39; notices (Reported + Expired) 312 / 238; batch set expanded + stdin Details open 252 +224 / 357; 60+ rows long commands 268 / 338; real page 268 / 338 (history is half of it). Target after the plan (estimate, not measured): two peers about 115 / 60, notices about 130 / 40, only refused about 90 / 10, real page about 110 / 40.

## 3. Inventory

Class: E = essential (needed to decide or act), D = on demand (behind chevron, Details, tooltip), N = noise (remove).

| Element | Source file | Class | Decision |
|---|---|---|---|
| Page title Requests | `requests.yaml` PageHeader | E | keep |
| Intro paragraph (30) | `requests.yaml` | N | delete; page purpose = 12-word InfoTip beside the title |
| Refresh button | `RequestsOverview.tsx` | E | icon button, tooltip "Updated 11:54:05" |
| "Updated 11:54:05, every 15 s" | `lib/remoteWaitLine.ts` | N | into the Refresh tooltip; no line in steady state |
| Wait line "Asking the other machines..." | `remoteWaitLine.ts` | E while loading | #313: "Reading thinkcentre, mac-m2..." only while pulling; slow: "Waiting for thinkcentre (12 s)" |
| Safer mode switch + 27-word tooltip | `SaferModeSwitch.tsx` | D | keep switch, label "Safer mode", tooltip 12 words |
| Unlock button | `RequestsOverview.tsx` | E when shown | keep, only when a peer asked for it |
| Failure alert (24 words, addresses) | `RequestsOverview.tsx` failureGroups | E (1 line) + D | #314: "thinkcentre unreachable" + Retry; cause, addresses, `machine peer connect --show` in Details |
| Too-old alert | same | E + D | "mac-m2 needs an update"; command in Details |
| Sets unreadable / damaged file warnings | `RequestsOverview.tsx`, backend | E (1 line) + D | one line, detail in Details |
| Machine filter, state chips, search | `RequestsTable.tsx` | E | keep; chips stay (3) |
| Lifetime dropdown, right of header | new (#315) | E | "Allow for: 1 day"; carries the only Widens/Once InfoTip (20 words) |
| Column State: badge + countdown | `RequestsTable.tsx` | E | keep; countdown only for waiting |
| Column From -> To + reachability badge | `RequestsTable.tsx` | E / D | keep names; badge only when not direct (warning dot), full text in expansion |
| Command | `CommandCell.tsx` | E | keep, monospace, one line |
| Badges under command (read-only, stdin, renewal, Caller asks, Reported) | `HeldStatusRow.tsx`, `RequestsTable.tsx` | E / D | at most 2 inline, short words (stdin json, renewal), tooltips <= 12 words, rest in expansion |
| "1 time" / "2 times" caption | `RequestsTable.tsx` | N when 1 | show only "x2" next to the command when > 1 |
| status line (`cardStatus`) | `lib/quickAllow.ts` | D | expansion |
| muted word "reported" under the badge | `RequestsTable.tsx` | N | delete (badge + tooltip are enough) |
| Details chevron inside the cell | `HeldStatusRow.tsx` | D | replaced by the standard DataTable row chevron |
| Asked column + timestamp tooltip | `RequestsTable.tsx` | E | keep ("17 s ago") |
| Actions: Allow, Deny icons | `RequestsTable.tsx` | E | keep; Allow acts at once (#315) |
| Row expansion (new, all rows) | DataTable `expansion` | D | KeyValueList: shell, asked at, times, reachability, why read-only (<= 15 words), stdin declaration, renewal, caller ask |
| Allow dialog (37 words) | `AllowDialog.tsx` | E only to type the passphrase / confirm a typed pattern | after #315: passphrase field only; pattern text in expansion |
| Allowed green banner (15) | `RequestsTable.tsx` result | N | toast "Allowed df -h on midgard2"; row leaves |
| Progress card (Signed / Delivered / Installed / Released) | `RequestProgressCard.tsx` | D | progress inside the row State cell; no card |
| Offline card (35) | `OfflineRetryPanel.tsx` | E (1 line) + D | row notice "thinkcentre offline: signed, not delivered" + Retry delivery; ETIMEDOUT and command in Details; auto-dismiss on success |
| "Released" card kept after done | `RequestProgressCard.tsx` | N | remove after 5 s |
| Set row + expanded entries (30 + 26 each) | `AllowSetCard.tsx`, `AllowSetEntries.tsx` | E (command, hint badge, tick) / D | entry = checkbox, command, hint Badge; Why in InfoTip; digest and header sentence in Details |
| Batch bar | DataTable batchActions | E | keep (lifetime options already inside) |
| Deny form (reason) | `DenyForm.tsx` | E | keep |
| Expired section (heading, 33, 24 each) | `ExpiredNotices.tsx` | D | Collapsible "Expired (2)", closed; row = command + from/to + Dismiss; one 10-word InfoTip |
| History table (10 rows) | `RequestsOverview.tsx`, `backend/requests.ts` | D | Collapsible "Recent activity (10)", closed, 5 rows, link "All in Activity"; sentences <= 10 words |
| History Kind column + tooltips | same | D | drop the column here (Kind stays on Activity) |
| "Refused earlier" subtitle hint (A only) | `RequestsOverview.tsx` RefusedTitle | N | goes with layout A |

## 4. Target layout per state

Always: title with InfoTip; one control row (Refresh icon, machine filter, state chips, search, Safer mode switch, lifetime dropdown at the right of the table header); table; two closed Collapsibles at the bottom only when non-empty (Expired, Recent activity).

- Waiting: row = State badge + "9 min", mac-m2 -> midgard2, command (+ one badge), Asked, Allow / Deny. Nothing else. Chevron opens the KeyValueList.
- Refused earlier: same row, State "Refused", no countdown, "x3" after the command when repeated.
- Reported (notice): same row plus one "Reported" badge (tooltip 10 words: "From thinkcentre's notice at 21:03, not read just now").
- Batch/set row: Type badge "Set", name + "3 commands"; chevron opens entries (checkbox, command, hint badge), then "Allow 3" / "Deny set" buttons.
- Expanded row: 4 to 8 key/value lines, no sentences over 15 words.
- Allow done: row State becomes "Allowed" then the row leaves; toast of 8 words; no banner, no card.
- Allow offline: that row stays with State "Not delivered" (warning), one inline Notice "thinkcentre offline" + Retry delivery + Details.
- Peer unreachable / too old / daemon older: one Notice line + button (Retry or Details). Details holds addresses, flags, command.
- Waiting for peers: one muted line naming what and whom, only while loading or slow.
- Empty: "Nothing is waiting." (4 words).

Standard dsl-ui only: DataTable (expansion, batchActions), Badge, Notice, Collapsible, InfoTip, Tooltip, KeyValueList, IconButton, ToastProvider (host toast; to confirm a module can raise one), CompactSelect (lifetime dropdown), Switch. No custom classes.

## 5. Work packages (ordered; TDD per P-7, test red first)

| WP | Change | Files | Tests to change or add |
|---|---|---|---|
| 1 | Page chrome: delete intro, Updated line, shorten Safer tip, empty text | `requests.yaml`, `SaferModeSwitch.tsx`, `lib/remoteWaitLine.ts`, `RequestsOverview.tsx` | `remoteWaitLine.test.ts`, `RequestsOverviewRemote.test.tsx`, Safer mode tests (6 files) |
| 2 | Wait line + failures (#313 + #314 together, one wording table) | `remoteWaitLine.ts`, `RequestsOverview.tsx` (failureGroups, failureCause), `SourceFailureNotice.tsx`, `lib/loadFailure.ts` | tests with "are not shown" (4 files), `loadFailure.test.ts`; add: no address or flag outside Details |
| 3 | Row content: drop "1 time", "reported", reachability badge (non-direct only); at most 2 badges; tooltips <= 12 words | `RequestsTable.tsx`, `HeldStatusRow.tsx`, `StdinBadge.tsx`, `lib/quickAllow.ts`, `lib/noticeRows.ts`, `lib/stdinNotice.ts` | `requestsTable.test.ts`, `HeldRequests*.test.tsx`, `AllowRequestsTable.test.tsx`, `noticeRows.test.ts`, `stdinNotice.test.ts`, `RequestsBadge.test.tsx`; add a word-budget test per cell |
| 4 | Standard row expansion for every row (replaces the in-cell Details chevron and `HeldDetails`); KeyValueList content | `RequestsTable.tsx`, `HeldDetails.tsx`, `HeldStatusRow.tsx`, `CallerAskNote.tsx` | `HeldDetails.test.tsx`, `CommandNotice.test.tsx`, "Widens rights" tests (3 files); add expansion tests |
| 5 | #315 integration: Allow at once, lifetime dropdown in the header, dialog only for passphrase or pattern | `RequestsTable.tsx`, `AllowDialog.tsx`, `InlineAllow*.tsx`, `lib/lifetimeChoice.ts` | `AllowDialog*.test.tsx`, `InlineAllowForm*.test.tsx`, `lifetimeChoice.test.ts` |
| 6 | Results (#316): toast, row-state progress, one-line offline notice with Details, auto-dismiss; no stacked cards | `RequestProgressCard.tsx`, `AllowProgress*.tsx`, `OfflineRetryPanel.tsx`, `lib/deliverySummary.ts`, `lib/deliveryOutcome.ts`, `lib/allowProgress.ts`, `RequestsTable.tsx` | `RequestProgressCard.test.tsx`, `AllowProgress*.test.tsx`, `deliverySummary.test.ts`, "Not delivered yet" / "Waiting for the release" tests (5 files) |
| 7 | Set rows: trimmed entries, details folded | `AllowSetCard.tsx`, `AllowSetEntries.tsx`, `AllowSets.tsx`, `lib/allowSetFlow.ts` | `AllowSets.test.tsx`, `allowSetFlow.test.ts` |
| 8 | Expired and History collapsed; History wording shortened in the backend; Kind column dropped here | `ExpiredNotices.tsx`, `RequestsOverview.tsx`, `backend/requests.ts` | `ExpiredNotices.test.tsx`, `requests.test.ts`, `requestsHistoryMock.test.ts`, scenario `requests-history` |
| 9 | Delete layout A once the user confirms B (code and A/B dock entry) | `RequestsOverview.tsx`, `HeldRequests.tsx`, `AllowSets.tsx`, `AllowStyleSwitch.tsx`, `AllowCardVariants.tsx` | A-only tests |
| 10 | Layout check and docs: `check:layout` states Allow-done with a long env-prefixed command, batch rows, expanded batch, offline; specs `admin-ui.md`, `app-module-parity.md` | `scripts` check:layout, `.claude/specs/2026-11-13_machine-network/` | run `npm run check:layout` at 1280 and 1024 |

WP 1 to 3 give most of the visible gain with no behaviour change and can ship first. WP 5 and 6 depend on #315 and #316 owners; do not start them in parallel on the same files.

## 6. Risks

- Tests assert wording (counts of files with the string: Safer mode 6, Updated 5, are not shown 4, Not delivered yet 3, Widens rights 3, Reported by 3, Answered just now 4): each changes with its WP, not after.
- Scenario hints (`commons/scenarioList.ts`) and `requests.yaml` comments quote the old wording; scenario ids stay.
- The row chevron column costs 32 px: `RequestsTable.tsx` omits it when there is no set because of 1024 px; moving the Details chevron out of the cell is cost-neutral but must be proven with check:layout.
- Removing the reachability badge removes the "via relay / unknown" hint before an Allow: keep a dot for non-direct and the text in the expansion.
- Rule 104 (every enum in a table column is a Badge) conflicts with dropping the History Kind column: confirmed only by the user; otherwise keep Kind as a Badge without tooltip.
- Toast for results: not verified that a module can raise a host toast; fallback is one Notice line of 8 words that auto-clears.
- #313 to #316 are in progress by other agents in the same files (working tree already holds `remoteWaitLine.ts`); sequence WP 2, 5, 6 after they land.
- Security wording is not decoration: "Widens rights ... byte for byte" is the consent text of an Allow. It must stay reachable in one click (lifetime InfoTip plus expansion), not disappear.

## 7. Not checked

- The real page showed the app-core PIN dialog on load; I cancelled it, so the real peers were never read (real page = this machine's two Reported rows). Real data with live peers not seen.
- Horizontal scroll (#316) not measured: `eval` is blocked by a guardrail hook. Seen: a right-edge scroll shadow on the table at 1024 px after an offline Allow (screenshot `allow-offline-card-1024.png`); not seen after a refused-row Allow with a short command (`allowed-banner-1024.png`). A long env-prefixed command and the expanded batch result were not reproduced.
- Layout A not screenshotted. 1024 px only shot for 4 states. Set Allow flow and Deny form not exercised; `AllowSetCard.tsx` (407 lines) and `RequestProgressCard.tsx` not read in full.
- Word counts are DOM text minus tooltip nodes from accessibility snapshots, not a pixel count; the targets are estimates.
- Whether History and Activity show identical entries is inferred from a source comment, not compared.
- A transient "Failed to load modules: TypeError: Failed to fetch" appeared on the page during the run (dev server activity of another agent suspected, not proven).
- Not mine: browser session `wait176` was already running; left alone. Mine (`req317`) is closed.
