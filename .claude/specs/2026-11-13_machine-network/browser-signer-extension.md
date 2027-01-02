# Browser signer extension (idea 2026-12-06, DESIGN ONLY)

Status: nothing built, no decision taken, `_index.md` and `threat-model.md` NOT edited (rows to append are in sections 8 and 9; chosen direction in 1A). Tags: `[V code]` read in this repo today; `[V url]` read on the cited page today; `[spec]` stated by the W3C WebCrypto spec; `[inference]` derived, not tested; `[UNVERIFIED]` not established, test it in the spike.

## 1. Problem (facts of today)

- The passphrase is typed in page JS and `unlockAdminKey(file, passphrase, { extractable: false })` runs in the app-core origin [V code `machine-webcrypto/src/adminKey.ts`, `PassphraseSigner.tsx:96`, `allowFlow.ts:371`].
- The non-extractable CryptoKey sits in a module-level variable of the module bundle (`adminKeyHolder`, decision 92), for 1 / 5 / 15 / 30 / 60 min, wiped on `pagehide` [V code `adminKeyHolder.ts`]. While held, Allow signs with ONE click: anyone who can click the page (an agent driving it, a script of the origin that calls the module) signs a policy without the passphrase.
- Non-extractable only stops reading the bytes. It does not stop USING the key: the code that holds the object can call `sign` [V url MDN CryptoKey: `extractable` only governs `exportKey()` / `wrapKey()`].
- Already accepted: other modules share the origin and capture the passphrase (T-13, T-14, AR-2, decision 19). The admin key file is readable by same-user processes, the passphrase is its only protection (AR-7, `GET /admin-key` is a `SENSITIVE` route, `index.ts:533`).
- The signing surface in the page is wide [V code]: `withAdminKey` / `unlockAdminKey` in `allowFlow.ts` (signAndSubmitAllow, `nextPolicyBodyMany` batch at :541, renewals), `allowedEdit.ts:133`, `approveFlow.ts:199` (candidacy approval + distribution), `revokeFlow.ts:110`, `renameFlow.ts:196`, `aliasesFlow.ts:122`, `remoteRequestsFlow.ts:90` (requests-list, one document per peer, 15 s timer pull), `PassphraseSigner.tsx` (registration). Signature domains in `machine-webcrypto`: `policy/v1`, `registration/v1`, `revocation/v1`, `aliases/v1`, `document/v2`, `notice-recipients/v1`, `requests-list/v1`, plus the raw PRF `pair-secret/v2` (`derivePairSecretFromSignature`, called by `approvalBuilder.ts:122` and `distributionBuilder.ts:127`) and `unlock-check/v1`.

## 1A. Chosen direction (user, 2026-12-06; supersedes the parts of 4 to 6 and 12 that say otherwise)

