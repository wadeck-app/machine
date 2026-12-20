# Admin UI (WP8): app-module-machine and dsl-lib-machine

**Version:** v0.2 draft (2026-11-29; v0.1 2026-11-14). Facts from app-core-owner and dsl-owner (read from their repos, partly unverified as marked). Implements decisions 18, 19, 36, 40, 50.

The page only UNLOCKS the admin key: it applies no length rule to the passphrase (the rule of decision 51, 12 characters minimum, is enforced where the key is created, `machine admin init` and `machine setup`).

## Facts that shape the design

| Topic | Fact | Source |
|---|---|---|
| Module layout | `packages/app-module-machine`: `manifest.json`, `src/backend/index.ts` (routes under `/api/modules/machine/...`, `ctx.dataDir`), `src/dsl-views/*.yaml`, `src/dsl-components/` (dsl-lib, loaded into the shell, same origin), `src/commons` (shared with the browser, no `node:` imports, enforced by `app-core-cli check`) | app-core `module-authoring.md` |
| Commands | `app-core-cli init ./app-module-machine --id machine --title "Machine"`, `check .`, `dev . --watch`, `BUNDLE_VERSION=<v> app-core-cli package .`, `npm publish` (ships `dist-module` only) | app-core-owner |
| Siblings to copy | `queue/packages/app-module-queue`, `orchestrator/packages/app-module-orchestrator` (+ `dsl-lib-orch`), reference `app-core/packages/test-app-modules/app-module-example` | app-core-owner |
| Browser to relay | impossible: CSP `connect-src 'self'`; the relay admin token stays server side, in the module backend (reads `_secrets_/relay-admin.json`), the page calls only `/api/modules/machine/...` | app-core-owner |
| Browser to daemon | impossible for the same reason; the backend calls the machine daemon on 127.0.0.1 (port from `daemon.port.json`, read at each request); auth of that call is ours | app-core-owner |
| app-core API auth | none: only Host and Origin checks; any local process can call a module route as the user, so a route that spends the token or signs is a risk (keep routes read-only or add our own check) | app-core-owner |
| WebCrypto | Ed25519, X25519, P-256 work in Chrome 156 on localhost (secure context); PBKDF2, HKDF, AES-GCM everywhere; other browsers not verified; no WASM (CSP has no `wasm-unsafe-eval`) | app-core-owner |
| Components | no timeline in dsl-view (Stepper is a horizontal wizard); `Tooltip` wraps one element with string content; domain components stay in `dsl-lib-machine`; dsl-ui has `VerticalTimeline` (statuses incl. `skipped` and `unrecorded`, backtick pieces in monospace, `statusLabels`), `InfoTip`, `Text inlineCode` / `renderInlineCode` (445); the module uses them, no own timeline | dsl-owner |
| Secrets in components | only in component `useState`/`useRef`; never `$setVar`, `$publishOutput`, `@registryBind formData`, a URL parameter or an Error message | dsl-owner |

## Decisions (reversible, logged D25 and D26)

- **D25 Signing happens in the browser**, key held as a non-extractable `CryptoKey` after unlock, bounded by the unlock timer, wiped on lock or tab close. Reason: a server-side key would sit in the process shared with every other module backend and any local process could request signatures through our route. Residual risk for the threat model: other modules' components share the origin and could patch `crypto.subtle` or read the DOM (decision 19 accepts it).
- **D26 One interface, two implementations**: the browser needs a WebCrypto implementation of the machine-core operations it uses (admin key file unlock, canonical JSON, Ed25519 signing of registrations, documents, policies, revocations, HKDF, X25519 sealing with the Ed25519-to-X25519 public key conversion). It lives in its own package `machine-webcrypto` (no `node:` imports), tested against the Node implementation with fixed vectors and with cross-verification both ways.

## Open design point: pair secret derivation and non-extractable keys

`derivePairSecret` keys HKDF with the admin seed, which needs the raw seed in page memory. A non-extractable key cannot do that. Option: derive the pair secret from a deterministic Ed25519 signature over a domain-separated string with both uuids and serials (Ed25519 is deterministic and unforgeable without the key, so it is a keyed PRF), then HKDF of that. Same property (any admin machine recomputes the same secret, retries are idempotent), no raw seed in the page. Changing it is free until the first real enrollment. To decide with the browser implementation.

## Pages (decision 40) and what each needs

| Page | Source of data | Actions |
|---|---|---|
| Machines | backend route to the daemon (`list`, presence, addresses, aliases) | alias set and remove |
| Candidacies | backend route to the relay (admin token): list with `uuidBound` warning | reject (built: row action, PIN, no signature); approve (built, lots 1-6: dialog, passphrase at each approval, signature in the page, decision and documents through the backend), see "Approve from the page" |
| Requests (decisions 73, 74) | daemon command `requests` (audit log of this machine, same reader as `machine requests`) | read-only: pending (exact command to allow), history, chain state. The other machines are pulled by the page: a `requests-list` document signed in the browser with the unlocked key, posted to `POST /requests/remote` (sensitive), after the unlock and every 15 s (requests.md, decision 74). Scenarios: `requests-two-peers`, `requests-peer-unreachable`, `requests-peer-too-old`, `requests-truncated`, `requests-deny-refused`, `requests-history` (start locked) |
| Allowed (decision 104) | daemon command `allowed`: the policy installed here with its call counters, the policies signed here for the others (the readers of `machine allowed`) | read-only: per machine version, mode, when signed, entries by shell with lifetime, text and machine filters, `N entries on M machines`; edit and remove are part 2 (needs a signature design) |
| Policy | local policy files through the daemon | edit allowlists and limits, sign in the page, install and distribute |
| Audit | daemon audit log | view and verify the hash chain |
| Unlock | none (page memory only) | passphrase, unlock duration, lock now |

The Candidacies page (Approve and Reject built: see "Approve from the page") shows a vertical timeline on the left (candidacy received, details checked, passphrase and signature, documents distributed, security code compared: the real chronology, no step is done while an earlier one is not) with an "i" tooltip per step naming the threat it answers. The route computes the steps (`candidacyTimeline.ts`) for the oldest pending candidacy and a step is done only when the relay data proves it: none -> all to do; pending -> received done, checked current; approved (relay status) -> received, checked, signed done; rejected, expired or unknown status -> received only. The relay data never proves the security code or the distribution, so the route leaves them to do; while an approval runs, the page lays what it proves over the steps (`approvalTimeline.ts`: passphrase used -> signed current; relay accepted -> signed done, delivery current, code to do; daemon report `delivered`/`none` -> distributed done (machines waiting in the relay inbox count, the step says how many), code current, worded as waiting on the candidate machine ("compare the code with the one it shows and answer there, N if they differ, then `machine admin revoke <name>`"); `partial`/`failed` keeps distributed current and the code to do; the page never marks the code done: the comparison is made on the candidate machine, `machine join` pins the admin key only after the person's own yes); a note names the followed candidacy. The table and the timeline are one component (`machine:CandidaciesTable`) so both share that state. The tab shows a badge with the number of pending candidacies (module indicator).

## Work breakdown

1. `machine-webcrypto` package with vectors against machine-core (this document, D26).
2. Backend routes: read-only status, list candidacies, post decision (the signature arrives from the page), distribution; every route that spends the token validates the shape and refuses without a page-produced signature.
3. dsl-lib components: timeline (generic, incubating), passphrase and signing, final code display.
4. DSL views for the five pages; scaffold with `app-core-cli init`, copy the sibling test layout (including a real-server backend integration test).
5. Publish with the same process as `app-module-queue`.

## Facts from orch-owner (siblings, read in their repo, nothing run)

- The registered component type is `<module id>:<Name>`; for orch it is `orchestrator:<Name>`, so ours is `machine:<Name>` as planned.
- Entries are generated from `src/components/*.tsx` JSDoc tags (`@registryCategory`, `@registryTags`) by a script into a committed `src/generated/entries.tsx`; `app-core-cli package` bundles to `dist-module/dsl-lib/entries.mjs`. Components may call `fetch` themselves on an API base; the module backend (`ctx.registerRoute`) talks to the daemon with a bearer token file (`<configDir>/health_token` for orch).
- Tests: two vitest projects, `ui` (jsdom, testing-library, tests next to sources) and `lib` (node, one global setup that packages the module once).
- Publishing: neither `dsl-lib-orch` nor `app-module-orchestrator` is published on its own (`private: true`). CI runs check and package, then a script copies `dist-module` into the CLI package as `app-module/`; the daemon registers that folder with app-core at start. For machine this means the module ships INSIDE `@wadeck-app/machine-cli` (WP9), and the daemon registers it with app-core at start (to design with app-core-owner: how the daemon finds app-core).
- Daemon auth from the module backend: a token file next to the config (to define for machine: a `health_token`-like file under `_secrets_`, read by the backend, required by the local daemon API for every route that is not read-only status).

## D27 Pair secret derivation: signature-based (decided 2026-11-14)

`derivePairSecretV2` (machine-core) and its WebCrypto twin (machine-webcrypto): the admin key signs `machine/pair-secret/v2 NUL uuidA:serialA NUL uuidB:serialB` (ordered by uuid), then HKDF-SHA256 over the 64 signature bytes. Deterministic (Ed25519), unforgeable without the admin key, no raw seed needed, so the browser keeps a non-extractable key. Identical outputs in Node and WebCrypto on fixed vectors and 100 random cases. The only production call site is `machine-cli/src/distribute.ts` (switched in a follow-up commit once the bootstrap work in machine-cli is done). The V1 seed-based function stays exported, deprecated. Consequence unchanged (T-36): whoever can sign with the unlocked admin key can recompute every pair secret.

## Health route (decision 65)

`GET /health` is the update test of app-core-cli (app-core `module-authoring.md`, "Update test of app-core-cli"). Always 200 with `{ ok, checks: [{ name, ok, detail }] }`, GET only, no write (tests compare the config folder listing before and after), at most about 2 s (relay and daemon asked in parallel, 2 s each). The staged server uses the REAL config folder and a temp app-core data dir; the module writes nothing at load time (it only registers routes).

| Check | ok:false when | Otherwise (ok:true) |
|---|---|---|
| `config-dir` | folder missing, not a directory or unreadable (advice: `machine setup`; the module still loads) | readable |
| `identity` | `_secrets_/identity.json` missing, corrupt or without name | the machine name only, never the keys |
| `config-files` | a present file of `_secrets_/{peers,address-state}.json`, `{policy,connections,peer-records}.json` is not valid JSON (path and fix named) | valid or absent |
| `relay` | `relay.json` corrupt or invalid (path, fix) | absent: "not joined"; `GET /api/whoami` with the machine token: reachable; down, timeout, refused token or odd status: the cause in `detail` |
| `admin-token` | `relay-admin.json` corrupt or invalid (path, fix) | absent: informational; present: scopes from `/api/whoami` (`full access` for null), or why unknown |
| `daemon` | never | answers (name) or why not (stopped, token refused) |

Rule: ok:false only for what the update could cause or what makes the module unusable. A relay outage is ok:true ("relay unreachable: <cause>") because updating the module cannot fix the relay. No token or key text is ever in an answer.

## Status of the work breakdown (2026-11-14)

| Item | Status |
|---|---|
| 1 `machine-webcrypto` | Done (separate work) |
| 2 Backend routes | Slice 1 done, read-only: `GET /status`, `/machines`, `/candidacies`, `/health` (`packages/app-module-machine`, 53 tests incl. a real app-core server test, local app-core-cli devDependency). Post decision, distribution and the signature check are not started |
| 3 dsl-lib components | `packages/dsl-lib-machine` (jsdom tests, generated entries, CSS): `PassphraseSigner` (unlock and sign a registration in the page, key in a ref), `FinalCodeDisplay`. Not done: the key file route, wiring the signed result to a backend post, the two components are on no page yet |
| 4 Views and scaffold | Scaffold, `machines.yaml`, `candidacies.yaml` (timeline of the five steps driven by the relay data, no buttons) and a tab count on Candidacies done. Policy, Audit, Unlock pages not started |
| 5 Publish | Not started |

Facts found in slice 1:

- The daemon local API is `POST /<command>` on 127.0.0.1 with `Bearer <configDir>/health_token`, answer `{ result }`. The port comes from `daemon.port.json` as planned.
- The daemon `list` carries only uuid, name and aliases. Presence and addresses are added by machine-cli (`addRelayView`, not exported): the Machines page does not show them yet and says so (`presenceNote`).
- The `x-machine-module` header cannot be required on read routes: DSL `$sources` and the manifest tab count send no custom header. `guard.ts` exists and is tested for the signing and spending routes (later slices). Any local process can call every route of the module; read routes only return what that process could read from the user's files, apart from the relay query made with the admin token.
- `machine-cli` exports neither the relay client, `reviewCandidacy`, nor the config dir resolution: their minimal pure logic is copied in the module (`candidacies.ts`, `configDir.ts`), to keep in step.

## Approve from the page (request #146; status 2026-11-27, lots 1-6 built)

Visible on the page: **Approve** and **Reject** on each pending row (`machine:CandidaciesTable`; Approve only where `canApprove`: pending, unexpired, uuid, key, random and code present, no problem). Reject keeps its `$actions.reject` (reload, no `confirm`), called by name from the component after its own INLINE confirmation "Reject <name>?" (`RejectCandidacyConfirm`, a region under the table, no dialog; Cancel / Reject; the name goes in the request body so the toast says "<name> rejected"); threat notes: threat-model.md, "Reject button" and "Approve from the page". `machine admin approve` stays (rebind, admin machine renewing itself while it has peers, terminal use).

Flow of Approve (`ApproveCandidacyPanel`, `lib/approveFlow.ts`; inline, see "Inline approval"): PIN, `GET /approve-context/:uuid`, checks without passphrase (candidacy code recomputed from key and random as received by `proveCandidacy`, refused loudly on mismatch; list problems; uuid trusted with another key; admin machine renewing itself with peers), panel (the validity sentence of `validitySentence`, warnings: revoked earlier, relay rebind), passphrase typed at each approval (`FieldSecret` in the panel: no unlock window, no holder, field emptied when read), ONE non-extractable unlock signs the approval, the import and the peer documents, key locked, then `POST /candidacies/:id/approve`, then `POST /approve-distribute`, then the 25-digit security code computed in the page, shown with the instruction to compare it on the candidate machine (no button on the page).

| Lot | Status | Content | Where |
|---|---|---|---|
| 1 | built | List answer carries `identityPublicKey` and `random`; `proveCandidacy` recomputes both codes | module backend `candidacies.ts`, dsl-lib `lib/candidacyProof.ts` |
| 2 | built | `buildApproval` (pure): registrations, pair secret V2, sealed bundles, sealed approval v2, import for the admin machine, final code | `machine-webcrypto/approvalBuilder.ts` |
| 3 | built | Daemon `approveContext` and `importCandidate` (registration verified against the pinned key, pair secret opened with the identity key of this machine; `key-changed` stays in the CLI) | `machine-cli/candidateImport.ts` |
| 4 | built | `POST /candidacies/:id/approve` (body exactly `{ approval, adminImport }`), `GET /approve-context/:uuid` | module backend `candidacyApprove.ts` |
| 5 | built | `approveContext` also carries `others` (registrations of the other trusted peers) the stored `noticeRecipients` and the stored `aliases` (decision 116, or null; a damaged file is `aliases-invalid` before the passphrase; an answer without the key is refused by the page); `buildDistribution` (page: peer documents both ways, list of notice recipients per machine reached, the stored aliases list verified against the unlocked key then sealed as it is to the NEW machine only, others verified against the admin key); daemon `approveDistribute` verifies every document (admin signature, addressee, window, id derived from its own registrations and its stored aliases list: `stale-aliases` when it changed since the page read it; the body is unchanged) and delivers through `put` of `distribute.ts` (shared with the CLI, direct then inbox), same report (`formatDistribution`); `POST /approve-distribute` (sensitive + header, body exactly `{ candidateUuid, documents, noticeRecipients }`) | `machine-webcrypto/distributionBuilder.ts`, `machine-cli/approveDistribute.ts`, `distribute.ts` |
| 6 | built | Dialog, table with timeline, `ConfirmSignModal askEveryTime` | dsl-lib-machine |

Behaviour to know:

- A document the page did not send (could not be built) is a named failure with `machine admin distribute <uuid>`; a failed delivery never undoes the approval and is shown loudly with the code still displayed.
- The admin machine approving ITSELF is allowed only when it has no other peer (nothing to tell); with peers the page refuses before the passphrase and names the CLI command (`distributeAdminRenewal` has no page twin).
- No expiry (decision 130, the CLI default); not editable in the dialog. The help sentence says trust lasts until the admin revokes it. With a limit (`--days`, CLI only): past `validTo` the other machines stop trusting the machine until it is approved again (`verifyRegistration` returns `expired`, `buildDirectory` drops it; a rename of another machine never extends it). The page code still signs 365 days and says so until `approveFlow.ts` follows (see decision 130).
- Not verifiable without a real browser and relay: the PIN dialog flow, the real fetcher and header, the final layout; see the report of the work.

### Result and progress UX

- The timeline is the page's (`CandidaciesTable`), never a second one in the dialog (UX review 7).
- Result order: one outcome sentence (coloured only when something needs attention), the security code (large, monospace) with "must read exactly the same on <name>", the instruction "Compare it with the code shown on <name> and answer there: N if they differ, then run `machine admin revoke <name>`" (no buttons), then only the machines that need attention, and the raw report behind "Show details" (only with such a line). See UX review 7.
- Per-machine data comes from the daemon: `approveDistribute` answers `machines[]` (`state` delivered / inbox / failed, `code`, `reason`, `next`) built from the same report as `text` (`deliveryMachines.ts`); `formatDistribution` output is unchanged. A page without `machines` in the answer reports the delivery as not confirmed and says to update the module.
- A machine revoked here earlier was enrolled before: its admin key is already pinned, it prints no code and enrolls by itself. The page then says "No code to compare: this machine already trusts your admin key", shows no code or buttons, keeps nothing, and the step "Security code compared" is "Not needed" (`skipped`: neither Done nor Current; it never blocks nor precedes a done step).
- Before the passphrase the dialog is one help sentence ("Enrolls <name> until you revoke it: ...", `validitySentence`), the warnings that change the decision (revoked earlier, relay rebind) and the passphrase field (key hint as description); nothing the page already shows (hostname, address, uuid, timeline). The table keeps Name, Age, Status and the actions (hostname and address are in the row expansion) so no word is cut.
- The page has no "Codes match" / "Codes differ" buttons (removed 2026-12-05): they only recorded an answer on the page, and the decisive confirmation (pinning the admin key) is made on the candidate (`machine join` shows its own code and asks to confirm). The sentence sits next to the code, in the panel and when read again.
- The relay purges the candidacy random once approved, so the code cannot be recomputed later. The page posts it right after the approval (`POST /approval-codes`, write route, public value) to `<configDir>/approval-codes.json` (module state, no daemon or relay change): kept 7 days, newest 20, one per machine. It is listed under the table ("Show security code: <name> (approved <age> ago)") and written on the step "Security code compared" of the followed approved candidacy. A refusal to keep it is shown in the dialog (the code stays on screen); a damaged file is reported on the page with the fix, never hides the list.
- Retry delivery (no passphrase): `POST /delivery-retry`, body exactly `{ uuid }` (the subject of `approveDistribute` / `revokeApply`), answers the same shape as the delivery it finishes (`DistributeAnswer`, ALL machines told; one delivered earlier stays delivered).
- The daemon keeps in MEMORY only (`deliveryRetry.ts`, never on disk) the documents not stored by the last run, one entry per subject, newest replaces older; a run that stored everything drops it. A restart loses them: `nothing-retained` (409) names `machine admin distribute <uuid>`, which asks the passphrase.
- Safe: only documents the daemon already verified against the pinned admin key (verified again, expiry included, before every retry); nothing is signed, so hard rule 4 is unaffected. An expired kept document is `bad-document` (422) with the CLI command.
- Never retried: documents the page did not send. They stay failures in every report, with the CLI command. A revocation also retries the removal of the revoked machine from the relay.
- Allow progress card on the Requests page (`RequestProgressCard`, user feedback 2026-12-06, status: built, layout A/B open):
  - Header hierarchy: the command is primary (14px mono, truncated with the full text in a `title`, never wraps the layout); line 2 is muted 12px (`on <machine>`, `Signed: <lifetime>`; `permanent, until you remove it` is shown as `permanent`, the full sentence is the tooltip and the Details); ONE status badge sits next to the duration.
  - Success is slim at once: no bar, no chips; the duration and the buttons show on hover, on keyboard focus anywhere in the card, or with Details open (they stay in the tab order). Running and failed cards keep the bar, the chips, the duration, the buttons and the cause. Not built: auto-dismiss of a succeeded card; touch screens have no hover (focus and Details still reveal the buttons).
  - Allow card header: layout C chosen 2026-12-06 (the A/B test `allowcard` and layouts A and B are deleted): the status badge leads line 1 (replaces the icon), then the command, the duration and the buttons; line 2 is the machine and the lifetime.
  - Scenarios: `GET /hold-progress/:machine/:id` is mocked (held 6 s after the first question, then allowed; `systemctl status nginx` ends denied) so Released and Not released can be seen; before, a scenario Allow never ended.

## Revoke from the page (status: built)

**Revoke** on each trusted peer row of the Machines page (`machine:MachinesTable`; never on this machine; a revoked machine is no longer listed). Same pattern as Approve; `machine admin revoke` and `machine admin distribute <machine>` stay (terminal, retry).

Flow (`RevokeMachineDialog`, `lib/revokeFlow.ts`): PIN, `GET /revoke-context/:uuid` (daemon `revokeContext`: name, uuid, highest serial, installed entries and version, registrations of the peers that stay trusted, stored notice list; refused with the fix when this machine has no admin key, is the revoked machine, or does not trust it), one line ("Revokes <name>: ..."), folded Details, passphrase typed at each revocation (`askEveryTime`, hint as `helpText`), ONE non-extractable unlock signs the union list and the sealed documents (`machine-webcrypto/revocationBuilder.ts`), key locked, then `POST /revoke` (sensitive + header, body exactly `{ uuid, signed, documents, noticeRecipients }`, daemon `revokeApply`).

- `revokeApply` verifies the list against the pinned key, that it adds exactly this machine up to its highest serial on top of what is installed (`stale-revocation` if another revocation landed meanwhile), and every document (signature, addressee, window, ids derived locally); then installs the list, delivers with `put` of `distribute.ts` (direct, then inbox) and removes the machine from the relay (`removeRevokedFromRelay`, shared with the CLI). Nothing is installed when a check fails.
- The revocation stands whatever the delivery does (as the CLI). With no admin relay token it is installed here and the answer names `machine admin login` then `machine admin distribute <uuid>`.
- Result: the shared result dialog (`OutcomeDialog`, UX review 7); the revoked machine gets a line only when it could not be removed from the relay. The list refreshes as soon as the daemon answers.
- Not verifiable without a real browser: dialog layout and the 8-column table at 1000 px (fallback: move UUID to a row expansion, as Candidacies did).

## Rename and network aliases from the page (status: built; dialogs and Machines table checked in a real browser, UX review 7)

Row actions of the Machines page: **Rename** (every row, this machine included, decision 120; Revoke stays absent on this machine, with no tooltip) and **Aliases** (every row; opens the aliases of THAT machine, read-only target). Same pattern as Revoke: PIN, context GET, passphrase typed at every action (`askEveryTime`), ONE non-extractable unlock, key locked, then one sensitive POST (module header). Terminal twins stay: `machine admin rename <machine> <new-name>`, `machine admin alias set|rm|send` (decisions 115, 116).

| Action | Context (daemon) | Built in the browser (`machine-webcrypto`) | Apply (daemon) |
|---|---|---|---|
| Rename | `GET /rename-context/:uuid` (`renameContext`: trusted registration, machines, network aliases, revoked serial, other registrations, notice list) | `buildRename`: plan (`buildRenamedRegistration` port: same name, taken, lookalike, alias conflict, revoked, expired), signed registration (same uuid and key, serial + 1, same expiry; this machine: a new 365-day one, see below), peer documents both ways, notice lists, `self-registration` for the machine. THIS machine: `renameContext` answers `current: null` and `self: { identityPublicKey, heldSerial, sealedPairSecrets }` (every trusted peer in `others`, the pair secret of each pair sealed by the daemon, never in the clear), `buildRenameSelf` signs ONE registration (valid 365 days from now) and one `peer` document per peer, no notice list, no `self-registration` | `POST /rename` `{ uuid, signed, documents, noticeRecipients }` (`renameApply`); for this machine `noticeRecipients` must be `null` and the daemon applies the name to its own `identity.json` and calls its hook |
| Aliases | `GET /aliases-context` (`aliasesContext`: stored list, machines, revoked uuids, registrations to tell) | `buildAliases`: `planAliasChange` port (valid, no machine-name or lookalike, no unknown or revoked target, 64 max, repoint = rm then set), list serial `max(now, held + 1)`, one sealed `aliases` document per machine except this one | `POST /aliases` `{ signed, documents }` (`aliasesApply`) |
| Notice recipients | `GET /notice-recipients-context` (`noticeRecipientsContext`: stored list, machines = this machine first then trusted peers, registrations to tell, max 8) | `buildNoticeRecipients`: serial `max(now, held + 1)`, recipients sorted and unique, one sealed `notice-recipients` document per trusted peer (not this machine) | `POST /notice-recipients` `{ signed, documents }` (`noticeRecipientsApply`) |

- Notice recipients (information only, never a right): both routes `sensitive` + module header. The daemon verifies the list against the PINNED key, requires it newer than the stored one (`stale-notice-recipients`), every recipient to be this machine or a trusted peer (`bad-notice-recipients`), re-derives each document id, installs, then delivers. Retry subject: `NOTICE_RECIPIENTS_SUBJECT_UUID` (machine-core); terminal retry `machine admin notify-to <machines>`. The list is network-wide (one list, every machine holds it): there is no per-target list.

- The daemon trusts nothing the page says: it verifies against the PINNED key, re-runs the plan on what it holds and requires the same result (rename: identical body, serial + 1, expiry unchanged; this machine: `buildRenamedSelfRegistration`, serial above the one held, no expiry; aliases: exactly one alias added or removed, same entries), re-derives every document id, and installs nothing when a check fails. Install first (`importPeer` keeps the pair secret / `installAliases`), then deliver with `put` (direct, then inbox); a failed delivery never undoes it.
- Result and retry: the shared result dialog (UX review 7), **Retry delivery** through `POST /delivery-retry` (no passphrase). The subject is the machine uuid for a rename and `NETWORK_ALIASES_SUBJECT_UUID` (machine-core) for the aliases. After a daemon restart the terminal command is the way out (`machine admin rename <new> <new>`, `machine admin alias send`).
- Dialogs (UX review 7): Rename shows the rule under the field and "Will be saved as: <normalised>" as soon as something is typed; Aliases lists the aliases of the machine, Save alias and Remove are separate signatures.
- Not verified in a real browser: focus return, actions column at 1024 px with 60-character names (checked at 1024 px with short names only), real timing of a signature.

## Custom styles audit (2026-11-28)

Rule: the module UI uses standard dsl-ui components only (dsl-ui 2026.11.28-410). `lib/styleTokens.ts` keeps only what has no standard equivalent; `lib/standardOnly.test.ts` fails if a replaced token comes back. Lines are those before the change.

| Token | Uses (file:line, role) | Standard replacement | State |
|---|---|---|---|
| NOTICE_SUCCESS | AllowRequestsTable:113 result; AllowedList:136 last change; HeldRequests:218 deny result; UnlockedKeyBar:101 unlocked bar | `Notice` success | replaced |
| NOTICE_WARNING | ActivityLog:254 chain; AllowRequestsTable:113; AllowedList:136,144; CallerAskNote:27; ConfirmSignModal:133; InlineAllowForm:98; RequestsOverview:178,183,201 | `Notice` warning (RequestsOverview:178,183: danger, keeps role alert) | replaced |
| NOTICE_NEUTRAL | ActivityLog:256; AllowRequestsTable:116; CallerAskNote:22; HeldRequests:219; RequestsOverview:169,170 | `Notice` default | replaced |
| TEXT_ERROR | 16 inline errors: ActivityLog:250, AllowRequestsTable:111, AllowStyleSwitch:26, BatchAllowBar:102, CandidaciesTable:117, CompactLifetime:48, ConfirmSignModal:150, DenyForm:80, ExpiredNotices:75, FinalCodeDisplay:52, InlineAllow:137, InlineAllowForm:113, LifetimePicker:40, PassphraseSigner:158, RequestsOverview:171, SaferModeSwitch:21 | `Notice` danger (role alert) | replaced |
| MODAL_BACKDROP, MODAL_PANEL, MODAL_PANEL_WITH_ASIDE | ConfirmSignModal:159-160 (every signing dialog) | `Dialog` + `DialogFooter` + `FieldReadOnly` (details) + `Notice` | replaced (DialogForm and ConfirmDialog cannot host the uncontrolled passphrase and its footer) |
| OUTCOME_* | ActivityLog:75 result; AllowedEditDialog:230 widens; HeldRequests:273 reachability; HeldStatusRow:30,31,34,39 chips | `Badge` subtle | replaced |
| EXIT_OK/FAIL/NONE | ActivityLog:76,293 exit code | `Badge` subtle | replaced |
| HELD_ITEM | HeldRequests:257 card | `Card` padding sm + `VerticalStack` | replaced |
| HELD_COUNTDOWN(_URGENT) | HeldRequests:278 | `Badge` warning/danger | replaced |
| PROGRESS_CARD_*, PROGRESS_SLIM_SUCCESS | RequestProgressCard:54 | `Card`; tone in a `Badge`; cause and warning in `Notice` | replaced (no coloured card, no slim row: the collapsed card only hides the stepper) |
| STEPPER_SEGMENT, SEGMENT_* | AllowProgress:16,34 | `Progress` + one `Badge` per step | replaced (the state words are the `valueLabel` of the Progress, dsl-ui 413) |
| STEP_* | AllowProgress:17; AllowProgressDetails:12; RequestProgressCard:29,30 | `Badge` (state word) | replaced |
| TABLE_HEAD_ROW, TABLE_BODY_ROW, TABLE_ROW_MIDDLE | ActivityLog:273,281; AllowRequestsTable:124,136 | `DataTable` | replaced (no sticky header, no per-row testid) |
| POPOVER_SURFACE | InfoTip:25 | `IconButton` with `tooltip` (Tooltip card) | replaced (card is dsl-ui's dark one) |
| TEXT_MUTED_SM, block messages | loading, empty, counts, notes: ActivityLog:260,265,268; AllowedList:133,177; BatchAllowBar:99; ConfirmSignModal:129; AllowedEntryDetails:14-17; ExpiredNotices:74,87; FinalCodeDisplay:55; InlineAllow:129,132; LifetimePicker:41; RequestsOverview:173,189,204; UnlockedKeyBar:98; AllowedMachineBlock:116; HeldAnswer:106 | `Notice` default (HeldAnswer:106: danger) | replaced |
| TEXT_MUTED, TEXT_MUTED_SM (inline) | ActivityLog page count; AllowedMachineBlock; DeliveryList; AllowProgressDetails detail | `Text` tone muted (dsl-ui 413) | replaced; a muted paragraph that wraps other nodes (MachineName) keeps the classes `text-xs text-muted` on its element, not a token |
| MONO_STYLE, MONO_FONT_STACK | FinalCodeDisplay, SecurityCodeCompare (code, size and letter spacing), DeliveryList (pre block), HeldRequests and ExpiredNotices (command) | `Text` mono covers inline names, commands and shells (MachineName, tables, cards: replaced) | remains only for large or spaced monospace: `Text` has no size above sm, weight or letter spacing; `standardOnly.test.ts` closes the file list |
| COMMAND_TEXT | AllowedMachineBlock; AllowedEntryDetails | `Text` mono size sm inside a `break-all` span | replaced |
| HELD_COMMAND | HeldRequests:267; ExpiredNotices:86 | none (`Text` has no size lg or weight) | remains: ask dsl-owner (large monospace text) |

Gaps of the standard `Dialog` closed by dsl-ui 413: inner scroll inside the viewport, `titleContent` (machine names in titles; not adopted yet), `ButtonAction autoFocus` (Cancel is the default focus, the focus effect is gone; the Dialog applies it on the next animation frame, so test-setup runs frames as microtasks), `FieldReadOnly` without `ToastProvider` (the `useToast` mock of test-setup is gone). `Progress valueLabel` carries the step words (aria-valuetext) instead of badge titles.

## UX review fixes (2026-11-28, dsl-ui 413)

- Long statuses never break mid-word: the Candidacies Status and Machines Reachable cells show a headline (`lib/statusHeadline.ts`: cut at the first ": " or " ("), `nowrap`; the whole sentence is the first line of the row expansion.
- A failed source load is told by what it is: see "A failed source: three cases" below (supersedes the single danger `Notice` with a command).
- Timeline of an approved candidacy: "Documents distributed" and "Security code compared" are `unrecorded` ("Not recorded by this page"), not "To do"; the note says "posted 9 min ago" (the age of the candidacy), distinct from "approved 4 min ago" of the kept codes.
- Candidacies: the subtitle is one sentence; the empty state names the next step (run `machine join` on the new machine) and draws no timeline (it appears with the candidacy it follows).
- Tables at 1024 px: Candidacies Status wraps (name, age and buttons never wrap, timeline column 208 px); Machines keeps Name, Role, Aliases, Reachable and the action, "Receives notices" and "Notice list held" are in the row details. Real-browser check needed (jsdom has no layout).
- Result view: commands in backticks are monospace (`Text inlineCode`, `CommandNotice`: prose in the Notice, sentences with a command under it), never literal backticks; the retry command is said once (headline); machine rows omit a bare "nothing to do" and a command the headline already gave; the timeline says "the result says what to run".
- While documents are not delivered (`partial` / `failed`) the compare instruction is replaced by one line saying the comparison waits; the code stays readable; the timeline step stays to do.
- Wrong passphrase: "Nothing was signed. Retype the passphrase. Detail: <core message>", focus back in the field; the dialog is reopened (key) when it turns into the result view so the focus lands on Close.
- Security code: grid of five columns (never wraps 20 + 5). Empty Candidacies state: padded block, one line, command in monospace.
- Machines alone on the network: card "No other machine yet. Run `machine join` on the new machine, ..." (`nextStep`); the subtitle is one sentence and no text names the daemon.
- Machines: the "presence not shown yet" note is a muted small `Text` under the title, not a Card; its sentence has no markup.

## UX review 4 fixes (2026-11-28)

- Actions never leave the view: Machines name and aliases, Candidacies name are one line cut at a fixed width (`CellText`: `truncate max-w-*`, the whole text is the tooltip and the first lines of the row expansion); Reachable and Status are the columns that give way (column `wrap: 'words'` of dsl-ui 419: break between words, never in a word). Checked at 1024 px in a real browser with 60-85 character names: no horizontal scroll, buttons inside the viewport. The timeline column is `w-44` below 1280 px.
- Focus: a dialog opened from a row gives the focus back to its button (found again by accessible name), or to the list when the row is gone after a reload (`useFocusReturn`; the Dialog of dsl-ui cannot do it for dialogs mounted on open).
- Commands in prose wrap at spaces (`break-words`, not `break-all`).
- Status of a candidacy with a problem says why (`Cannot be approved: expired`, `lib/problemHeadline.ts`). An expired candidacy has NO Reject: the relay drops it and answers 404 to a decision on it (poc-node `store.js` `getCandidacy` purges, `decideCandidacy` refuses), so there is nothing to dismiss; the row expansion says so.
- The retry command is said once, folded under "Run it in a terminal instead" with Copy; headlines and the raw report no longer carry it. "Retry delivery" is the first action of a partial or failed result (see "Result and progress UX"); for an approval whose first delivery never reached the daemon (`failed`) the page re-posts the same signed documents, it still holds them.
- The relay console address of the login panel is a link (`target=_blank`, `rel=noopener noreferrer`), only for http(s): any other scheme stays text.
- The alert of the signing dialog has a reserved slot (`min-h-16`), so the buttons do not jump when it appears.

## A failed source: three cases (2026-11-28)

A failing source is not always our bug and the page offers an action before it asks for a terminal. `machine:SourceFailureNotice` (`lib/loadFailure.ts` decides) is used by every page: Candidacies and Machines (tables), Requests (`RequestsOverview`, sources `requests` and `machines`), Allowed (`AllowedList`), Activity (`ActivityLog`, which reads its route itself). Each page YAML passes `sourceErrors: $ctx.$sourceErrors`: a page that reads it gets no generic shell toast (app-core e2b6528). `viewSourceErrors.test.ts` fails when a view is not listed, a source is not read, or its route differs from `SOURCE_ROUTES`.

`$sourceErrors` carries only `{ message, status }`, not the `kind` of the backend body, so the page reads the words of the backend; `backend/failureKinds.test.ts` produces every failure with the real routes and fails when a message is reworded.

| Case | Recognised by | Page shows | Actions |
|---|---|---|---|
| 1 Internal error | HTTP 500, 404, 405, 422, or a daemon command failure (502 "the daemon ...") | "Internal error: <what> could not be loaded because of a bug ... (HTTP n)", danger | Retry, Copy details (cause, source, route, status, time); no command |
| 2 Not configured | `holds no admin relay token` | "To see <what>, this machine needs an admin relay token. It has none yet.", info, not an alert | Log in to the relay (below), Retry; the command is folded in Details with Copy command |
| 2b Setup by hand | damaged or refused admin token file, relay URL refused, machine without identity | "Setup needed: <cause>.", info | Copy command (`machine admin login --force`, `machine setup <relay>`), Retry |
| 3 External | message starts "the relay ..." | "Could not load <what>: <cause>. <short fix>", danger, never a command | Retry |
| Daemon down / older | daemon not running, token refused, "older than this module" | warning sentence | Retry, Copy command (`machine daemon`, `machine stop` + `machine daemon`, `machine cli update`) |
| Anything else (no status, HTTP 400) | none | "Could not load <what>: <cause>." | Retry, Copy details |

Retry calls `$refresh()` (`@ctxDefault`), then says "Checked again at hh:mm:ss, still failing." A refresh that throws is shown. Without `onRefresh` there is no button and the page says to reload.

### Log in to the relay from the page (case 2)

Feasible and built. The daemon runs the same console login as `machine admin login` (`adminLoginByConsole`, new `onStarted` callback) in the background: daemon commands `adminLoginStart`, `adminLoginStatus`, `adminLoginCancel` (`machine-cli/adminLoginFromPage.ts`, one service per daemon, state in memory). Routes: `POST /admin-login` and `POST /admin-login/cancel` (sensitive, module header, no body forwarded), `GET /admin-login` (plain read, polled every 3 s). The page shows the code to compare, the relay page and the console hint; the admin still confirms in the relay console (T-37); on `approved` the page calls `$refresh()` once. A page reloaded mid-wait adopts the waiting login.

- Never replaces a token: `already-configured` (409) and `token-file-invalid` (409) say to run `machine admin login --force` in a terminal. `no-relay` (409): run `machine setup <relay>`. Relay failure: 502 `relay-error`.
- Answers carry the code and the page, never the token or the device code. Nothing is stored before the relay delivers; Cancel stores nothing.
- Threat model: T-74.

### Start the daemon (daemon down)

A daemon that is not running or not answering shows "Start the daemon" in the notice (not for "refused the token": that daemon runs). `POST /daemon/start {"mode"}`: sensitive, module header, mode required, one start at a time (decision 181, T-139). The app-core PIN is checked by app-core from its own folder (`app-core/packages/server/src/auth/guard.ts` `refuseUnlessElevated`, called at `server.ts:209`), so it works with the daemon down.

- `orch`: `orch restart-job machine --json` (never `trigger`: it skips the liveness check and starts a second instance), then waits up to 10 s.
- `direct`: offered only after an `orch` start failed (not installed, or it refused: orch's own text is shown), and only on press. Runs the global CLI by name, `machine daemon` (plus `--config-dir <dir>` when the module's folder is not the default), detached, hidden, stdio ignored. On Windows it goes through `cmd.exe /d /c machine ...` (the shim is a .cmd). No file is written. `machine` missing from the PATH of the module: the error names that PATH and the install command.
- Success: the port file names a live pid that answers and is not the stale one read before the spawn. The spawned pid is never compared (the Windows shim starts the daemon as a child).
- No automatic fallback from one mode to the other. A live pid in the port file does not refuse a start (a reused pid, e.g. csrss.exe); only an answering daemon does (409).

Real run (isolated temp config dir, `machine` shim first on the PATH adding `--peer-port 0` because the user's daemon holds the default peer port): stale port file gave 200 with a new live daemon in 0.5 s, a second start gave 409 already-running, `machine` off the PATH gave 409 naming the PATH. NOT verified: a real orch (`restart-job` would restart the user's job), Linux and macOS, the console window on a desktop session (a hidden PseudoConsoleWindow with an empty rectangle was observed), the pages in a browser (no screenshot, no `check:layout`).

### Scenarios

`relay-error-503` is the not-configured state with a working login (the mock admin confirms after 8 s, then the list loads: `commons/adminLoginMock.ts`); `relay-unreachable-502` shows case 3; `internal-error-500` (new) shows case 1. Requests has scenarios (`requests-*`, see the Pages table) checked by `check:layout`. GAP (not built): Allowed has none (it shows the real daemon data with `--with-real`).

### Not verifiable without a real browser and relay

Layout of the notice and the login card at 1024 px; the PIN dialog on Start; the real relay console confirmation; that the shell raises no toast on a failed Retry (`$refresh` reports "a failure is always reported" unless `shouldNotifyLoadFailure` is false, which holds only with app-core >= e2b6528). The code is shown in `Text mono` (no larger standard size).

## UX review 5 fixes (2026-11-28, dsl-ui 413)

- Details folded by default in every delivery result, also on `partial` / `failed` (superseded by UX review 7: "Show details" only with an attention line). Coherence: with a Retry delivery button the raw report says "Retry delivery (or, only if Retry delivery says nothing is kept, the terminal command ...)", and the folded terminal section opens with "Only when Retry delivery says the daemon holds nothing to send again". Without the button the terminal command is the way, as before.
- `machine admin rename <new> <new>` (same name twice) is the CLI's own "send again" form (`retryRename`, machine-cli `adminRename.ts`); the daemon and the mock build it from the installed name, the page adds one clause (`RETRY_SAME_NAME_NOTE`) next to it.
- No mid-word breaks: the standard prop does it (dsl-ui 419). The Details of Rename, Aliases, Revoke and Approve are `FieldReadOnly mono wrap="words"`; the Activity command, the Candidacies status and the Machines reachable columns are `wrap: 'words'` (the default `anywhere` is `break-all`, for identifiers). The earlier workarounds (`WrapText`, `DetailRows`, `break-normal`) are gone and `lib/standardOnly.test.ts` keeps them out. `CellText` stays: a fixed cap (`max-w-32` / `max-w-40`) with an ellipsis and the whole text as tooltip, which the `truncate` column prop (`max-w-xs`) does not give. The dialogs of the signing confirmation (`ConfirmSignModal` `details`: Allow, Allowed edit, Requests overview) still use the default `anywhere` (commands and uuids): not changed, to decide.
- Rename dialog: focus on New name; (the line "Will be renamed" became "Will be saved as" in UX review 7); the 32-character cap is said, not applied silently; an empty name and an empty passphrase are told together (`ConfirmSignModal.checkBeforeSigning`); the button is "Sign and rename". Close after a success puts the focus on the renamed row's button (`useFocusReturn.leave(label, laterLabel)`), on the list until the reload.
- Aliases dialog: only the refusals of the alias being set are told; buttons "Save alias" / "Sign and remove" (UX review 7; no "N of 64" counter, the limit is said when reached); the field is cleared after an add; conflict and intro texts stay under the 140 characters after which the Notice of dsl-ui offers a "Show more" that may hide nothing (dsl-ui limit: it counts characters, not lines).
- Messages of the core that end in `(33333333)` or `machine 33333333` name the machine instead (`lib/machineIds.ts`; a prefix several machines share stays untouched unless the quoted name or the context says which). `machine alias remove` or `machine alias rm` (old wording) is never shown: network aliases are removed with `machine admin alias rm`.
- Machines: (the Aliases cell shows every alias plain: local aliases were removed, 2026-11-29) the subtitle says Revoke, Rename and Aliases sign here; this machine's row has Rename and Aliases and no Revoke (the muted explanation line was removed with decision 120).
- Rename dialog for this machine (decision 120): the first help line says "Renames <name>, this machine." and a second line says "This also renews the trust of this machine on every peer, with no expiry (until you revoke it), whatever each peer held before." (decision 130); same name field, live "Will be saved as", passphrase and one primary button, same outcome dialog. Checked in a real headless browser at 1280 and 1024 px on the mock scenarios `rename-self-delivered` and `two-trusted-peers` (`.claude/scratch/renameself-ux/`); not checked against the real daemon, relay or peers.
- Not ours: the primary button contrast (4.44:1) comes from the app-core accent (`--color-primary-solid`, dsl-ui `theme.css`), the module sets no accent; the shell toast belongs to app-core.

## UX review 6 fixes (2026-11-29)

- Machines table at 1024 px: every cell is one cut line (`CellText`): name (`max-w-32`), the FIRST alias (`max-w-24`) plus `+N` for the others (`lib/aliasesSummary.ts`), the Reachable headline (`max-w-40`, no wrap). The whole text is the tooltip and a line of the row details. Actions stay reachable with several 60-character aliases.
- The two help lines under the title are one `VerticalStack` (side by side they ran together).
- One label pattern for every dialog that signs: "Sign and <verb>" (allow, approve, revoke, rename, add, remove, delete, change lifetime, load). `ConfirmSignModal` takes `confirmVariant`; Revoke uses `danger`.
- Retry delivery help is two sentences beside the button; the folded terminal section no longer repeats the condition. A delivery line drops the reason when the badge already says it ("Waiting in the relay inbox").
- Login wait: Cancel only, no Retry, until the wait ends or fails.
- A uuid bound to the relay placeholder "(revoked token)" reads "a revoked token", not a quoted label. Reject dialog sentence has room above the footer divider.
- Fixture machines have distinct short ids (`11111111-...`, `22222222-...`, `33333333-...`); seeds regenerated with `WRITE_SEEDS=1`.

## Inline approval (2026-12-05, user screenshot 121)

The Approve flow is no longer a modal: a dialog over the Candidacies page hid the timeline that follows the approval.

- `ApproveCandidacyPanel` is a named region (`Approval of <name>`) under the table, not in the row expansion: the row leaves the pending list once approved and the result (code, retry) must outlive it. No overlay, no focus trap, no scroll lock; the passphrase field takes the focus, the region takes it when the result replaces the form.
- Phases: checking, passphrase, one busy line (`Signing...` / `Sending the documents...`), result (`OutcomeView`, the frame-less content of `OutcomeDialog`: sentence, machines needing attention, Retry delivery, Copy command, Details). The timeline of the page carries the same phases (`onProgress`).
- The panel stays after success until Close; Close refreshes the list. One approval at a time: while one signs, sends or retries, Approve on another row, or Reject on the same one, is refused with a message naming both machines. Approve on a just-approved row says so.
- Reject uses the same pattern (`RejectCandidacyConfirm`, region under the table, no dialog).
- The validity sentence comes from `validitySentence` in `approveFlow.ts` (input: `VALID_FOR_DAYS`).

## UX review 7 (2026-11-29): one skeleton for Approve, Revoke, Rename, Aliases

Checked in a real browser (headless, dark theme) at 1280 and 1024 px on every scenario of these dialogs; screenshots in `.claude/scratch/approve-ux/` (scratch, not committed). Not shown by any scenario, so covered by unit tests only: a delivery refused by the peer (the `refused` cause line), the "Signing..." line (the signature takes under a second on a desktop; `approve-slow-sign` shows "Sending the documents...").

- **Form**: title, ONE help sentence, the fields, the passphrase from the start, footer [Cancel] [Sign and <verb>]. One click signs; no intermediate step, no counters, no Details fold unless it holds something shown nowhere else. While signing the form is replaced by ONE status line with a `Spinner` ("Signing...", then "Sending the documents..."); the body keeps the height of the form so the footer buttons do not move; the confirm button keeps its label (disabled).
- **One timeline, on the page; the result stays in the same dialog.** Retry, the codes answer and the kept-code problem live in the dialog state, and a second popup would orphan them.
- **One coloured element per outcome**: none when everything is delivered or only waits in the inbox because the direct connection failed; one warning `Notice` when some machine needs attention; one danger `Notice` when nothing was delivered or the daemon could not be asked. No badges.
- **Attention-only list**: one line "<machine>: <what happened>. <fix>" for the machines that need attention; delivered machines are counted in the sentence ("All 2 machines took the documents"), machines waiting in the inbox are named in it. A terminal command appears only when no page action exists. Footer: [Close] and, when a retry exists, the primary [Retry delivery] (no passphrase).
- **Show details** (the raw report) only when the list has an attention line (it holds the causes), never in a delivered result.
- **Refused is not waiting.** A peer that ANSWERED with a refusal (`refused`, `peer-too-old`, `unexpected-answer`) has its document in the relay inbox as a fallback but will not install it: worded "refused the documents (<cause>)". `deliveryMachines.ts` returns a printable `cause` (one line, 200 characters at most) for refused, peer-too-old, unexpected-answer and not-stored; the page shows it on the line of that machine. Those machines keep their documents in the daemon memory (`deliveryRetry.ts`), so **Retry delivery** is offered for them too (`canRetryFromPage`), without passphrase: once the machine is updated the same documents go straight to it. Not done: a Machines-page action that sends the aliases list or the revocation lists to ONE machine when the daemon holds nothing (needs new browser builders and a passphrase dialog; today `machine admin alias send` / `machine admin distribute <m>`, both ask the passphrase because the documents are sealed to the target).
- **Offline wording.** "offline" comes from `inboxAfterDirect` (`unreachable` / `no-answer`: the DIRECT connection failed or got no ack at that moment); presence is never consulted, so it can be wrong. The page says "no direct connection when sent" and "installs at its next check", never "offline" or "when it is back".
- **Validity wording**: Approve says "Enrolls <name> until you revoke it: ..." (decision 130, see "Behaviour to know").
- **Field rule**: Rename and Aliases say the rule under the field (lowercase letters, digits and hyphens, at most 32 characters; capitals lowercased, accents dropped, any other character a hyphen) and, once something is typed, the plain line "Will be saved as: <normalised>" (with `(you typed "<typed>")` when it differs; "My Mac_M2!" gives `my-mac-m2`). The confirm button names the result ("Sign and rename to my-mac-m2"); a name that normalises to nothing, to the current name or is refused by the core is told under the field (starting with a capital) and disables the button; nothing typed keeps it enabled and the click says "Type the new name first".
- **Aliases dialog**: title "Aliases of <machine>", read-only target, existing aliases as a plain list with a "Remove" each (own confirmation dialog with the passphrase, button "Sign and remove"), one alias field, "Save alias" enabled when the alias is valid and new, Close only after a result. Machines column: every alias is a network alias, shown plain (no marker).
- **Footer line**: the footer of `ConfirmSignModal` is the Dialog's own bar (`actions`, the submit button tied to the form by `ButtonAction form`), so the divider is the themed `border-border`. Measured: dark theme `border-top-color` rgb(51, 65, 85) (= `--color-border` #334155) for both the form and `OutcomeDialog`; before, the bare `DialogFooter` border was rgb(229, 231, 235), a white line. Enter in the passphrase field signs in the browser (checked); jsdom's implicit submission ignores a button outside the form, so the unit test checks the association instead.
- Feedback for dsl-ui: `DialogFooter` has `border-t` without a border colour (white on the dark theme); `Collapsible` puts the chevron at the far right of a full-width row, barely recognisable as a trigger.
- Still seen: the alert slot (`min-h-16`) leaves blank space between the passphrase hint and the footer in a form; the security-code line of the timeline breaks "mac-m2" at its hyphen in the 208 px column.

## Admin key chip in the breadcrumb row (2026-11-29)

- **Cause of the old look**: the shell (app-core) hides the leaf crumb while the header-actions slot is filled and gives the slot the row (`flex-1`). The chip alone took the page name's place, left-aligned.
- **Fix**: every view writes `PageHeader` with `placement: trail` (the name moves into the slot as the h1, no subtitle) then one `machine:AdminKeyChip`; the chip is `ml-auto shrink-0`, so it ends the row at the right. The old subtitle is a muted `Text` (in a `VerticalStack`: `Text` is inline) under the row, because a subtitle in the trail truncated the name ("Machin...") at 1280 px.
- **Once per page**: only the first mounted chip draws; `AllowedList` and `RequestsOverview` no longer write one. Locked key: nothing.
- **Menu (chosen 2026-12-06, ex variant A "quick menu")**: the trigger opens one standard `ContextMenu`: "Unlocked until HH:MM", Extend by 5 min, "Keep unlocked for" with 1 min .. 1 h and a check on the current one, Lock now (danger). "Ask every time" is NOT in this menu (removed 2026-12-06 on request); it stays in the "Keep unlocked for" select of the Allow dialog, the inline form and the confirm modal. One click applies and closes; Escape closes and returns the focus; a polite live region says what was applied. Variants B-E deleted.
- **Semantics (decision 92 amended)**: a duration applies to the held key from now. "Ask every time" (chosen in the select of the other surfaces) NEVER locks the held key: it keeps its own expiry (a signature no longer pushes it; Extend and a new duration still do) and applies from the next unlock. "Lock now" is the only immediate lock. No separate Lock icon beside the trigger.
- **Hover and focus**: every item and trigger must react to pointer and keyboard. The `ContextMenu` of dsl-ui writes `hover:bg-surface-subtle focus:bg-surface-subtle` and the dsl-ui palette has no `surface-subtle` colour, so no menu item reacted (to report to dsl-owner). Now `menuFeedback.test.ts` checks the installed dsl-ui `styles.css` has a rule for each hover/focus class of the ContextMenu.
- **Trigger** (chosen 2026-12-06, the A/B test `keychip-trigger` and triggers 1-7 are deleted): the filled chip "Unlocked ~5 min" with a chevron, ONE button named "Admin key menu, locks in <exact time>" (the name is refreshed on focus and pointer enter). **Time** (chosen 2026-12-06, the A/B test `keychip-time` and its variants A, B, D, E are deleted): whole minutes in steps of 5, rounded DOWN so the label never says more than the truth: from 5 min "~55 min", "~10 min", "~5 min" (an hour: "~60 min"), under 5 min "< 5 min", under 1 min "< 1 min" with the warning icon and the text on a surface pill (warning colour alone is orange on orange on the filled chip). The chip is drawn again at the step boundaries only (the next multiple of 5 min, the 1 min mark), never per second; the accessible name keeps the EXACT time, read on focus and pointer enter. The time has no font of its own (no monospace: it sat lower and larger than the word "Unlocked"): same face, size and line height as the label, tabular figures, one flex row on a shared baseline, a width reserved for every text. 
- **Feedback for dsl-owner**: `Popover` has no accessible name for its `role=dialog` (title prop or `aria-label` needed); `PageHeader placement=trail` with a long subtitle truncates the title before the subtitle (the title should keep its width).
- **Verification**: real browser (agent-browser, 1280 and 1024 px, `.claude/scratch/keychip-ux/`) on the five pages. The key was held by a temporary dev hook (removed): only Allow keeps the key and no scenario covers it.

## Allow dialog: small (decision 124, 2026-11-29)

User complaint: the Allow dialog of a plain `ls` held five boxed fields, three grey notices, a duplicate lifetime, an orange warning and a "No passphrase needed" box.

- Shape: title `Allow <command> on <machine>?` (command in monospace, cut at 40 characters, the whole one as tooltip); one muted line `Asked by <peer> (<count>), shell <shell>.`; ONE select `How long?`; ONE plain sentence `Every trusted peer may then run exactly this command on <machine> <until you remove it | once (...) | N times | until <time>>.`; passphrase only while the key is locked; Cancel and `Sign and allow`.
- A command longer than 40 characters is also shown once, whole, in a bounded (`max-h-32`, scrolling) monospace block under the title.
- One folded `Details` (closed): machine, shell, policy version `a -> b`, command count, peers with their own list, delivery, notice-list sentence, renewal old/new limits, the `Keep unlocked for` select.
- Colour only for an error (the existing danger notice, placed in the flow, no reserved gap). A caller ask (it exists only when a caller asked) is plain text in ONE paragraph with its risk warning (`Warning: <risk> was asked by the caller, not decided by you. Check it before you sign.`), no box; the held card keeps its notice in its Details.
- Unlocked key: no bar, no box; the chip of the page header shows the countdown and Lock. The table dialog still opens; held cards in dialog style sign at once.
- Button label stays `Sign and allow` (one pattern for every signing dialog; other tests depend on it).
- Built as the compact mode of `ConfirmSignModal` (`summary`, `consequence`, `folded`, `titleContent`); other dialogs are unchanged.
- Inline form and batch bar (`InlineAllowForm`, `BatchAllowBar`) follow the same design: `How long?` select, the consequence sentence in plain text (`Every trusted peer may then run exactly these commands on <machines> <until>.`, no `Widens rights` box), `Keep unlocked for` in a closed `Details`, passphrase, `Cancel`, `Sign and allow`. The card form (lifetime fixed by the row select) has no sentence (the card's Details says it) and keeps `Keep unlocked for` beside the passphrase. There is no batch dialog.
- Checked: `AllowDialog.test.tsx`; real browser (dev server, scenario `requests-two-peers`, 1280 and 1024 px); long command checked in scenario `requests-long-command` (own seed file `machinesRequestsLongSeed.ts`): dialog, card form and batch bar of 3, 1280 and 1024 px, screenshots in `.claude/scratch/allowinline-ux/`. Not checked in a browser: a caller ask (no scenario row has one; `HeldRequests.test.tsx`).

## Failed actions are audited (decision 125, 2026-12-01)

- Every dialog and card that signs (Allow, Allow edit, batch, Revoke, Rename, Aliases, Approve, retry) reports a failure to `POST /admin-action-failed` from the central flow code (`adminFailure.ts`: once per error, PIN cancel not reported, stage inferred from the call that failed).
- The dialog keeps the error in colour and adds ONE muted line `This failure is recorded in the audit log of this machine ...` (`AuditNoteLine`, test id `audit-note`); when the report fails: warning `Could not be recorded in the audit log: <cause>`.
- Not reported: form pre-checks before any signing (empty passphrase, invalid lifetime), batch `unchanged` outcomes, retry failure notes (recorded, not displayed).
- Checked: `adminFailure.test.ts`, the flow tests, and the scenario `requests-bad-placeholder` in a real browser (screenshots in `.claude/scratch/auditfail-ux/`).

## Requests page: ONE table (ex variant B, 2026-12-11; layout A deleted 2026-12-19, plan `.claude/plans/2026-12-11_requests-page-simplification.md`)

Layout A (cards, a table per machine) and the A/B test `requests-layout` were DELETED on 2026-12-19 (the user kept only B): B is the only layout, with no switcher entry; `HeldRequests`, `AllowRequestsTable`, `AllowSets`, `AllowDialog`, the Allow style switch and their tests are gone (the row types live in `components/requestRows.ts`). Older sections of this file that name the A cards, the dialog or the progress card describe code that no longer exists. Everything here is B.

Built:
- Chrome: title with a 12-word InfoTip, no intro paragraph, no steady "Updated" line (the time is in the Refresh tooltip), Safer mode tooltip 12 words, empty text "Nothing is waiting.".
- State filter: the table opens on **Waiting now**; refused requests are history behind the **Refused** chip (the caller must ask properly and wait), `All` shows both (`initialState`, default waiting). The empty text says how many refused rows sit behind the chip.
- Allow acts at once from the row icon, no dialog. The lifetime is the **Allow for** select in the table header (the options of the batch bar, default Once), kept in this browser (`machine:requests:allowLifetime`, never silent when the storage fails). In Safer mode a flagged lifetime (permanent, 30 days, the caller's ask) needs a second click, "Confirm allow", while the key is unlocked. Locked key: the compact passphrase form (or the extension Sign button).
- Rows: at most 2 inline badges (read-only, stdin, renewal, Caller asks, Reported); "x2" only when repeated; reachability badge only when not direct; tooltips at most 12 words; the Type badge of a Batch (set) row is primary. A third badge is not drawn when 3 apply (the caller ask is in the expansion).
- Every row opens with the standard dsl-ui DataTable expansion holding a KeyValueList (shell, asked at, times, reachability, read-only, stdin, renewal, caller ask, report, "Widens rights ... byte for byte"). Set rows: the open row only reads and ticks (entries, alias rows, hint badge, Why InfoTip); no button there (see "Set actions" below).
- Failures: ONE plain line with Retry ("mac-m2 is unreachable: its requests are not shown."); addresses, ports, flags and commands only in a Details fold (`DetailedNotice`, `peerFailureWording`); the same cause merges the machine names. Wait line: "Reading a and b...", only while loading or slow.
- Remote pull (`useRemoteRequests`): each machine's answer is merged into the list as soon as it comes (last answer kept per machine; rows count down from that machine's own time), the slowest does not hold the others. `pulling` is the person's wait only: Refresh keeps its label and size (dsl-ui loading style, disabled) for the person's pull (rule: a button in loading state never changes its text or size); the Machines chips of the machines being read (asked, not answered or failed) swap their icon for the loading one, same size and name, nothing moves (offline and skipped machines keep their chip; a timer pull shows it after 1 s, a person's Refresh at once); the timer's pulls never disable it, and Refresh may start while one runs. A machine whose reachability is `not-direct` is not dialled by the timer more than every 2 min (line "x is offline, not asked automatically: Refresh tries it."); Refresh always asks it. Each machine has a 60 s deadline (failure with cause and fix). The timer never opens the app-core PIN dialog: until an answer of the backend proved the PIN was given in this page it holds back and the page shows "PIN needed" with an "Enter PIN" button. Limit: a token that expires later is not detectable (the shell exposes no probe), so a later tick may still open the dialog.
- Expired and Recent activity are closed folds, shown only when non-empty: "Expired (N)" with one 10-word tip and a Dismiss per row; "Recent activity (N)" with the 5 newest rows, no Kind column (it stays on Activity), the link "All in Activity", sentences cut to 10 words (full text in the tooltip). Clear history and Show cleared (below) work on this fold.
- One-line **Signer extension** state on Requests, Candidacies, Allowed and Machines: label, badge (Checking, Not installed, Not answering, Installed not paired, Paired, Outdated), the "Sign with the extension" switch, folded "Install the extension" steps; with an outdated extension (its version differs from the one the module expects, browser-signer-extension.md 17.6) the fold is "Update" with the rebuild command.

Not built:
- WP6 is built in variant B (2026-12-11): a successful Allow is a host toast of at most 8 words and the row leaves; progress is a Badge in the row State cell; an offline or failed delivery keeps the row with State "Not delivered" (or "Not signed", "Not released", "Not confirmed"), one plain line, Retry delivery, Dismiss and a Details fold (cause, policy version, `machine allowed <name>`). Layout A still uses the progress card, the banner and the offline card (the progress card section above applies to it). Not built: set rows keep their own result lines, Deny banners unchanged, a failed Allow of a refused row still shows the old red line above the table, a batch Allow gives one toast per row.
- #378 (2026-12-20): the Requests table lists only what needs a decision or an action (waiting, refused, sets, and an Allow that failed or was not delivered). A SUCCEEDED Allow is never a row: before, an Allow that left a line (notice recipients not sent, "Also removed N expired entries from the policy") kept its row as "Allowed" with Dismiss, so two held requests of one command allowed together showed two identical rows (rows are per request id). Now the row leaves and the line is ONE notice above the table (warning first; the entries removed in its Details; the same text twice shows once; replaced by the next result). Notices of the daemon (`noticeRowCount`, menu count) are held or refused only, never allowed: the filters and the count were already consistent. Not built: the "Also removed" line is NOT on the Activity or Allowed page (the pruning is not an audit event and the Allowed page lists the current policy only: it would need a new audit event in machine-core), so it lasts until the next result or a reload; no Dismiss on that notice.
- Shell of a command (2026-12-20, user pick among 5 A/B variants): drawn by the one component `ShellMark` as a dim monospace prompt, `sh $`, before the command (set entry rows, expired notices). The other variants (badge, coloured pill, small caps, icon) and the A/B test were deleted.
- Set actions (2026-12-20, D-set-actions-in-bar): Allow and Deny of a set are ONLY the row icons (Allow check, Deny x) and the batch bar. The ticks of every set live in the table (`useSetTicks`), kept while the row is folded; the row Allow is enabled only while an entry or alias is ticked. Row Allow = bar Allow with this row alone, lifetime of the "Allow for" dropdown; one sign-many dialog (or the extension window), one policy per machine. After the signature the row shows "Allowing" and one info line above the table says it is waiting for the machine; the end replaces it by the result line. A set the machine refused stays (ticks and Allow kept), only delivered sets leave. Removed: in-row form, "Deny set", "Confirm allow", the lifetime select, the "Caller's hints / Same for all" mode, the Review action. LOST: the caller's lifetime hints are no longer applied (shown as badges only; one lifetime for all, from the bar); safer-mode second click on a flagged hint (the dialog is the confirmation). Not built: a "Caller's hints" bar option (needs a per-entry lifetime in `planBatch`).
- Already allowed is not a request (2026-12-20, same rule as #378): an expanded set does not list entries that are already allowed; one line says "N of M entries already allowed, not listed". The listed entries keep their original numbers; an alias used only by hidden entries reads "used by entries 5, 6 (already allowed)". Proposed aliases are ROWS of the same list (D-alias-as-entry-row, same component as an entry: checkbox, `Alias` badge, `<@flow> = text`, `used by ...` line); ticking an entry ticks and locks its alias (tooltip says why), an alias can be ticked alone (signed with no entry, no entry declined), one the policy already defines is not a row (the entry line says `already defined`), one it defines otherwise is a refused row. `machine admin allow-set --aliases <names>` is the CLI twin. The row says "4 of 6 left" instead of "6 commands"; a set with every entry already allowed is not a row (a set whose Allow is running stays until dismissed). `machine requests <peer>` does the same. Kept complete: `machine admin allow-set` (the table read before signing), `batch-allow --status` and its JSON (the caller reads every state). Not built: the Allowed or history page does not name which set entries were already allowed.
- Set detail order (2026-12-20, user): alias rows come BEFORE the entries (an entry never precedes its alias); entry numbers unchanged.
- Alias tag (2026-12-20, A/B `alias-tag`, OPEN until the user picks): an entry that uses `<@name>` carries a non-blue tag (link icon, name in the label, tooltip with the expansion). Variants: 1 badge (orange, with the row badges), 2 inline (orange chip replaces the token; default), 3 lead (purple, before the command), 4 solid (dark, with the row badges), 5 both (magenta mark before + chip inline). Choice in localStorage `ab.alias-tag`; the module draws the standard `AbDock` (bottom centre) while the table has a set, unless the host dock is on (dev). Code: `aliasTagVariant.tsx`, `AliasTag.tsx`, `lib/aliasUse.ts`. Delete the losers and the dock once picked.
- D-set-allow-autosign: the Allow ICON of a set signs at once (no dialog) with the extension route, or the unlocked key (read at the click) unless Safer mode flags the lifetime. A locked key without extension opens the dialog (passphrase). The batch bar with the key unlocked still opens the dialog (not asked).
- WP5: the lifetime InfoTip that carries the "Widens rights" consent text; it is only in the row expansion.
- WP9 (deleting layout A) is done.
- "last seen 5 h ago" on an unreachable peer (no data source on the page); the compact status line (renewal, caller ask, truncation) is only in the open row; a worst-case open row can reach 9-10 lines.
- The history sentences cut to 10 words read awkwardly (`explainHistory` also feeds the CLI, not changed).
- Not seen in a real browser: the open Expired state, the Paired badge and the extension in a real Chrome (jsdom only); `--with-real`.

Checked: `npm run check:layout` (variant B cases at 1280 and 1024 px: expandRow, after-allow, long command, `requests-peer-unreachable`, `requests-peer-too-old`, `requests-history`). `requests-history` measures the page and the main table only: the Recent activity fold is closed, its rows are not measured.

## State of the other machines on the Requests page (the strip, 2026-12-19, only layout since 2026-12-20)

Problem: the wait line ("pc-wfollonier is slow to answer.") flipped fast and said nothing, even for a machine known to be offline; failures were repeated in several lines. The user compared 4 variants (current lines, strip, table, exceptions) and kept the strip on 2026-12-20; the others, their A/B entry (`network-machines`) and the old wait and failure lines (Reading..., slow to answer, one warning line and Retry per failure cause) are DELETED. The strip is the only path, in the app and in the dev server.
Strip: a row "Machines" with one chip per machine (icon, name, sorted by name; offline grey); the dsl-ui tooltip of each chip holds the state, the last seen time and the detail; a machine being read shows a spinning icon in place of its state icon (dsl-ui Badge `loading` + `loadingStyle="spinner"`; no ring, name and size unchanged). Our stylesheet no longer scans dsl-ui (the shell imports its `styles.css`, CLI >= 430). No other line says it: an unreachable, too-old or key-needing machine is told by its chip only (Retry is the Refresh button; Unlock stays on the page when a machine asks for the admin key). Logic is pure in `lib/networkState.ts`: state, hold, age text.

States the data proves (the page has the probe of the daemon, the last pull and the running pull; the relay presence is NOT on the page, `presenceNote`):
- **Offline** = probe `not-direct` (no authenticated direct connection now; NOT "powered off"). Wins over everything: an offline machine is never Reading or Slow. Last seen = `lastSeenAt` of the probe, absent when never seen.
- **Online** = last pull answered, or probe `direct` (seen = load time or check time).
- **Not answering** (labels Unreachable, Needs update, Needs admin key, Read failed from the cause) = the last pull failed for it while it is not known offline; the message is the detail.
- **Reading** / **Slow** = running pull, machine not answered yet, after 1 s / 5 s; never for an offline machine.
- **Not read yet** = nothing known.

Stability: a read under 1 s is never told (the machine keeps its last state); a shown state is kept 3 s before another replaces it (`HOLD_MS`).

Data added: `reachableSeenAt` (epoch s) on the machines of `GET /machines` (the check of a direct machine, the last direct contact of a not-direct one, absent when the daemon does not say). Scenarios: `requests-network-mixed` (4 peers: online, offline 5 h, offline never seen, too old) and `requests-network-online`.

Checked: unit tests (`networkState.test.ts`, `NetworkStrip.test.tsx`, `RequestsOverviewLayout.test.tsx`, `backend.test.ts`). Not checked after the clean-up: the page in a browser, `npm run check:layout` (its measures were taken with the old lines), Slow and Reading on the real page, the 3 s hold in a browser.

## Clear history on the Requests page (D-clear-history, 2026-12-06)

Layout A: the button is next to the title of "History of this machine". Layout B: inside the "Recent activity" fold, Show cleared beside it.

- `Clear history` (next to the title of "History of this machine") is a VIEW filter, never a deletion: the audit log is hash-chained and its archives are never deleted; the Activity page and `machine log` are untouched.
- It stores a marker in the browser `localStorage` (`machine:requests:historyClearedBefore:<machine uuid>`, epoch seconds of the newest row shown, not a secret). Rows at or before it are hidden; newer rows show. Rows carry `at` (epoch seconds) from the route for this.
- Hidden rows: muted `Show cleared (N)` restores them (removes the marker); the empty table says `History cleared: N entries hidden. The audit log is untouched.`
- Never silent: an unreadable or non-numeric marker, or a storage that refuses the write, is a warning line with the consequence and the fix (allow site data); a refused write still hides the rows for this page.
- Not hidden: held, waiting, refused or failed requests, expired notices (they have Dismiss), Allow progress cards (in page memory, they collapse and have Dismiss). Not built: hiding the finished Allow cards on Clear.
- Checked: `RequestsOverview.test.tsx` ("clear history"), `clearedHistory.test.ts`, scenario `requests-history` and `npm run check:layout` (Clear then Show cleared, shots `<name>-cleared-<width>.png`).

## Stdin is visible before the Allow (2026-12-06, user feedback)

User, on a held `queue push ... --stdin`: "I did not even know there was a STDIN in the allow". The declaration is part of what an Allow signs, so every signing surface shows it as a badge, never only in a folded note.

- Badge `Accepts stdin: <format>, up to <size>` (`StdinBadge`, standard `Badge` + `InfoTip`, text from `stdinNotice` in `lib/stdinNotice.ts`). The tip: the command may receive this kind of data on its input, it is part of what you allow, asked by the caller, not decided by you; then the full declaration (`describeInput`).
- Colour: warning; danger and the suffix `(broad)` when the families hold `utf8-text` or `punct`, or the maximum is above 16 KiB (`BROAD_MAX_BYTES`). The tip says which reason applies.
- Surfaces: held card (first chip of the status line, so visible with Details closed and while the passphrase form is open), Allow dialog (body, above the lifetime; the folded sentence stays), pending table (Command cell), batch bar (one `stdin-group` per distinct declaration with its request count, collapsed and opened), held notice rows (they carry `inputDecl` into the card).
- `machine requests` (waiting rows and held notices of other machines): `[warn] <id> [on <machine>]: the Allow accepts stdin, asked by the caller, not decided by you`, then the declaration, before the allow line.
- Scenario `requests-two-peers`: held row `req-self-03` (`queue push remote.probe2 --stdin --cli-foreground`, json, 64 KiB, broad); the Requests count is 4.
- Not built: the Permissions (Allowed) page badges (stdin-input.md D2), a badge on refused (pending) notice rows (they carry no declaration), the stdin in the `machine admin allow` summary (already printed by `inputSummary` when `--stdin` is typed).
- Checked: `StdinBadge.test.tsx`, `stdinNotice.test.ts`, `requestsLayout.test.ts`, `inputCallerDeclared.test.ts`, `requestsMock.test.ts`; `npm run check:layout` at 1280 and 1024 px, plus a real browser look at the card, the batch bar and the dialog (`.claude/scratch/stdin-badge/`).

## Command aliases on the pages (status: built read-only, phase 1; not checked in a real browser)

- Allowed: under an entry that uses an alias, `= <expansion>`; under the table, each alias definition with its number of uses and the pointer to `machine admin cmd-alias`. Read-only: defining or changing an alias is CLI-only (parity: `admin cmd-alias` planned, phase 2 browser editor).
- Requests: the Command cell shows the alias form and, muted under it, `= <expansion>`; the Allow signs the alias form; the signing dialog notes that the entry follows the alias and runs the expansion.
- An alias not defined in the signed policy makes the Allow fail loudly before any key is used.

dsl-ui >= 652 (CLI 421): Join command = `CodeBlock copyPlacement="end"` (Copy after the command, failure told by CodeBlock); Requests table `expansionMode="multiple"`, Allowed/Candidacies/Machines `single`; rows are keyed by `rowKey` (>= 607), so the press guard of #363 (`usePressedRow`) is gone.

## Forks after dsl-ui 652 (CLI 421, 2026-12-20)

`dsl-renderer/component-has-story` (error since 2026-12-19T20:20Z) asks a story next to every fork in `forks/`. Decisions per fork:

| Fork | Decision |
|---|---|
| DomSlot (0 uses), EmptyNote (refused upstream), BlockTitle, CardTitle, TextRun | deleted; `Text heading/size/weight` and `Card` replace them; `PatternText truncate` replaces the TextRun around the command |
| FocusRoot (4 sites) | kept (upstream `FocusRegion` asked), story |
| KeyChipFace | kept: `ChipButton` has no `onFocus`/`onPointerEnter` and no pill for the time, story |
| SecurityCodeCompare | kept: `Text` stops at `lg` and no five-column code, story |
| LabelledStack (~70 sites) | kept: plain block, `p`, `span`, `form`, live region, `hidden`, `onKeyDown`, ref are not in the stacks; `reveal`/`group` props removed (unused); story |

- Stories: `packages/dsl-lib-machine/.storybook` (own Storybook, not run in CI); stories are excluded from `tsconfig`.
- `itemSizes`: used in RequestsControls (`end`) and the Allow card header (`auto`; duration and buttons use stack `reveal` in a `group` card). Positions must not change with conditions: a switch whose index moves is remounted and loses the click (seen in the Safer mode test).
- `itemSizes` cannot do (to ask dsl-owner): ExtensionKeyChip and UnlockedKeyBar push a chip to the end of the shell `HeaderActions` slot (the item has no parent of ours; wanted: an `align="end"` on `HeaderActions`); StdinBadge `noShrink` (four different parents); StatusBadge keeps `live` (no live region on a stack or Badge).
- A `Text truncate tooltip` shows only when the run is cut: the signing sentence of the lifetime keeps a `Tooltip` (`tooltip={false}`).