- The page route stays as it is today: passphrase typed in the page, `adminKeyHolder`, chip, durations 1 / 5 / 15 / 30 / 60 min and "Ask every time". Nothing breaks until the user pairs the extension; migration at his pace.
- The extension is an ALTERNATIVE route. The passphrase is typed in the extension window, the key is unlocked there, the passphrase is forgotten right after the unlock (the extension keeps the non-extractable key, never the passphrase; the same discipline as `unlockAdminKey`, which zeroes the bytes it owns), the unlock follows the SAME timing choices (`KEEP_CHOICES`, idle timeout restarted by a signature, Extend bounded by the longest choice, Lock now, "Ask every time" keeps nothing).
- Both routes sit behind ONE page interface `Signer { status(), sign(domain, body) }` (PageSigner = today's code, ExtensionSigner = messages): the flows of section 5 call the interface, tests use a fake of it (P-7).
- Every signature still needs a human click INSIDE the extension window (user requirement of the same day), whatever the unlock window: the timing only decides when the passphrase is asked again. Q6 and Q12 keep the consequence for the timer pulls.
- Downgrade protection: a setting `signOnlyWithExtension` held BY THE EXTENSION (extension `storage.local`; no content script is used, so the page cannot reach it [V url storage: `storage.local` is exposed to content scripts by default; the design has none]). It is switched on when the pairing completes, and switched off only by a click in the extension UI (options page, confirmation text naming the effect). No message of the page can change it (the schema has no such message).

### Pairing (proposed)

1. Page: `Pair the extension` (shown when the extension answers `status` with `paired: false`) sends `{ v:1, type:'pair', adminKeyId, adminPublicKey }`.
2. Extension window: shows the origin that asked (`sender.origin`), the key id to pin, requests the passphrase and unlocks the key file (the file source is open question Q3), checks the key matches the pinned id (`unlockAdminKey` already proves the header's public key belongs to the private key), and shows one click `Pair and sign only with this extension`.
3. Extension stores `{ paired: true, keyId, origins: [sender.origin], signOnlyWithExtension: true }` and answers `{ ok: true }`. Cancel answers `declined`; nothing changes.
4. The page records a HINT that this machine's admin signing is paired: backend module state (a file in the module state, like the other module state) AND `localStorage`; the hint is a convenience for the case where the extension is absent, never an authority (see below).

### What the page learns, and what it shows

`status` answer: `{ v:1, paired, signOnlyWithExtension, unlocked, expiresAt, keep, keyId, extVersion }`. The page asks at load and on focus. Only the extension's answer clears the hint (an answer with `signOnlyWithExtension: false` from a verified `onMessage` reply to the page's own call); the page never clears it on its own.

| Extension | Paired / hint | Page shows |
|---|---|---|
| unreachable (not installed, disabled, origin not allowed) | no hint | The page route as today, plus one quiet line `Signer extension not detected` with the install action (section 11). No block: nothing is paired |
| unreachable | hint says paired | LOUD blocking message where the passphrase field would be, NO page route, NO passphrase field: `This machine signs only with the Machine signer extension, and the extension is not reachable` + cause (not installed / disabled / this origin not allowed) + fix (enable or reinstall it, reload the page). The recovery for a lost extension is open question Q16. Never a fallback to the page route |
| reachable, `paired: false` | n/a | The page route as today, plus `Pair the extension` |
| reachable, `paired: true`, `signOnlyWithExtension: true` | hint set | Button `Sign with extension` INSTEAD of the passphrase field everywhere (Allow dialog, batch, revoke, rename, aliases, approve, PassphraseSigner). The chip shows the extension's lock state and countdown from `status`; its Lock now / Extend / Keep unlocked for are messages to the extension |
| reachable, `paired: true`, `signOnlyWithExtension: false` (user switched it off in the extension) | cleared by this answer | Both: the page route and `Sign with extension` (the extension holds the key in the chosen window, the page route works as before) |
| reachable but the schema version is not understood, or the extension says the origin is not paired | any | Loud message naming `extVersion`, the page's expected version and the fix (update the extension or the module) |

### What this protects, and what it cannot

- It protects the GENUINE page from being downgraded: with the setting on, no state of the page shows a passphrase field, so an agent that cannot make the genuine page type the passphrase cannot make a human believe the page route is the normal one; the human learns a rule (the passphrase is typed only in the extension window).
- It does NOT stop a hostile script or module of the same origin that draws its own passphrase field and runs `unlockAdminKey` itself: the encrypted key file opens with the passphrase anywhere (T-13, T-14, AR-2 are not removed, only made detectable by the rule above). An agent that wipes the page hint (localStorage and the backend file are editable by a same-user process, A-3) gets the page route back, where only a human typing the passphrase signs.
- A stronger form exists, not chosen: an extension-held second secret that the key file also needs, so the passphrase alone no longer opens it. It changes the key file format and the copy of the admin key on every machine (P-6, decision 23) and the CLI path; Q17.
- Hard rule 4 unchanged: a policy, registration or revocation is valid only with the admin signature, whichever route produced it; the daemon cannot tell the routes apart.

## 2. What an extension isolates, and what it does not

### Isolates (Chrome facts)

| Claim | Fact | Source |
|---|---|---|
| Page JS cannot read extension memory | Extension pages (service worker, offscreen, popup) are separate documents on origin `chrome-extension://<id>`; the page reaches them only by messages | [V url] runtime / messaging pages: web pages talk to an extension only through `runtime.sendMessage` / `connect` with the extension id, received in `onMessageExternal` |
| Content script isolated world | "JavaScript variables in an extension's content scripts are not visible to the host page"; DOM is shared; default `world` is `ISOLATED` | [V url] content-scripts page |
| Content scripts are the weak part | "Assume that messages from a content script might have been crafted by an attacker"; a malicious page might compromise the renderer running them | [V url] messaging page. Consequence: the design uses NO content script |
| Page access is opt-in and per site | Without `externally_connectable`, "no web pages can connect"; `matches` empty = none. A port may be written in a pattern and is honoured; omitted = any port; `http://localhost/*` matches any localhost port | [V url] externally-connectable and match-patterns pages |
| Sender is identifiable | `MessageSender.origin` (Chrome 80+) and `.url` are given to the receiver | [V url] runtime page |
| Only the extension can open its UI | `action.openPopup` (Chrome 127+) opens the popup in the active window; `windows.create({type:'popup'})` opens a window | [V url] action, windows pages. Not stated there: whether a user gesture is required [UNVERIFIED] |
| No remote or evaluated code | MV3: all logic in the package, no `eval` / `new Function` / remote scripts, `extension_pages` CSP limited to `self`, `none`, `wasm-unsafe-eval` | [V url] improve-security page |
| A CDP route to the daily profile is closed | Since Chrome 136 `--remote-debugging-port` / `--remote-debugging-pipe` are ignored for the DEFAULT user data dir; they need `--user-data-dir` (a different profile, a different encryption key). Chrome for Testing keeps the old behaviour | [V url] developer.chrome.com/blog/remote-debugging-port. The page says nothing about extension state |

Net: an agent that can only run page JS, or that drives a browser it launched itself (agent-browser style, own profile) cannot reach a key held in the extension, nor read a passphrase typed in an extension window. [inference: whether agent-browser launches its own profile or attaches to the user's Chrome is [UNVERIFIED]; ask]

### Does NOT isolate

| Threat | Why the extension does not stop it |
|---|---|
| Same-user process reading the profile folder / the encrypted key file | A-3 / AR-1 / AR-7 unchanged: the file is on disk anyway (offline guessing of the passphrase). What the extension stores on disk is a new question (section 4) |
| CDP or automation on a profile that HAS the extension | An automation target can attach to `chrome-extension://` pages and send trusted input events [inference, [UNVERIFIED] in Chrome]. Applies to a Chrome for Testing / non-default profile with the extension loaded (developer mode allows it) |
| OS-level input injection (same user, e.g. SendInput, UI automation) | A click or keystroke in the extension window is not proof of a human (P-5 scope: the policy protects against agents, not malware with the user's OS rights, A-3). Only the passphrase, which the agent does not know, is a human-only factor |
| Another extension with the right permissions | `chrome.debugger` can name an `extensionId`, but "attaching to an extension background page is only possible when the `--silent-debugger-extension-api` command-line switch is used" [V url debugger]. Whether other extension pages (offscreen, popup) or the `management` API give another extension control: [UNVERIFIED]. A same-user process that edits the unpacked folder (developer mode) owns the signer [inference] |
| The user approving a prompt blindly | The summary only helps if read; same residual as today's confirmation (decision 92 keeps the summary) |
| A hostile extension renderer bug | The summary is code we write; a wrong summary signs something else. Mitigation: render from the exact canonical bytes that are signed (section 4) |
| Other modules of the same ORIGIN | `externally_connectable` matches an origin, not a module: every script of `http://localhost:<port>` can message the extension. The extension must not use the origin as authority; the click in the extension UI is |

## 3. Which hard rules and threats it touches

- Hard rule 4 (signature needed to widen rights): unchanged. The daemon still verifies the signature against the pinned admin key [V code `assertPinnedKey`, daemon]. Hard rule 8: passphrase never in logs/errors: the extension must follow it (no passphrase in a message, a `console` line or an error).
- The host/daemon/backend never holds the key (T-39 f, D25): unchanged, the key lives in the browser either way.
- T-13 (passphrase captured in the shared origin) and T-14 (fake admin page): narrowed. A fake module can no longer read the passphrase; it can still ask the extension to sign, and then the extension window shows what it signs.
- T-11 (local agent widens the allowlist): improved only against an agent that has page-JS access or its own profile. NOT against an agent that can type and click in the user's real browser (section 2).

## 4. Design that adds security

### 4.1 Rule: the extension decides, the page proposes

- The passphrase is typed ONLY in an extension-owned window (popup or `windows.create` popup window, `chrome-extension://` origin). The page never has a text field for it and never sees it. [Passphrase hint (`adminKeyHint`, shown before authentication, decision 57) is shown in that window.]
- The page sends `sign-request { domain, body, context }`. The extension: validates `body` against a strict per-domain schema, calls the same `canonicalize` as `machine-webcrypto`, builds the summary FROM THAT parsed body (what you see is what is signed by construction), displays it, requires the user action in its own UI, signs the canonical bytes, returns `{ signed }`. The page cannot send raw bytes to sign.
- The `pair-secret/v2` PRF and `unlock-check/v1` are never exposed as raw sign: the PRF derives secrets from any string, so a raw-sign endpoint would make the key a signing oracle for every domain. Pair secrets are derived inside the extension (open question Q4: the approve/distribution builders then also run in the extension).
- The extension reuses `packages/machine-webcrypto` unchanged (no `node:` imports, "its own package", D26) bundled into the extension: one implementation, vectors already tested. A bundler is needed [UNVERIFIED which one the repo has for the extension target].

### 4.2 Summary content (policy)

- `PolicyBody` carries the FULL lists (`defaults`, `peers`, `target`, `version`, `baseVersion`, expiries) [V code `machine-core/src/policy.ts:106-120`], so the extension can always show the complete resulting list, entry by entry (escaped, printable ASCII, the rules of T-42).
- A DIFF needs the previous body. The page-supplied "current" body is untrusted. The extension can keep the last body it signed per (target uuid, version) in its own storage and diff against it only when `baseVersion` equals it; otherwise it says "no previous version known to the signer: full list shown" (loud, no silent fallback, P-2). Versions signed by the CLI or another machine are therefore shown in full. [inference]
- Other domains show: registration (machine name, uuid, key fingerprint, the security-code rule of decision 55 stays in the page for the human comparison), revocation (who), rename, aliases, notice recipients, requests-list (peer, 30 s, read-only), document/v2 (kind, addressee, id).

### 4.3 Where the unlocked key lives (the hard fact)

| Place | Facts | Fit |
|---|---|---|
| Service worker global variable | Terminated after 30 s idle, or one event > 5 min, or a `fetch` > 30 s; "Any global variables you set will be lost" [V url service-workers lifecycle]. Chrome 110+: extension API calls reset the idle timer; 114+: a long-lived message port keeps it alive | Not durable alone |
| `chrome.storage.session` | RAM only, cleared on disable/reload/update/browser restart, 10 MB; default not exposed to content scripts (`setAccessLevel`) [V url storage]. It stores JSON-like values, not CryptoKey [inference from "JSON objects" in the lifecycle page] | Fine for the expiry timestamp and the pinned key id; NOT for the key (storing the PKCS8 bytes would make it extractable) |
| IndexedDB (extension origin) | CryptoKey is `Serializable`; serialization copies `[[Extractable]]` and the opaque `[[Handle]]`; an extractable=false key stays non-extractable after clone [V spec w3c.github.io/webcrypto section 13.5]. So a non-extractable key CAN be stored in IDB and structured-cloned between worker and offscreen document [spec]. Survives a service worker restart: [inference from the spec, NOT tested in Chrome]. IDB is on disk: how Chrome persists the key handle, and whether another process reading the profile can use it: [UNVERIFIED, likely readable] | Persisting defeats "lock" and "memory only" (decision 92): do not, unless the spike shows the handle is protected |
| Offscreen document | One per extension; reasons enum has no crypto reason (WORKERS, LOCAL_STORAGE, ... listed); no lifetime limit except AUDIO_PLAYBACK (30 s without audio); only the `runtime` API inside; Chrome 109+; closed by `closeDocument()` [V url offscreen]. Lives in memory until closed. Whether Chrome enforces that the declared reason matches the usage, and whether it can close it under memory pressure: [UNVERIFIED] | Best candidate: key in its memory only; the service worker is a stateless router that can restart without losing it. Survives page reloads and module hot reloads by construction |
| Popup page | Closed when the popup closes | No (prompt UI only) |

Proposed shape [inference]: service worker = router + `onMessageExternal` + sender check; offscreen document = holds the unlocked key + signs + countdown; extension window = passphrase + summary + click.

### 4.4 Unlock window and per-signature confirmation

- Two levels, both in the extension UI: (a) unlock: passphrase typed in the extension window, window length chosen there (same 1 min .. 1 h and "Ask every time" as the key chip, `KEEP_CHOICES`); (b) per signature or per window: a click on "Sign" in the extension window showing the summary. Per window = the summary of the first request plus a counter, the later requests of the same domain auto-sign (that is today's one-click behaviour, weaker); per signature = every request opens the window.
- What each level stops: per-signature click stops an agent that only has page-JS access; it does NOT stop an agent that can click in the user's browser (section 2). "Ask every time" with the passphrase typed per signature is the only level an agent that does not know the passphrase cannot pass at all.
- User requirement 2026-12-06: NO automatic signing, every signature needs a human click INSIDE the extension UI (so the "per window auto-sign" variant above is out). Consequence, stated not decided: the 15 s timer pull of `requests-list` (T-39, `useRemoteRequests.ts`) and the "auto-sign" paths (`ConfirmSignModal`, `InlineAllow` autoSign when `adminKeyHolder.current() !== null`) cannot exist as today: one window per document (one per peer for requests-list), or a batch signature of N documents with one summary (open question Q6).
- Lock: Lock now, idle expiry, browser exit, extension reload/disable (memory is gone). `pagehide` of the page no longer locks (the key is no longer in the page): a deliberate change of decision 92 (chip semantics must say "page reload keeps the key").

### 4.5 What the extension must pin

- It pins the admin public key / key id the first time the user imports the key file in the extension window (TOFU, shown as the 32-hex key id and checked by the user against `machine status`). Every `sign-request` carries the expected `adminKeyId`; mismatch is refused loudly. The daemon's pinned-key check stays the real gate (`assertPinnedKey`).
- Key file source (decided, 17.7: option 1): either the page fetches `GET /admin-key` (PIN-protected route, sealed with the passphrase) and passes the encrypted text in the message, or the extension stores the encrypted file once in `storage.local` (it is already readable on disk by same-user processes, AR-7; `storage.local` encryption is not stated in the docs [V url storage]). A page-supplied file is validated by the same AAD/public-key proof `unlockAdminKey` already does, plus the pinned key id. Open question Q3.

## 5. What moves out of `dsl-lib-machine`

| Today | After |
|---|---|
| `adminKeyHolder` (module singleton, timer, `pagehide`) | A thin client of the extension: `current()` becomes `status()` (async: locked/unlocked/expiresAt), `hold/touch/extend/lock/setKeep` become messages. The key chip stays as a display and a Lock button |
| `unlockAdminKey` in 6 flows + `PassphraseSigner` | Removed from the page. `withAdminKey(api, passphrase, use)` (`allowFlow.ts`) becomes `withSigner(api, request)`: the passphrase parameter disappears from `signAndSubmitAllow` and its twins |
| `signPolicy`, `signRegistration`, `signRevocation`, `signAliases`, document signers, `signNoticeRecipients`, `signRequestsList`, `buildApproval`, `buildDistribution`, `buildRename*`, `buildRevocation` called with a `CryptoKey` | Page builds the unsigned BODY (pure functions stay in `machine-webcrypto`, tested), the extension signs. Builders that mix body construction and key use (`buildApproval`, `buildDistribution`: they sign registrations AND derive pair secrets AND seal) are the hard part: either split into body builders + signer calls, or run whole in the extension (Q4) |
| `ConfirmSignModal` summary read BEFORE the passphrase (hard rule 4 text) | Summary in the extension window, built by the extension. The page may keep its own preview; the extension's is the authoritative one |
| `nextPolicyBodyMany`, `checkPolicySize` before the passphrase (decision 160) | Stay in the page (pure, cheap, before the extension window opens); the extension re-validates size and schema |

### Message schema (strict, versioned; page -> extension, `externally_connectable`)

- `{ v: 1, type: 'status' }` -> `{ unlocked, expiresAt, keyId, keep }`.
- `{ v: 1, type: 'sign', domain, body, adminKeyId, label }` -> `{ ok: true, signed } | { ok: false, code, message }`. `domain` is a closed enum (the 7 body domains); unknown field, unknown domain, non-integer number, body above 64 KiB (document cap, decision 222-era `checkPolicySize`) are refused with a named code and the fix.
- `{ v: 1, type: 'lock' }`, `{ v: 1, type: 'extend', ms }` (same bounds as `adminKeyHolder.extend`, refuses non-positive).
- Responses never contain a passphrase or key material (hard rule 8). The extension checks `sender.origin` against its allow-list on every message (the manifest filter alone is not the gate) and rejects `sender.frameId !== 0` or a missing `sender.origin`.

## 6. Extension absent: fail loudly

- Page-side detection: `chrome.runtime.sendMessage(extensionId, { v:1, type:'status' })` fails with `lastError` when the extension is missing, disabled, or does not list this origin [V url runtime/messaging pages describe the call; the exact error text is [UNVERIFIED]]. The admin pages that sign show a blocking notice, never a passphrase field: cause (extension not reachable) and fix (install/enable, reload the page, or use the CLI `machine admin ...`, which does not need the extension).
- No fallback to page-side passphrase (P-2). A dev/test build may keep the in-page signer behind an explicit flag only if the user accepts it (Q9), named in the UI.
- The extension id must be stable and known to the page: the manifest `key` field fixes the id for unpacked loads [V url manifest/key]; obtaining the public key goes through the Chrome Developer Dashboard upload (account, no publication) [V url]. A local alternative [UNVERIFIED]. Unpacked id otherwise derives from the folder path.
- Install, for the user: `chrome://extensions` -> Developer mode on -> Load unpacked -> choose the folder [V url hello-world tutorial]. **This is installing software in the user's Chrome: needs his explicit approval, and I will not do it.** Developer mode extensions stay a same-user-editable folder (section 2); a packed/store distribution is a different cost and not evaluated here. `--load-extension` behaviour in recent Chrome: [UNVERIFIED, not fetched].
- Browser scope: Chrome only. Ed25519 WebCrypto is verified only on Chrome 156 localhost [V admin-ui.md]; Edge/Firefox [UNVERIFIED].

## 7. Costs, spike, reversal

### Work packages (estimates, not measured)

| WP | Content | Size |
|---|---|---|
| E1 | Extension skeleton: MV3 manifest, `externally_connectable`, router, offscreen holder, extension window, bundling of `machine-webcrypto`, id pinning | M |
| E2 | Message schema + strict validators + per-domain schemas and summary renderers (7 domains), tests first (P-7) | L |
| E3 | Page adapter: `withSigner`, `adminKeyHolder` as client, chip, absent-extension notices, removal of `unlockAdminKey` from 6 flows and `PassphraseSigner` | L |
| E4 | `buildApproval`/`buildDistribution` split or move (pair secrets) | M |
| E5 | Fake-extension port for jsdom tests (every signing test today goes through `unlockAdminKey`); real-Chrome e2e (needs the user's approval: loads the extension, extends `npm run check:layout`-style runs) | L |
| E6 | Spec updates: threat rows, decisions, admin-ui (chip semantics), install doc | S |

Order of magnitude: spike 1 day; E1-E6 about 8 to 12 working days [estimate, no basis in a prior similar change].

### Spike (smallest proof, throwaway, outside `packages/`)

Needs the user's approval before anything is loaded into Chrome.
1. Unpacked extension: service worker + offscreen document (reason WORKERS) holding a non-extractable Ed25519 key generated in memory (no passphrase yet, fixed test key).
2. `externally_connectable` for the dev-server origin; a page button sends `sign` of a toy body, an extension window shows the body summary and a Sign button, the signature is verified in the page with the public key.
3. Proofs to record as facts: (a) reload the page: `status` still unlocked; (b) page JS tries `crypto.subtle.exportKey`, enumerating `window`, `indexedDB`: nothing reachable; (c) force service worker termination (`chrome://serviceworker-internals` or idle 30 s): offscreen key still signs; (d) a second origin (other port) gets the "not allowed" error; (e) whether a CDP-driven page click can trigger the extension window click (expected yes on a profile with the extension; this decides how much "per-signature click" is worth); (f) whether `windows.create` works without a user gesture.

### Reverse

Pages call `withSigner`; if the extension is dropped, restore `withAdminKey`/`unlockAdminKey` from git history (they are pure functions of `machine-webcrypto`, unchanged). Signed documents are identical (same domains, same canonical bytes), so no data migration, no daemon change, no relay change. Cost of reversing after E3 lands: the page flows' signatures changed (tests), not the wire.

## 8. Decision rows to append (next free number 170: 157-163 used, 164-169 `allow-set-request.md`, 153-156 reserved)

| # | Decision (proposed wording, all UNDECIDED) |
|---|---|
| 170 | SPEC ONLY: browser signer extension: passphrase typed only in an extension window; page proposes `{domain, body}`, the extension validates, renders the summary from the canonical body, signs. No raw-sign endpoint |
| 171 | SPEC ONLY: key held in the extension (offscreen document memory), never in IndexedDB or storage; survives page reload; locks on timeout, Lock now, browser exit |
| 172 | SPEC ONLY: absent extension is a loud blocking notice with the fix and the CLI alternative; no in-page passphrase fallback |
| 173 | SPEC ONLY: developer-mode unpacked install requires the user's explicit approval; the id is fixed by the manifest `key` |

## 9. Threat rows to append (next free T-109: T-93..98 reserved, T-99..104 used, T-105..108 reserved by `allow-set-request.md`)

| ID | STRIDE | Threat | Mitigation (proposed) | Status |
|---|---|---|---|---|
| T-109 | E, S | A script of the shared origin (other module) or a page-JS agent sends `sign` requests to the extension | Schema + `sender.origin` check, summary and click in the extension window; no raw sign; closed domain enum | Spec only |
| T-110 | T | The summary differs from what is signed (renderer bug, body re-serialized differently) | The extension signs the exact canonical bytes it parsed and rendered; renderers tested against `machine-webcrypto` vectors | Spec only |
| T-111 | E | An agent with trusted input (CDP on a profile that has the extension, OS input) clicks Sign | Not stopped by the click; since decision 184 a widening signature while the key is unlocked needs only the click, so this agent now CAN sign a widening (before: stopped by the passphrase); only a locked key or the user's own "Ask every time" keep (key locked after each signature) stops it. Cost accepted by the user for UX (2026-12-19); same scope as A-3 | Accepted proposal |
| T-112 | I | The extension stores key material or the encrypted file on disk (IDB, `storage.local`) | The decrypted key only in offscreen memory. The ENCRYPTED file (the same bytes as `admin.key.json`, AR-7 residual: useless without the passphrase) is stored in `storage.local` since E1-3; since 2026-12-19 it comes from the page's pair message, checked by the extension (T-140) | Built (E1-3, 17.7) |
| T-113 | E | The unpacked extension folder is edited by a same-user process (or another extension acts) | Not stopped (A-3); `machine status` could show the extension version/hash if reported [UNVERIFIED feasible]; packed distribution is an open question | Open |
| T-114 | D | Extension absent/disabled blocks all administration | Loud notice, CLI path unchanged, no hidden fallback | Spec only |

## 10. Comparison

| Option | Passphrase in page JS | Key usable by page JS / agent clicking the page | Survives page reload | Agent with browser input | Host/daemon holds key | Cost | Notes |
|---|---|---|---|---|---|---|---|
| Key in page memory (today, decision 92) | Yes | Yes, for the window | No (pagehide locks) | Signs freely while unlocked | No | 0 | The accepted AR-2 / T-13 state |
| Extension (this doc) | No | No (messages only, summary + click) | Yes | Not stopped by a click; stopped by "Ask every time" + passphrase | No | L (8-12 d est.) | New: install of an extension, own renderer code, Chrome only |
| WebAuthn PRF wrapped blob (discussed before) | No (authenticator) | Page can call the WebAuthn API, the user-presence/verification gesture is the human factor | Per use | A tap or PIN is needed per assertion: a human factor an agent cannot supply [inference; not re-verified here] | No | M-L, key file format changes (hard rule 4 intact) | Needs an authenticator with PRF [UNVERIFIED availability on the user's machines]; changes AR-7 (no passphrase to guess) |
| Daemon-held key | n/a (CLI or page passphrase to the daemon) | Any local process with `health_token` | Yes | Yes (token readable, A-2) | Yes: violates D25 and T-39 f | S | Rejected before: the daemon process is shared and reachable by any same-user process |
| Native helper process (native messaging) | Prompt in helper window | Only via the extension/native channel | Yes | Same-user process can start the helper | No (helper, not daemon) | L+ | Needs an installed executable and a native-messaging manifest registration (system install, user approval) [UNVERIFIED details]; a still bigger supply chain |

## 11. Install from the machine page when the extension is absent (user addition 2026-12-06)

What a web page can do in Chrome:

| Capability | Fact |
|---|---|
| Detect by message | `chrome.runtime.sendMessage(extensionId, ping)` reaches the extension only if its manifest lists this origin in `externally_connectable.matches`; a page not matched cannot connect [V url externally-connectable, messaging]. The exact failure signal when the extension is missing ([UNVERIFIED]: `chrome.runtime` itself is undefined on a page when no extension targets it, or `lastError`) is to be recorded in the spike |
| Detect by resource probe | `web_accessible_resources` with `matches` makes `chrome-extension://<id>/<path>` fetchable by matched pages with CORS headers; by default nothing is exposed because exposure lets "a malicious website" fingerprint extensions; `use_dynamic_url` gives a per-session id [V url web-accessible-resources]. Rejected as the primary signal: it widens what any matched page learns, and `externally_connectable` already gives a ping |
| Install from the page | Chrome Web Store inline installation (`chrome.webstore.install`) is removed: [UNVERIFIED this session, the doc URL I tried returned 404; general knowledge says removed in Chrome 71, verify before writing it in a user-facing message]. So the page can only LINK: to the store listing, or show the unpacked-install steps (Developer mode -> Load unpacked, section 6) |
| Enterprise force-install | Policy `ExtensionInstallForcelist` exists ("Configure the list of force-installed apps and extensions" [V title only, body did not load]); platform support, need for a managed device, and the warnings on non-Store extensions on Windows: [UNVERIFIED] |
| Store visibility | Public: everyone sees and installs. Unlisted: no listing, "allows anyone to install your item if they know its Chrome Web Store URL". Private: specified users only (trusted testers by Google account, or Google Groups). All three "go through the same review process" [V url cws-dashboard-distribution]. Publishing in ANY visibility is a public, outward-facing act on an account (a name, a description, the code reviewed by Google): **needs the user's explicit approval; not done**. Whether a developer account fee applies: not stated on the page [UNVERIFIED] |

UX when absent (proposed, not decided): one concise blocking notice where the passphrase field is today, `Signing needs the Machine signer extension, which this browser does not report`, with ONE install action and the CLI alternative (`machine admin ...`). The install action opens the store listing, or, before any listing exists, shows the three unpacked-install steps with the folder path from `machine status` [UNVERIFIED feasible: the folder path would be a new `machine` output]. After install the page re-pings (no reload needed if the extension is detectable on the next message; [UNVERIFIED]). The extension id and the origin list are build-time facts of the page.

BUILT (#335, D-335-source): the install steps name ABSOLUTE paths. The CLI is a bundle, so the repository path is not knowable in general. The app module serves `GET /extension-install` -> `{ outFolder, repoRoot? }`: `outFolder` = `<configDir>/signer-extension` (always), `repoRoot` = the folder found by walking up from the module's working folder that holds `packages/machine-signer-extension/scripts/build.mjs` (left out when not found, never guessed). The page asks once (`signerRoute.loadInstall`). Step 1 is `node "<repoRoot>/packages/machine-signer-extension/scripts/build.mjs" --origin <page origin> --out "<outFolder>"`; without `repoRoot` it first says to open a terminal in the folder where the repository was cloned and uses the relative script path, still with the absolute `--out`. Step 3 names `outFolder` for Load unpacked. Commands and folder are copyable code blocks. If the route fails, a visible warning names the cause and the fix and no folder is invented (the old repo-relative default is removed). Not verified: a real Chrome loading a build made this way; the failure is not retried before a page reload.

CONCISE (user complaint 2026-12-12: "be concise"): the page shows four steps, each under 15 words: (1) Build, with the copyable command (absolute script when `repoRoot` is known, "in your machine repo clone" otherwise; the clause "other page address: edit --origin" replaces the old separate paragraph), (2) `chrome://extensions > Developer mode > Load unpacked:` with the copyable absolute folder, (3) `Extension id must be <id>.`, (4) Press Check again. The failure reason above the steps is ONE line: the cause then the fix, in the extension's own words (`Key holder not running (<chrome cause>). Reload the extension at chrome://extensions.`), shown by `reasonLine` (capital, one final period). The page no longer says "different id means ..." nor "Not verified in Chrome yet": **CAVEAT kept here only: UNVERIFIED that Chrome shows exactly `EXTENSION_ID` for the built folder; a different id would mean the build does not carry the manifest `key` (rebuild), and the page could not reach that extension.** The refused-status prefix "the extension refused the status request (<code>)" is removed: the extension message already holds cause and fix.

## 12. UX when present: `Sign with extension` (user addition 2026-12-06)

- The passphrase field disappears from every admin page and dialog. Where the page asks for the passphrase today (`PassphraseSigner`, the Allow dialog, `ConfirmSignModal`, the batch, revoke, rename, aliases, approve), a button `Sign with extension` replaces it.
- It is NOT "insert the passphrase into the page": the page never receives a passphrase. The extension returns only `{ ok: true, signed }` or `{ ok: false, code, message }` (section 5), and the key chip keeps showing locked/unlocked/countdown from `status` messages.
- Click flow: page button -> `sign` message -> the extension opens its window (`windows.create` popup, or `action.openPopup`, section 13) with the summary and, when locked, the passphrase field -> the human clicks Sign inside that window -> signed body back -> the page posts it to the daemon route as today. A cancelled window returns `{ ok: false, code: 'declined' }` and the page says `Nothing was signed` (decision-92 wording kept).
- Hint: the passphrase hint (`adminKeyHint`, decision 57) moves into the extension window.
- MACH-305, fewer clicks (the human decision stays ONE click inside the extension window, plus the passphrase while locked): a page dialog with nothing to choose or type (revoke, delete, alias removal, notice recipients, remote unlock) opens the extension window by itself, once (`autoStartExtension`); dialogs with an input (lifetime, name, alias field, batch) keep the button, now labelled `Review in extension`, which also restarts a dismissed window. In the window, once Sign is pressed the request (summary, widening line, passphrase, buttons) is replaced by one status line, then by "Signed."; the widening warning is shown only before the decision.

## 13. Can an agent drive the extension? (user question 2026-12-06)

| Question | Facts | Tag |
|---|---|---|
| Can the page click or read an extension window? | No: the window is a `chrome-extension://` document; the page can only send messages and receive the replies the extension chooses; "It is not possible to send a message from an extension to a web page" (the page gets a reply only to its own call) | [V url messaging page] |
| Can the page open it? | `action.openPopup()` exists since Chrome 127 (before: policy-installed extensions only), opens in the active window unless `windowId`; the page says nothing about a user gesture. `windows.create({type:'popup'})` has no stated gesture rule either. These are extension-side calls (made by the service worker after the page's message), so a page message CAN make the extension open its window: the open itself is not a gate | [V url action, windows; gesture requirement UNVERIFIED, spike item f] |
| Can the page forge the human's click? | No: the click lands in a different document. Inside that document `isTrusted` is `true` for user actions and false for `dispatchEvent()` and `HTMLElement.click()` [V url MDN isTrusted], but this is a defence only against scripts in the SAME document | [V url] |
| CDP: when can an agent attach to extension targets? | CDP `Target.getTargets` lists targets, `attachToTarget` returns a session; the default getTargets filter excludes only `browser` and `tab` types [V url devtools-protocol Target.pdl], so service-worker and extension page targets are listed when the debugger endpoint is reachable (the target type values live in Chromium source, not fetched: [UNVERIFIED] that extension offscreen/popup pages appear). Precondition: a CDP endpoint on that browser. Since Chrome 136 `--remote-debugging-port` / `--remote-debugging-pipe` are ignored on the DEFAULT user data dir and need `--user-data-dir` [V url blog] | [V url] |
| agent-browser | It runs headless by default ("HEADLESS ONLY" rule of the user's skill), can `connect <port>` / `--cdp <port>` to an existing browser, can start with `--executable-path` and `--extension <path>` (load an extension) [V `~/.claude/skills/agent-browser/SKILL.md` lines 10, 56, 258-263]. Whether its own browser starts with an empty profile (so it does NOT see the user's extensions): the doc does not say [UNVERIFIED]. An agent can therefore load OUR extension into its own browser, or any extension, with `--extension` | [V code/doc] |
| Detect or refuse a debugged browser from the extension | Not established. No Chrome extension API fetched reports "this browser has a CDP client attached". `chrome.debugger.onDetach` is for the extension's own attachment [V url debugger]. Treat as impossible to rely on until a source says otherwise | [UNVERIFIED] |
| Synthetic input over CDP | `Input.dispatchMouseEvent` "Dispatches a mouse event to the page", `dispatchKeyEvent`, `insertText`; the PDL never says trusted or synthetic [V url Input.pdl]. Whether such events carry `isTrusted: true`: [UNVERIFIED here, expected true because they go through the browser's input pipeline; test in the spike] | UNVERIFIED |
| OS-level automation (SendInput, UI Automation, computer-use screenshot + typing) | Not a browser fact: same-user processes can move the mouse and type, and a click in the extension window cannot tell it from a human (P-5 scope, A-3). No source needed for the claim that Chrome cannot distinguish; recorded as [inference] | [inference] |

What still helps, and what does not [inference unless tagged]:

| Measure | Stops a CDP/OS agent without the secret? |
|---|---|
| Passphrase TYPED in the extension window at each unlock (agent must know it) | Yes: the only gate it cannot pass without the secret. It can still shoulder-surf the file, guess offline (AR-7), or read the screen if the human types it |
| "Ask every time" (passphrase per signature) | Yes, same reason, at the price of a retype per signature |
| Short unlock window | Reduces the window an agent can act in after a human unlock; does not stop it inside the window |
| Visible per-signature summary + click inside the extension | Stops page-JS-only actors. Does not stop an actor that can click. Helps a human catch a wrong request |
| WebAuthn user verification as an extra factor (touch/PIN on an authenticator) | Yes if the authenticator needs a physical touch the agent cannot supply; availability on the user's machines, browser support inside an extension page, and PRF support: [UNVERIFIED] |
| `isTrusted` check, minimum delays, "wait 3 seconds" buttons, random button positions | No: synthetic input through the browser or the OS yields trusted events or can wait; checks only stop in-document scripts [V url MDN for the isTrusted scope] |

Honest residual (to be written in the docs of the feature): a local agent with desktop control or with CDP on a browser that has the extension loaded can click Sign. The passphrase typed by the human is the only gate it cannot pass without the secret, and it applies only at unlock (or each signature in "Ask every time"). Not an extra: signing in the extension while the key is unlocked is as exposed to such an agent as the page is today.

## 14. The same idea for the app-core sudo-mode PIN (user question 2026-12-06)

Facts [V code/doc, in `C:/Workspace_Tooling/app-core`, read only]:

- A route declared `{ effect: 'sensitive' }` answers only with `Authorization: Bearer <access token>` [V `server/src/auth/guard.ts`, `app-core-cli/docs/pin.md`]. `GET /admin-key` of this module is one (`index.ts:533`).
- The PIN (4 to 12 characters) is stored as a scrypt hash in `<config dir>/auth.json`. `POST /api/auth/pin` with the PIN returns `{ accessToken, expiresInSeconds }` and sets the refresh cookie [V `routes.ts:67-68`, `pin.md`].
- Access token: JWT HS256, 10 minutes, kept by the shell in `localStorage` key `app-core.access-token`: "Readable by the scripts of the page" (the source says so itself) [V `frontend-shell/src/auth/accessToken.ts`, `pin.md`].
- Refresh token: random, cookie `app-core-refresh`, `HttpOnly; SameSite=Strict; Path=/api/auth`, 7 days sliding, no absolute cap, no `Secure` [V `routes.ts:23`, `pin.md`]. `POST /api/auth/refresh` mints a new access token from the cookie alone [V `routes.ts:164`].
- Signing secret of the access tokens: `<config dir>/auth-secret` (32 random bytes); files not protected by modes on Windows [V `pin.md` "Files", "Limits"]. A same-user process that reads `auth-secret` can sign an access token itself [inference from "access = JWT HS256 signed with auth-secret"; not tried]. The doc lists the PIN guess offline from `auth.json` (4 digits "in minutes") [V `pin.md`].
- The guard stops a bare `curl` only: it accepts an own `Origin` (the port is not compared) or `Sec-Fetch-Site: same-origin`; "a script can forge both headers" [V `requestGuard.ts`]. `pin.md` also states that module code in the shell page can reach the PIN session through `appFetcher`/`elevate`.

What an extension could do, and does not fix:

| Idea | Fact / assessment |
|---|---|
| Extension holds the access token and the page never sees it | The shell stores it in localStorage today: the shell would have to stop doing that (app-core change). The page could also call `POST /api/auth/refresh`: `HttpOnly` hides the cookie from reading, not from use, so a page script keeps minting 10-minute tokens for 7 days sliding without the PIN [V code, inference on the consequence]. HttpOnly gives no protection against an agent in the page |
| Extension types the PIN in its own window and calls `/api/auth/pin` | Needs `host_permissions` for the server origin (service-worker fetches to other hosts need them [V url network-requests]); the server's `Set-Cookie` would still land in the browser's cookie jar for that host (cookies are not isolated per port: [UNVERIFIED here]), so the page could refresh. A response-header rewrite (`declarativeNetRequest` `modifyHeaders` on `responseHeaders`, `remove` is a generic operation [V url]; removing `set-cookie` itself: [UNVERIFIED]) or a new server mode "no cookie, token to extension only" would be needed |
| Extension injects `Authorization` on sensitive module routes only | `declarativeNetRequest` `modifyHeaders` can `set` a request header, with host permissions (`declarativeNetRequestWithHostAccess`), session rules are in memory and cleared at browser shutdown or extension update, limit 5000, Chrome 120+; whether the page can observe the injected header is not stated [V url declarativeNetRequest]. Sensitive routes would be called by the page with no token and be given one on the wire. Page JS cannot read the injected value (probable, UNVERIFIED), but page JS could still make the request itself: injection is per request, not per human act, so any page script then performs sensitive calls while the session lives. Not a gate |
| Per-call approval by the human in the extension | Possible only per request: the injection would wait for a click, a different feature (confirm every sensitive call), with the same click-forgery residual as section 13 |

What app-core would need (described, NOT edited; owner: app-core-owner):

1. The shell stops storing the access token in `localStorage` and stops calling `/api/auth/*` from page scripts, or exposes an `elevate` hook the extension can answer.
2. A server route or mode that issues the access token without the refresh cookie (or that rejects `refresh` unless a header only the extension can add is present), plus an origin allow-list for `chrome-extension://<id>` in `requestGuard.ts` (today the guard compares hostnames of `Origin`, a `chrome-extension` origin has none of the loopback hosts [inference from `isOwnOrigin`]).
3. A decision on the PIN's goal: the PIN is a gate for HTTP callers, not a cryptographic secret ("Only routes declared `sensitive` are protected"); every module of the shell shares the session (`pin.md` Limits). Moving it out of the page protects it only from page scripts and agents in the page, not from a same-user process reading `auth-secret`.

Compared with the admin passphrase: the passphrase decrypts a key (offline-guess protected by 600k PBKDF2 iterations, `MIN_ITERATIONS`) and the extension becomes the only place that holds the unlocked key, a real boundary. The PIN session is a bearer token whose value is also reachable by the cookie refresh and by `auth-secret`, so an extension adds a boundary only if app-core also removes the page-reachable refresh path. Not decided here; section 15, Q11 to Q13.

## 15. Open questions (security posture / irreversible, NOT decided)

1. ANSWERED by the user 2026-12-19 (decision 184): a click per signature, and the passphrase ONLY while the key is locked, widening or not. Original question: per signature vs per unlock window: how many signatures may follow one click, and is "Ask every time" with the passphrase required for widening domains (`policy/v1`, `registration/v1`, `document/v2` carrying them) while read-only (`requests-list/v1`) rides the window? Weakening later is silent for the user; strengthening is a UX regression.
2. Distribution: developer-mode unpacked folder (same-user editable, Chrome shows developer-mode warnings [UNVERIFIED]) vs a packed/store/enterprise-policy install. Irreversible in effect: the stable extension id and the origin allow-list ship with it, and a leaked `key` private part lets a rogue extension take the id.
3. (ANSWERED 2026-12-19, 17.7: the page supplies the file in the pair message, the extension stores it) Key file location: page supplies the encrypted file per request, or the extension stores a copy in `storage.local` (pins the key, adds an on-disk artifact, encryption unknown). Whether the first import is TOFU with a human key-id check.
4. Pair secrets and approval/distribution: derive inside the extension and return the secret to the page (page sees every pair secret: allowed today, T-36 consequence), or move `buildApproval`/`buildDistribution` whole into the extension (bigger signer surface, summary of N distributions).
5. Allowed origins: exact dev port patterns (`http://localhost:5173/*`) vs `http://localhost/*` (any local web server could message the extension; dev servers use free ports per CLAUDE.md `--port`). The packaged host origin is not known to this doc [UNVERIFIED]; any module of that origin can message.
6. Timer pulls (requests-list every 15 s, T-39) need a click-free read-only grant: is it acceptable that a window of one domain signs without a click, given it reveals each peer's request log to anyone who obtains those signatures? (They are signed for a named peer and valid 30 s; the answer comes back to the extension caller.)
7. Keeping the key in an offscreen document: acceptable if Chrome may close it at will [UNVERIFIED]; otherwise what is the fallback (re-prompt the passphrase, never a silent persistent key)?
8. Does an agent-driven browser in this environment run on a profile with the extension loaded? If yes, the click gives no protection against it and Section 4.4's levels must be re-ranked.
9. Test/dev builds: keep an in-page signer behind an explicit dev flag, or require the real extension even in the dev server (cost to every jsdom test and to `check:layout`)?
10. Scope of the guarantee in the docs: stating P-5 as "agents cannot sign" would be false (T-111); the wording must say "an agent without browser input and without the passphrase".
11. Install channel: unpacked folder only, an unlisted/private/public Web Store item (outward-facing publication on a developer account; needs the user's explicit approval; irreversible in effect: the id and the listing exist), or an enterprise force-install policy (managed-device facts unverified).
12. Is "no automatic signing" a rule for ALL domains (requests-list read-only pulls included, which removes the 15 s timer pull and the auto-sign of InlineAllow/ConfirmSignModal), or only for widening domains? Either way a batch signature of N documents with one summary needs a decision.
13. App-core PIN: does the user want the PIN session moved into the extension at all, given the page-reachable `refresh` route and `auth-secret` on disk (section 14)? It needs an app-core owner decision and an app-core change; machine can only ask.
14. Should the extension refuse to run when it detects it is driven (impossible to detect reliably, section 13), or should `machine` document that its guarantee excludes any agent with CDP or desktop control on that browser profile?
15. WebAuthn user verification as a required factor for widening signatures: in or out of this design (availability, PRF, changes the key file format, hard rule 4 unchanged)?
16. Recovery when the extension is lost, reset or the browser profile is wiped while the hint says paired: a local CLI reset (`machine admin signer-reset`, terminal only, clears the hint; an agent of the same user can run it, which reopens the page route, but the page route still needs the passphrase), or only reinstalling and re-pairing (no reset, lockout risk like T-24)?
17. Should the key file ALSO need an extension-held secret (real enforcement of "sign only with the extension")? It breaks the CLI path on that machine and the copy of the key on every machine (P-6), and is hard to reverse once the key file is rewrapped.
18. Can the page lengthen the unlock window or change `Keep unlocked for` by message (as the chip does today), or must lengthening need a click in the extension (an agent could otherwise ask for 1 h)? Is the `signOnlyWithExtension` switch-off protected by the passphrase as well as a click?
19. Where the hint of the paired state lives (backend module state plus localStorage as proposed, or only the extension): a page-side hint can be wiped by an agent, an extension-only state cannot be read when the extension is gone.

## 16. Blind security review (2026-12-06, fresh-eyes agent, spot-checked by the author)

Verified in code by the author: H4 (`buildDocument` signs `payload: { sealed }`, ciphertext sealed to a page-supplied recipient key, `documents.ts:462-472`) and H5 (`derivePairSecretFromSignature` signs caller-chosen uuid/serial members, `pairSecret.ts:27-33`). The rest was read or reasoned by the reviewer; the spike must confirm the Chrome points. Where a finding contradicts a sentence above, THIS section wins.

| ID | Finding | Change to the design |
|---|---|---|
| C1 | Against a same-user process or an agent with browser input the extension adds nothing (T-111); the key is exposed today only in the real tab, and an agent in its own profile never sees it. What it does add: no key in the page JS of other modules, survives reload | Before decisions 170-173 are taken, compare against two cheaper options: (a) "Ask every time" as the default for widening domains with the 1-5 min hold only for `requests-list`; (b) key held in a cross-origin iframe (second origin, postMessage; whether app-core can serve one is unverified). The comparison table must list, per adversary (same-user process, agent with CDP, agent with OS input, hostile module): protected, not protected, cost |
| H1 | An install offer in the page is a social-engineering vector: a hostile module draws the same notice and points to a rogue extension | The page never offers an install action, path or link. It says only "not detected" and names `machine status`, which prints the expected extension id and folder. Supersedes section 11 and decision 172 wording |
| H2 | The extension window can be spoofed by a look-alike popup, covered, or spammed; whether `windows.create` needs a user gesture is unverified | Rate-limit window opens per origin; the window shows the origin line the page cannot fake; a window the user did not trigger is closed and counted; new threat rows |
| H3 | TOCTOU: a second `sign` message arriving while request A is displayed could re-render, and the click signs B | One request at a time (others refused `busy`); the Sign click carries the id and hash of the request on screen; Sign is disabled for a short time after any render |
| H4 | `document/v2` carries ciphertext sealed to a page-chosen key: the summary can only show kind, addressee, id | The extension receives the plaintext payload and the recipient registration, checks them against registrations it signed itself, seals inside, and renders the inner content; otherwise `document/v2` is a blind signature and T-110 must say so |
| H5 | A "derive pair secret and return it" endpoint is a signing oracle over caller-chosen members, voiding section 4.1 | Only option (b) of Q4: `buildApproval` and `buildDistribution` move whole into the extension. Option (a) is withdrawn |
| H6 | T-113 is `Open` while the feature depends on it; hard rule 10 forbids shipping that way | Close T-113 with a mitigation (packed signed build, version and hash shown by `machine status`) or block the feature until closed |
| H7 | `signOnlyWithExtension` enforces nothing against a same-user agent that edits the module or `localStorage`; a hostile script can fake the extension's reply | Rename to "downgrade detection (UX)"; remove "protection" wording; the daemon cannot see the route |
| H8 | Origin is not an authenticator on localhost: another process can serve the same `http://localhost:PORT` once app-core stops; `externally_connectable` port behaviour is unverified | T-109 states that the origin check adds no security on localhost and the click is the only gate; the spike verifies the port behaviour |
| M1 | Pairing: the page proposes the key id and public key; one click also switches `signOnlyWithExtension` on | Typed-in comparison of the key id with `machine status` is mandatory; pairing is rate-limited and never switches the setting without its own confirmation |
| M2 | The page chooses `issuedAt`, `expiresAt`, `nonce`, `validFrom` | The extension owns the clock and the nonce and bounds the lifetime; the summary shows it in human terms |
| M3 | A page-supplied `label` or key-file hint is shown in the trusted window | No page text outside a field marked "from the page, untrusted"; the hint comes only from the extension's own pinned copy |
| M4 | Dropping the `pagehide` lock lets a later page of an allowed origin find the key unlocked; `status` tells scripts when it expires | Lock when the last allowed-origin tab closes; `status` returns only locked/unlocked |
| M5 | The `extend` message lets the page lengthen the window with no click (Q18 open while the schema has it) | Removed from the page schema; lengthening needs a click in the extension |
| M6 | Section 3 says a fake module can no longer read the passphrase; 1A says the page route stays | Wording: narrowed after pairing, only for the genuine page |
| M7 | Threat rows: section 9 and `threat-model.md` differ; rows missing (see T-115..T-121); T-63 and T-39 not updated; decision 173 states as a rule what Q12 leaves open | Rows added to `threat-model.md`; decision 173 read as "proposed" until Q12 is answered |
| M8 | "Diff against the last signed body" needs `storage.local`, which T-112 forbids | Show the full list always, or store a hash and say so in T-112 |
| L3 | Decision 171 rationale "nothing an agent can read or reuse may persist" over-promises: a trusted click reuses the key | Reword: nothing persists on disk; a trusted click can still use the unlocked key |

Honesty check: sections 1A, 2, 13, Q10 and T-111 state the residual correctly. The over-promising sentences are section 3 (second bullet), section 10 ("agent clicking the page: No"), the 1A heading "Downgrade protection", and the rationale of decision 171; the corrections above replace them.

### 16.1 C1 comparison: what each option protects (reasoned, not measured)

Options: T = today (key in the tab, decision 92); A = "Ask every time" default for widening domains, hold only for `requests-list`; I = key in a cross-origin iframe (needs a second origin from app-core, unverified); E = this extension; E+A = extension plus per-signature passphrase for widening domains.

| Adversary | T | A | I | E | E+A |
|---|---|---|---|---|---|
| Hostile script of another module on the same origin, key unlocked | Signs freely during the window | Window only for reads; widening needs the passphrase it cannot read | Cannot reach the key (other origin) | Cannot reach the key; needs a click it cannot make | Both |
| Same-user process, no browser access | Not stopped | Not stopped (can read the key file, guess offline, AR-7) | Not stopped | Not stopped | Not stopped |
| Agent with its own browser profile | Never sees the unlocked key | Same | Same | Same | Same |
| Agent with CDP or OS input on the user's real browser | Signs while unlocked | Not stopped while unlocked (decision 184; was: stopped at the passphrase) | Not stopped (clicks the page) | Not stopped (clicks the extension, T-111) | Stopped only if the user chose "Ask every time" or the key is locked |
| Phishing of the passphrase by a fake module | Possible | Possible (still typed in the page) | Possible | Narrowed (typed in the extension window; look-alike popup risk T-115) | Narrowed |
| Cost | 0 | Small: a default and a timing rule | Medium, depends on app-core | 8 to 12 days (estimate), an installed component | Both |

Reading: A covers the only adversary that today's design leaves open and that the extension does not stop (agent with browser input) at a small cost, and costs UX for widening actions only. The extension adds isolation from other modules and survival across reloads, which A does not. Recommendation for the decision: ship A first (it is cheap and reversible), then decide the extension on the two things A cannot give: reload survival (the user's stated need) and isolation from other modules.

Unverified (spike): `externally_connectable` ports; `sender.origin` for opaque origins; whether `windows.create` or `openPopup` needs a gesture; whether CDP or OS input can click inside an extension window; offscreen document lifetime; whether agent-browser uses its own profile; newer opt-in debugging of a default profile; whether app-core can serve a second origin.

## 17. Resolved by recommendation, reversible (E2, 2026-12-09)

Taken to build the pure schema, renderers and rules (`packages/machine-webcrypto/src/signer/`) without waiting for the owner. Each row is one data change to undo (`decide.ts` `DOMAIN_RULES`, `messages.ts`). The owner may overrule any of them.

| Q | Choice | Where | Reverse |
|---|---|---|---|
| 1 | Click per signature for every domain. The passphrase is asked only when the key is locked (user order 2026-12-19, decision 184); the former rule (passphrase per signature for what widens) is REMOVED, `decide()` has no passphrase field. What widens, kept for the summary mark only: `registration/v1`, `policy/v1` with at least one allow entry, `document/v2` of kind `policy`, `peer`, `self-registration`. The others (`requests-list/v1`, `revocation/v1`, `aliases/v1`, `notice-recipients/v1`, `document/v2` of the other kinds, a policy that allows nothing) do not mark widening | `DOMAIN_RULES`, `decide()` | Edit the table |
| 6 | No click-free grant for the 15 s `requests-list` pull on the extension route (`timerPull: false`): the page route keeps its timer, the extension route refreshes on a user action, one click per peer | `DOMAIN_RULES` | Set `timerPull` and add the batch of Q12 |
| 12 | "No automatic signing" holds for ALL domains, read-only included. No batch message in protocol v1: one `sign` message, one document, one summary | `MESSAGE_TYPES` | A `sign-batch` message is protocol v2 |
| 18 | `setKeepUnlocked` from the page keeps or shortens the window freely and needs a click in the extension window to lengthen it; the `extend` message of section 5 does not exist (review M5). Switching `signOnlyWithExtension` off has no message: extension UI only, passphrase and click (E1) | `decideKeepChange()` | Edit the function |

Other choices of the same step (all follow section 16, which wins over section 5):

- `status` answers `unlocked` only, no `expiresAt` (M4); `keep` is the chosen window, not the deadline.
- `sign` carries `label` (optional, 1 to 80 printable ASCII). It is returned apart as `pageLabel` and never enters the summary (M3).
- No raw-sign: 7 body domains, closed enum; `pair-secret/v2` and `unlock-check/v1` are refused as unknown domains.
- `document/v2` is signed sealed (`payload` is exactly `{ sealed }`): the summary shows kind, addressee, id, dates and says what is NOT shown (blind). Kind `admin-key-copy` is refused. Showing the inner content needs the E4 move of sealing into the extension (H4, H5).
- A policy summary never claims a diff: no trusted previous version exists, so every allow entry is marked as granted (M8). A list over the budget (30 items per list, default) shows `+N more ... not shown`, and `decide()` sets `requireFullView` when a granted item is hidden.
- The body of a `sign` message is refused above 64 KiB canonical, deeper than 16 levels, or with an unknown field anywhere: nothing signed is invisible to the validator, and every body field appears in the summary text (tested leaf by leaf).

### 17.1 Page side E3 (2026-12-09)

User rules recorded: a click per signature in an extension popup (D-ext-click-required); the passphrase is typed ONLY in the extension window, no page script or component ever has it.

- `ExtensionPort` (`dsl-lib-machine/src/lib/signer/`): `send(message)`, `detect()` with state `present | absent | unknown` and a named code. No message of the protocol has a field a passphrase could ride on: `parsePageMessage` refuses any extra field (tested for every type); `withSignerOrKey` throws if a passphrase reaches the extension route.
- `BodySigner` (machine-webcrypto `signed.ts`): the builders (`signPolicy`, `signNoticeRecipients`, `sealedPolicyDocument`, `sealedNoticeRecipientsDocument`, `buildDocument`) accept a `CryptoKey` or a `BodySigner`. The page checks every returned signature against the pinned admin key and that the signed body is the proposed one.
- Setting `signOnlyWithExtension`, default OFF, kept in `localStorage` for now (the spec keeps it in the extension; moves with E1). ON means no fallback: absent extension = blocking notice with the three unpacked-install steps and Check again; an action not yet wired = blocking notice (`withAdminKey` throws).
- Wired: the single Allow (dialog and the table that opens it). Not wired: batch, inline Allow, allowed edit, allow sets, approve, revoke, rename, aliases, notice recipients, remote requests, PassphraseSigner.
- Chrome failure signals are unverified (section 11): `chromePort.ts` names each branch.
- NOT done, conflicts with section 17 (`status` has no `expiresAt`, review M4): the page chip shows no countdown from the extension; exposing it needs your decision. User-defined durations set in the extension popup (persisted in extension storage, explicit maximum, timing code shared with `keyChipTime` / `KEEP_CHOICES`) belong to E1 and are not built; `KEEP_CHOICES` is already duplicated in `signer/messages.ts` and `adminKeyHolder.ts`, so a `typedCopies`-style test is needed when durations become extensible.

### 17.2 Extension E1 skeleton and E4 design (`packages/machine-signer-extension`, 2026-12-09)

Built, never loaded in a browser (no E5, nothing run in Chrome): MV3 skeleton with pure logic tested in node and jsdom. User rules applied: (a) the passphrase is typed only in the popup; the protocol has no field for it and the page never receives it; (b) every signature (and every pairing, and every lengthening of the window) needs a click in the popup on a summary built by `prepareSign` from the canonical body, carrying the digest of the request on screen; (c) same timing as the page, durations extensible by the user; (d) `status` has no `expiresAt` (the popup alone reads it).

Structure (all state in ONE place):
- Service worker (`glue/sw.ts`): stateless router. `onMessageExternal` -> `describeSender` (only what Chrome says) -> offscreen. Also serves the offscreen document's storage and "show the popup" calls (the offscreen document has no `chrome.storage`). A worker restart loses nothing.
- Offscreen document (`glue/offscreen.ts`): `createSignerCore` with the real clock and `unlockAdminKey`. Holds the non-extractable key, the idle timer and the single pending request. Offscreen reason `WORKERS` (no crypto reason exists; whether Chrome accepts the usage, and keeps the document alive: UNVERIFIED, E5).
- Popup (`glue/popup.ts`, `popupView.ts`): plain DOM, text only (no `innerHTML`, hygiene-tested), one request on screen, Sign disabled for 600 ms after first display (H3), passphrase fields cleared on send.
- `signerCore.ts`: the decisions. One request at a time (`busy`), at most 5 window opens per origin per minute (H2), request ends declined after 110 s, `status` = locked/unlocked only, `setKeepUnlocked` shorter or equal is free and longer needs a popup click (Q18), `lock` is free, unpaired origins get `not-paired`, key id must equal the pinned one, signature verified against the pinned public key before it is returned, "Ask every time" locks the key after the signature, the passphrase is asked only while the key is locked, widening or not (decision 184), a request that hides a granted item cannot be signed until "Show the full list".

Choices taken here (reversible, owner may overrule):

| # | Choice | Where | Reverse |
|---|---|---|---|
| E1-1 | Timing shared from `machine-webcrypto/src/signer`: `keepTiming.ts` (presets, custom durations, one source for `KEEP_CHOICES` of `messages.ts`), `keyHolder.ts` (adminKeyHolder with injected clock), `keyChipTime.ts` (BYTE copy of the page file). `timingParity.test.ts` fails when `adminKeyHolder.ts`, its `KEEP_CHOICES`, `formatCountdown` or `keyChipTime.ts` drift. The page still has its own copy (dsl-lib-machine not touched) | machine-webcrypto/signer | Make the page import the shared module, then delete the parity test |
| E1-2 | User durations: whole minutes, 2 to 240 (1 is a preset), at most 8, not a preset, set in the popup, saved in `chrome.storage.local`. Maximum 240 min = explicit bound of Extend too (longest choice). A page can only name the presets (`setKeepUnlocked` unchanged); `status.keep` reports the longest preset not longer than the user duration | `keepTiming.ts` constants | Change `MAX_CUSTOM_MINUTES` |
| E1-3 | AMENDED 2026-12-19 (user UX order, 17.7, decision 182): Q3 option 1. The page sends the ENCRYPTED key file in the `pair` message (read with `GET /admin-key`); the extension checks it without the passphrase and stores it in `storage.local` (AR-7 residual: same file as on disk, useless without the passphrase). The human types ONLY the passphrase. The popup file chooser and typed key id remain as the fallback for a `pair` message with no `keyFile`. T-112 and T-140 say so | `signerCore.ts`, `pairKeyFile.ts`, `popupView.ts`, `storedState.ts` | Back to the popup import (the 2026-12-09 text of this row, git history) |
| E1-4 | Pairing (M1): the human types the key id (compared with `machine status`) in the popup, imports the file, types the passphrase; the file must open and match the proposed id and public key. `signOnlyWithExtension` is a SEPARATE unticked box, off by default (spec 1A said on at pairing: changed by review M1). A second origin of the same key pairs with the passphrase only. A different key is refused (`wrong-key`) | `signerCore.approvePair` | Edit the default |
| E1-5 | Switching `signOnlyWithExtension` off needs the passphrase and a click (Q18); switching it on needs a click only. No page message can change it | `setSignOnly` | |
| E1-6 | Origin gate: top frame only (`frameId 0`), exact `http(s)` origin, paired origins exact match. The manifest list is a filter; origin is no authenticator on localhost (H8): the click is | `originGate.ts` | |
| E1-7 | Manifest built, never edited: `permissions` `offscreen`, `storage` only, no content script, no host permission, no web-accessible resource; `--origin` is mandatory (no default, loud) | `manifest.ts`, `scripts/build.mjs` | |

E4 design (NOT built, decided by H5): `buildApproval` and `buildDistribution` move whole into the extension. Reason: they sign registrations AND derive pair secrets from caller-chosen members AND seal; a "derive and return" endpoint is a signing oracle (H5). Needed first: the protocol gets two message types (`approve-candidacy`, `distribute`) whose payloads are the INPUTS of those builders (candidacy, recipients, current registrations), a summary of N distributions (extension of `summary.ts`), and the extension seals inside (this also closes H4 for `document/v2`: the inner content becomes showable). The page keeps pure body builders only. Cost: M, as in section 7.

NOT built here: the E1 items that need a real Chrome (everything in the glue is unverified: `getContexts`, offscreen `WORKERS`, `action.openPopup` without a gesture, worker keep-alive, external-message failure signals), E5 tests, lock when the last allowed-origin tab closes (M4), clock/nonce ownership (M2), unpair or reset (Q16), `EXTENSION_ID` and the page `ExtensionPort` wiring (the id needs the manifest `key`, which needs a public key chosen by the owner and a check in Chrome that the derived id matches; the page also needs the build origin list), the file-chooser import (paste only), a "Pair" button flow on the page, the badge-only fallback when the popup cannot open.

### 17.3 Extension id, pairing steps, one timing copy, remaining flows (task 274, 2026-12-09)

Built, never run in a browser (no Chrome opened, no E5):

- Extension id: `machine-webcrypto/src/signer/extensionKey.ts` holds the committed RSA public key (manifest `key`) and the id derived from it (sha256 of the DER key, first 16 bytes, hex 0-f written a-p, `extensionIdFromPublicKey`); `extensionId.test.ts` pins key -> id. The private half was generated by `machine-signer-extension/scripts/generate-extension-key.mjs` and discarded (not needed to load unpacked; the script refuses to overwrite: a new key is a new id and breaks every pairing). `scripts/build.mjs` always puts the key in the manifest (`--key` removed); the page `signerRoute` uses `EXTENSION_ID`. UNVERIFIED: that Chrome shows exactly this id for the built folder (the install steps tell the user to compare and what to do if it differs).
- Page side (`lib/signer/guide.ts`, `pairing.ts`, `ExtensionPairPanel`): the install steps name the build command with THIS page address as the only `--origin` (the origin list is fixed at build time: another address needs another build); extension present but `status.paired === false` shows "Pair the extension" (one `pair` message with the pinned key id and public key; the key id is deliberately NOT shown on the page: the human compares the extension window with `machine status`). Steps and notice say what depends on real Chrome (the window may not open from a page message: then the toolbar icon).
- Timing: ONE copy. `adminKeyHolder.ts` is a wrapper over `createKeyHolder` (real clock, `pagehide`), `KEEP_CHOICES` is `KEEP_PRESETS`, `keyChipTime.ts` of the page re-exports the shared one. `timingParity.test.ts` removed, replaced by the import test `dsl-lib-machine/src/lib/timingShared.test.ts`. The page offers presets only; user durations stay the extension's.
- Flows on the extension route (setting ON), page passphrase never shown: single Allow, batch Allow, inline Allow (`InlineAllowForm`), allowed edit, allow sets, notice recipients, revoke, aliases, rename of the admin machine itself, remote requests (person-started pull). N signatures = N popups, each from the canonical body, none batched (protocol 1 has no batch message, Q12). For this, an approved signature no longer counts against the 5 opens per minute of H2 (a flow of N documents works, a page that only floods is still stopped: refused, closed and expired requests count). Setting ON also: `readAdminKeyHint` never reads the key file; the 15 s timer peeks and never signs (Q6); a signed pull is one-shot (the timer's next peek replaces it).
- Fails loudly, listed: approve a candidacy and rename of ANOTHER machine (they derive pair secrets from the admin key: a derive-and-return endpoint is a signing oracle, needs E4 messages `approve-candidacy` / `distribute`), `PassphraseSigner` (a generic component that types the passphrase in the page and keeps the key in the page). The panels show a blocking notice and no passphrase field.

### 17.4 E4 operations, durations, reset (task 277, 2026-12-09)

Built, never run in a browser (no Chrome opened, no E5). Every row is a reversible choice.

| # | Choice | Where | Reverse |
|---|---|---|---|
| E4-1 | `approve-candidacy` and `distribute` are types of protocol version 1, not 2: the protocol never shipped. An older build answers `unknown-type` and the page says "update the extension". After the first release a new type is a new version | `signer/messages.ts`, `bodySigner.ts` | Bump `SIGNER_PROTOCOL_VERSION` |
| E4-2 | Payloads are the INPUTS of `buildApproval` / `buildDistribution`. No time, validity or passphrase field: the extension clock fixes serial and dates, approvals have no expiry. The extension derives and seals; no message returns a derived secret, so there is no signing oracle | `signer/operations.ts` | - |
| E4-3 | Before any window opens, every signed input (subject, peers, notice list, aliases) must verify with the pinned admin key (`bad-signature`), so a page cannot pick an identity key to seal pair secrets to | `prepareOperation`, `distributionBuilder.ts` | - |
| E4-4 | The popup summary shows candidate, admin machine, serial and dates, every peer told, lists, aliases, document count and the security code computed in the extension (compared with the candidate screen). At most 40 other machines per message, all shown | `summarizeApproval`, `MAX_DISTRIBUTE_PEERS` | Change the constant |
| E4-5 | Both operations widen: a click each; the passphrase only if the key is locked (decision 184, was: every time). Approve and the follow-up `distribute` therefore need ONE unlock | `DOMAIN_RULES` | Edit the table |
| E4-6 | The page checks every reply before posting (`readApprovalReply`, `readDistributionReply`): signatures against the pinned key, addressees against the request, no repeated id. Failure is `bad-reply`, nothing posted | `signer/operationReplies.ts` | - |
| E4-7 | `BodySigner.operations` (`approveWith`, `distributeWith`) carries both; `requireLocalKey` and the E4 blocking notice are gone; the approve panel has "Approve with extension" | `operationSigner.ts`, panels | - |
| D-1 | Durations were already persisted in `chrome.storage.local` (validated on every read). Added: restart round-trip tests, a `damaged-state` answer shown on the page and popup instead of "key holder did not answer" | `signerCore.ts`, `routers.ts`, `popup.ts`, `port.ts` | - |
| Q16 | Reset is extension-only, no CLI command: the key file stays on disk so re-pairing always recovers, and a CLI path would let an agent of the same user clear the state. `Unpair` (confirm, no passphrase) erases pairing, key copy, origins, sign-only and locks, KEEPS durations. `Erase the extension's data` (shown when stored data is damaged) erases everything. No passphrase: a reset only removes the power to sign | `signerCore.reset`, `popupView.ts` | Require the passphrase for `unpair` |

NOT done: any run in Chrome (E5); the sign-only hint is still in page localStorage; no summary diff for peers already informed; `PassphraseSigner`.

### 17.4 First run in real Chrome: offscreen failure and icon (2026-12-11)
- PROVEN (Chrome 158, headless via CDP, `Extensions.loadUnpacked`): an offscreen document has NO `chrome.runtime.getManifest` (only messaging: `id`, `getURL`, `sendMessage`, `onMessage`, ...). `offscreen.js` threw at load, registered no `onMessage` listener, and every message died with "Receiving end does not exist" (page: "could not start its key holder"; popup: "key holder not reachable"). `createDocument` itself succeeded. After the fix the same run answers `view`.
- Fix: the version is baked in at build (`define __EXTENSION_VERSION__`); the offscreen listener is always registered and answers a start failure with its real cause (`offscreenGlue.test.ts` runs the real bundle against the reduced API).
- Found on the way, fixed: the popup opened before any page message (or after a browser restart) found no offscreen document. The popup now asks the worker (`machine-signer-ensure`) to create it and repeats the call once (`callWithEnsure`).
- Icons: `icons/icon-{16,32,48,128}.png` from lucide `fingerprint` (ISC), white on `#2563eb`, made by `scripts/make-icons.mjs` (headless Chrome canvas), committed; `manifest.icons` and `action.default_icon`; the build copies them and fails if one is missing.

### 17.5 Pairing form guide and file chooser (2026-12-19)
- UX only; E1-3 stands (the encrypted key file is imported in the popup, stored in `storage.local`; the human types the key id, the passphrase is typed only in the popup).
- The form opens with a 3 step guide (run `machine status` and compare the id; choose `admin.key.json` from `_secrets_` of the config folder; type the passphrase, press Pair). The proposed id is selectable, monospace.
- The key file is chosen with a file chooser (`.json`) and read in the popup with `FileReader`; the name is shown, the content never. The paste box stays as a collapsed fallback. A file that is not JSON or not an encrypted admin key (version, kdf, cipher) is refused in the popup with cause and fix, before any passphrase is involved.
- Refusals of `approvePair` are drawn next to their field: `key-id-mismatch` at the id, `wrong-passphrase` at the passphrase, `wrong-key`, `key-file-needed`, `key-file-too-large` at the file. What was typed or chosen is kept (the passphrase is not).
- Not verified in a real Chrome (jsdom tests only).

### 17.6 Extension version, CalVer (2026-12-19)
- Scheme `<date>-<counter>-<hash8>`, same family as the repo builds: `2026.12.19-415-06297457`. Date and counter come from git (last commit and number of commits touching the extension sources, tests excluded); the hash covers the source files on disk (tests excluded, CRLF normalised), so an uncommitted edit changes it. Sources: extension `src`, `scripts`, `icons` and `machine-webcrypto/src`.
- One derivation, `packages/machine-signer-extension/scripts/sourceVersion.mjs`, used by `scripts/build.mjs` and by the module. No manual bump.
- Chrome manifest: `version` = `year.monthday.counter` (`2026.1219.415`, monotonic, counter <= 65535, else the build fails), `version_name` = the CalVer. `status.extVersion` and the popup footer ("Machine signer <version>", also named in the reload hints) carry the CalVer. `pair` and `sign` replies do not (not needed: the page reads `status`).
- No git: the build fails with the cause and the fix `--build-version <CalVer>` (validated); never a default version.
- Expected version: `GET /extension-install` returns `expectedVersion`, computed at each request from the repository sources found above the module (same function as the build, loaded from the repo). No generated constant, so it cannot drift. No repository found or git failing: no `expectedVersion`, a `versionProblem` (cause and fix); the page then shows no alarm.
- Page (`ExtensionStatus`, pure `classifyExtensionVersion`): same = "Paired" (version in the tooltip); older (date, then counter), same number with other sources, a non-CalVer version or none reported = badge "Outdated" (warning, both versions or the reason in the tooltip) and an Update fold (rebuild command with absolute paths, reload in `chrome://extensions`, Check again, which also asks the module again); newer = "Paired" with a tooltip saying so. Pair and sign still work when outdated; an unpaired outdated extension shows "Outdated extension: update it first, then pair." before Pair.
- Not verified in a real Chrome or a running module (unit and jsdom tests, real git in a temp repo).

### 17.6a Clock bound handshake (D-240-1, MACH-240)
- `status.clockBound: true` = the build refuses a body dated outside its own clock bound (`clockBound.ts`). Absent or false = Outdated for every dated domain: Sign buttons are disabled, and the signing flow (`withExtensionSigner`) asks `status` again and refuses before any signing request. The CLI still signs.

### 17.6b Outdated extension warning (user order 2026-12-20)
- Capability check, independent of the module: `status` carries `protocols: [1, 2]` (2 = sign-many). A build that reports none or lacks 2 is Outdated, even when the module gave no `expectedVersion` or the CalVer matches. Order in `classifyExtensionVersion`: no/odd version, then capability, then CalVer comparison.
- Outdated shows a warning block in `ExtensionStatus` (every page that signs) without any click: `Outdated signer extension: <installed vs expected, or the missing capability>.` and `Fix: rebuild it with the command below, then reload it at chrome://extensions.` The Update fold with the exact rebuild command is open by default; the Update button hides it.
- `bad-version`/`unknown-type` refusals of a signing action name the fix: rebuild with `build.mjs --origin <page> --out <folder>` (exact command under Update), reload at `chrome://extensions`. Still no per-document fallback.
- Needs the extension rebuilt to report `protocols`; until then every installed build reads as Outdated (intended, they lack it).
- Not verified in a real Chrome or browser (jsdom tests only).

### 17.7 Pairing is one human step: the passphrase (user order 2026-12-19, decision 182)
- Flow: Pair on the page reads the encrypted key file with `GET /admin-key` (sensitive route, the PIN may be asked) and sends `{v:1,type:'pair',adminKeyId,adminPublicKey,keyFile}`. The extension checks the file before any window opens, without the passphrase (`pairKeyFile.ts`): at most 64 KiB, JSON envelope (version 1 or 2, kdf, cipher, public key of 32 bytes). It computes the key id from the file's public key and requires it to equal BOTH `adminKeyId` and `adminPublicKey`; else it answers `key-file-mismatch`, `bad-key-file` or `too-large` (cause and fix), shows nothing, stores nothing. The window shows one line (the id), the passphrase field, the optional sign-only box, Pair and Refuse. After Pair, `unlockAdminKey` proves the header against the private key; a wrong passphrase is said at the passphrase field.
- Fallback kept: a `pair` message with no `keyFile` (an older page) still shows the 3 step guide, the key id field and the file chooser (17.5). A second origin of an already paired key reuses the stored file (no `keyFile` needed, none asked).
- What typing the key id protected against: a page proposing an attacker key (id and public key) so the human pairs the extension with it. It was already partly redundant (the file the human chose had to give the proposed key, else `wrong-key`), and it is redundant now: the id is computed from the file, so a proposal that does not match the file is refused by the extension, and a proposal that does match carries a file the page chose.
- What remains, said plainly: a page can send an attacker file (own key, encrypted under a passphrase the attacker knows) with a matching proposal. The window opens (the human sees the origin and the id, no longer typed). The human's passphrase opens it only if it equals the attacker's: a different passphrase gives `wrong-passphrase`, nothing stored. Consequences if it does open: (a) the extension holds the attacker's key, not the human's; signatures made with it are valid for nobody the human controls (the page pins the human's key and refuses another, `assertPinnedKey`; the extension refuses a `sign` for another id, `wrong-key`); (b) the extension refuses the real key until Unpair (nuisance, no right gained); (c) the attacker page learns, by the pairing result, that the typed passphrase equals its guess: one guess per human typing, bounded by the open rate limit (5 per minute) and by the human needing to type. A passphrase reused from elsewhere that the attacker knows is the one case where this is not hypothetical: the human then pairs the attacker key by typing a familiar passphrase. The line shows the id and says it is the one `machine status` prints; the check by eye is no longer forced.
- A swapped header (a page changes the public key of the user's real file): the public key is in the authenticated header (AAD), so the unlock fails as `wrong-passphrase` (safe, the message is the generic one).
- Exposure: the page already reads this encrypted file to unlock in the browser; sending it to the extension adds no reader (the message goes to the extension through the origin gate, 64 KiB bound). The passphrase is typed only in the popup and no field of any page message can carry it.
- Not verified: Chrome later than 158, a real install (the proof is a copy of the build in headless Chrome 158 with a throwaway key).

### 17.8 Toolbar icon shows the lock state (user request 2026-12-19)
- Unlocked = the normal blue icon; locked or not paired = a grey copy. Tooltip: `Machine signer <CalVer>: locked|unlocked`.
- The grey `icons/locked-{16,32,48,128}.png` are generated by `scripts/build.mjs` from the committed icons (`scripts/greyPng.mjs`, node:zlib only, deterministic: luminance pulled toward mid grey, alpha kept); never committed.
- Decision is the pure `lockAppearance(unlocked, version)` (`src/lockIcon.ts`); the worker applies it with `action.setIcon` / `setTitle`.
- Source of truth is the core in the offscreen document: `onLockState` fires on every change of the key holder (unlock, Lock now, expiry timer, unpair, pairing that unlocks), and the glue sends `machine-signer-lock-state` to the worker. At worker start the worker asks the holder for a `view` (creating the offscreen document if needed); a lock state message arriving first wins.
- Failures are loud: a failed `setIcon` / `setTitle` or an unreadable state at start logs `console.error` with the cause and the fix. `hygiene.test.ts` now allows `console.error(`machine signer: ...`)` in `glue/sw.ts` and `glue/offscreen.ts` only (hard rule 8 stands elsewhere: no passphrase or key reaches them).
- Proven in headless Chrome 158 (copy of the build, throwaway key): `action.getTitle` and the `setIcon` calls follow unlocked, Lock now, unlocked, unpair (start: locked; pairing unlocks the key).
- Not verified: the real toolbar rendering of the grey icon, the auto-lock expiry and a worker restart while unlocked in Chrome (unit tests only).

## 18. Popup wall of a long policy (user report 2026-12-19)

Built (decision 184 session): the popup shows ONE headline (`<title>: grants N items`) and the full text inside a fold `Full text (N lines)`, closed from 9 lines; Sign and "Show the full list" stay outside the fold; the full text is one click away before signing.

BUILT (user go 2026-12-19, reversible): a baseline so the summary says what changed.

- Baseline = the last policy THIS extension signed for a target, kept in `storage.local` (`baselines[target] = { body, signedAt }`, the verified signed body; at most 20 machines, oldest dropped). Nothing a page sends is read (a `baseline` field in a message is ignored; test).
- Used only if `body.target` and `body.adminKeyId` equal the stored ones and `body.baseVersion` equals the stored version; else the full list, and the popup says why ("no baseline: showing everything" and the cause in the fold).
- Entry identity = canonical JSON of the entry, per list (defaults, or one peer). A longer lifetime, another input or a move to another list is a NEW entry (widens) plus a removed one.
- Popup headline: "Adds N commands on machine <8 hex>, removes M, K unchanged (compared with version V signed here)", plus "; N other rights widened" when a peer list is dropped or a block is lifted. Full text stays in the fold (unchanged lines tagged "(unchanged since version V)").
- Stored state is schema v2 (`baselines`); v1 is read as v2 with none; a damaged baseline is a loud `damaged-state`. `unpair` and `erase` remove all baselines. A baseline that cannot be saved is shown as an alert in the popup (`baselineProblem`); the signature is not withdrawn, the next policy shows the full list.
- Holes found while re-checking against the threat model, now handled:
  - Dropping a peer's own list makes that peer fall back to the default list: it widens without any added command. Shown and counted as "other rights widened".
  - Removing a deny entry widens (the command can run again). Same treatment.
  - Two different lists signed under the same version (the first never applied, or a backup restore): the machine holds one, nobody knows which. The baseline is DROPPED, not replaced.
- Residual, NOT closed: a list signed here but never applied, then a CLI edit that takes the same version number (different content), makes "unchanged" understate. The headline names the compared version and the full text is one click away. Only the display is affected; the signed body is always complete.
- Not checked: whether the daemon resets a `maxCalls` counter when an identical entry is re-signed (the summary treats it as unchanged).
- Proven in headless Chrome 158 with a throwaway key (`.claude/scratch/p385/probe.mjs`, shots in Temp/p385-shots): unlocked = no passphrase field; first policy (124 commands) = "no baseline" headline; the next with 3 more = "Adds 3 commands ... 124 unchanged"; locked = passphrase field. Not verified: real toolbar Chrome, user's real daemon.

### 18.1 Gestures of the signing flow (task 376, user order 2026-12-20)

Rule kept (decision 184): a signature needs ONE click or key press in the extension window (the only confirmation a page cannot forge); the passphrase is typed only there, and never asked while the key is unlocked.

Built:
- Locked: passphrase and Sign are on the SAME card (no unlock screen first). The field has the focus on arrival; Enter signs (ignored while the 600 ms read delay runs; what was typed stays).
- Unlocked: Sign gets the focus once it can be pressed; Enter or Space signs. An auto-repeated Enter or Space (key still held from the page) never presses Sign.
- After Sign or Refuse: the window says "Signed. Nothing else to do." (or "Refused. Nothing was signed."), then closes itself after 1.5 s. A new request meanwhile keeps it open and drops the old message. A refusal of the core keeps it open with its error.
- Card keeps: kind, origin, label (untrusted), headline, full text, [WIDENS] marks, reasons that ask for an action (sealed part, hidden items). Removed: "(written by the extension, not by the page)", "This signature grants no right" and the widening reminder (the first reason of `decide`, pinned by a test), and the Keep/Sign-only/Unpair folds while a request is on screen.
- Pairing form: passphrase focused, Enter pairs (when no key file is asked).
- The window reads the core every 250 ms (was 1 s): a second request shows at once.
- Window opening (worker, `showSigningWindow`): popup already open -> nothing more (focus its window); else `action.openPopup`; else a small `windows.create` popup window with the same page; else badge "1" plus a console error with the causes and the fix. The badge is cleared when the request is answered (offscreen -> worker `clear`). Before: only `openPopup`, then the badge "1", which was never cleared.

Gestures from the page click to the signature (headless Chrome 158, real input events, throwaway key; page click counted):

| Case | Before | After |
|---|---|---|
| a. locked | page click, click field, type, click Sign (4) | page click, type, Enter (3) |
| b. unlocked | page click, click Sign (2) | page click, Enter (2, no mouse) |
| c. two in a row | 2 + 2 | 2 + 2, no mouse |
| d. batch, N awaited signs | 2 per item | 2 per item |
| d. batch, N concurrent signs | 1 signed, N-1 refused `busy` | same |

Not built: a queue of concurrent requests (they are refused `busy`, the page must await). One confirmation for N signatures: section 19.
Not verified: a visible Chrome (the real toolbar popup: whether `openPopup` is accepted without a focused window; in headless it resolved, and once rejected "Failed to open popup."), the fallback window without a forced refusal, Chrome later than 158.

## 19. sign-many: one click per user action (user order 2026-12-20, D-ext-sign-many)

Problem: Allow of 3 commands took 4-5 clicks (policy, sealed copy, notice list, its sealed copy, per machine).

Protocol 2, one message `sign-many` (`{ v: 2, type: 'sign-many', adminKeyId, items, label? }`); every other type stays protocol 1 (`sign` unchanged; v1 on sign-many or v2 on another type is `bad-version`). An extension without it answers `bad-version`/`unknown-type`: the page says "update the extension"; there is NO fallback to one click per document.

Items (at most 60, 1 MiB canonical):
- `sign`: `{ domain, body }`, validated exactly like a `sign` message.
- `seal`: a sealed inbox document the EXTENSION builds after signing: `docKind` `policy` or `notice-recipients`, `to`, `recipientIdentityPublicKey`, and `of` (index of an EARLIER `sign` item of the matching domain; a policy must be sealed to its own target) or `signed` (a stored notice list, verified with the pinned key before any window). Reason: the body of a seal depends on the signature it seals (and on a random seal), so a page cannot propose it.

Window (not a wall): ONE headline built from the bodies (`Allow 3 commands on machine <8 hex>`, or `Adds N ... removes M` against the stored baseline), the commands one per line (cut at 100 chars, at most 8, then "+N more"), each distinct reason once, [WIDENS] mark, Sign. Every document (signatures and seals) is in ONE closed fold `Details (N documents)`. The page label stays apart as untrusted. A granted item that is not on screen still requires "Show the full list".

Rules: one Sign click (Enter when focused) signs all; the passphrase only while the key is locked, only in the popup; Refuse or timeout refuses all and returns nothing; a failure in the middle returns nothing; same 600 ms delay, digest on the click (digest covers every item and the extension clock, never the label), busy and rate limit as `sign`; each signed policy becomes the baseline of its machine. The page checks every result against the pinned key (body unchanged, signature, sealed document kind/addressee/signature). The sealed content is built by the extension from what the human read, so it is no longer "blind" (before: a sealed document was signed on its kind, addressee and id only).

Gestures (design, not measured in Chrome): Allow of N commands on one or many machines = page click + one Sign (2, or 3 with the passphrase).

Page flows on sign-many: single Allow with an inbox delivery, batch Allow (N machines = one click), Allowed edit, allow sets, remote requests pull (2+ peers). A single document (install delivery, one peer) still uses v1 `sign`.

Not converted, still one click per document or operation:
| Flow | Why |
|---|---|
| approve, rename | an E4 operation, then `distribute` built from its output: needs a combined extension operation |
| revoke, aliases | they seal `revocation` / `aliases` documents, which a seal item does not allow yet |
| notice recipients | expressible (list + seals), not done: the builder's per-recipient failure handling would be duplicated page-side; move it into machine-webcrypto first |

Not verified: a real Chrome popup (fit without scrolling is argued from the DOM order, `check:layout` not run), the real service worker, a real passphrase unlock.

## 20. Extension older than the page (MACH-203, user order 2026-12-24)

- `status` reports `domains` (the build's `SIGNER_DOMAINS`). A build with no `domains` is read as the 7 domains that predate the field, never as complete.
- The page checks `status` before any click (`extensionReadyIn`, one place for every Sign button and auto-sign). Missing domain or no protocol 2: no clickable Sign, banner "Your signer extension is out of date (build X, needed Y)".
- Fix without a terminal: `POST /extension-refresh` (write route, module header, body `{ origin }`) rewrites `<configDir>/signer-extension` from the prebuilt extension embedded in the module (built by `build.mjs` with a placeholder origin at packaging; origin patched at refresh, origins already allowed kept), or from the repository in a dev checkout. Left to the person: Reload on chrome://extensions, then Check again.
- `unknown-domain` from an old build is shown in plain words; the raw text sits under "Show more".
- Not done: the CLI updater does not refresh the folder by itself (only the page button does); the check covers every domain of the page, not per action.

## 21. Signing window UX (user order 2026-12-30)

No security change: each policy signature keeps its explicit click, the passphrase stays typed in the popup.

- The extension-side setting `signOnlyWithExtension` is removed (`setSignOnly`, pairing checkbox, `status` field): no page code read it. This supersedes its mentions above (1A, section 2, Q16, Q18, E1-4, E1-5). The page's own `localStorage` hint (`machine.signOnlyWithExtension`) stays. Older stored data is accepted and the field dropped.
- A single policy is sent as `sign-many` with one item: commands and widening risk show above Sign, without opening a fold. An extension without protocol 2 now reports "older than this page" for a single policy too.
- A policy-read window says "Next: review and sign", its button is "Unlock" when the passphrase is needed, and it stays open after signing.
- Approving a machine starts the extension signature by itself, with Cancel enabled.
- During the 600 ms delay the Sign button says "(ready in a moment)"; an Enter pressed then is answered "Not signed", never dropped silently.
- Not verified: a real Chrome popup.

## 22. Default route, review of a change, Refuse (MACH-338, user test 2026-12-31)

Supersedes 17.1 (default OFF), 18 ("Nothing a page sends is read", entry identity) and 19 (at most 8 lines) where they differ.

- `machine.signOnlyWithExtension` is ON by default when the extension is installed and paired; a switch-off is stored (`'0'`). Before `status` answers, ON if the browser exposes `chrome.runtime.sendMessage`. Installed but unpaired: the passphrase field, with a line saying why.
- A `sign-many` policy item may carry `previous` (`{ body, signature }`, the list signed before). Sent only to a build whose `status` says `previousPolicy: true`.
- The extension trusts `previous` only if the pinned key verifies it and target, `adminKeyId` and `version == baseVersion` match; else its stored baseline. Sent and stored differing at the same version: no comparison.
- With a comparison, every change is a line above the fold (added, removed, `old -> new` lifetime and limits); unchanged entries are folded and counted; no cap hides a change. A loosened lifetime or limit is marked widening.
- Without one, the full listing and one line `Not compared with the previous list: <cause>.`
- A deliberate Refuse is the single neutral line `Refused. Nothing was signed.`, not recorded as a failed admin action (decision 125 covers failures). Timeout and reset stay errors.
- Residual: when the stored baseline was dropped on a conflict, a page may supply either of the two genuinely signed lists of that version; only the display is affected.

## 23. Less verbose signing (MACH-338, decision 213)

No security change: passphrase typed only in the popup, one Sign click per signature, delays and guards unchanged.

- Allowed page: the Lifetime cell is a select (current, Once, 15 min, 1 hour, 1 day, Permanent, Custom...); picking one, or a batch bar lifetime, sends the signature to the extension with no page dialog. The page shows `Waiting for the extension...` with Cancel.
- The page dialog opens for: Custom; extension off, unpaired, outdated or without `previousPolicy`; any failure (its error shown, sign-on-copy offer kept). Delete always opens it.
- Safer mode (decision 98): no "I understand" tick on the direct path; the popup click is the explicit step.
- Popup: the headline always names the machine; the page label (`Change lifetime on X`, `Delete on X`) is shown above it, marked `From the page, untrusted` (supersedes "in the fold" of section 19); no "A page asks to sign" heading; the widening line is `Widens rights.`.
