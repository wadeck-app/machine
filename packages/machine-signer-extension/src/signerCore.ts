import {
  EXTENSION_DEFAULT_KEEP,
  KEEP_PRESETS,
  POLICY_DOMAIN,
  POLICY_READ_DOMAIN,
  MAX_CUSTOM_DURATIONS,
  MAX_CUSTOM_MINUTES,
  MIN_CUSTOM_MINUTES,
  adminKeyHint,
  canonicalize,
  createKeyHolder,
  decide,
  decideKeepChange,
  executeMany,
  executeOperation,
  keepChoices,
  keepMs,
  parseCustomMinutes,
  parseKeep,
  parsePageMessage,
  prepareMany,
  prepareOperation,
  prepareSign,
  refusalReply,
  signBody,
  summarize,
  verifyBody,
  type HolderClock,
  SIGNER_DOMAINS,
  SIGNER_PROTOCOL_VERSION,
  SIGNER_PROTOCOL_VERSION_MANY,
  type ManyView,
  type PreparedMany,
  type KeepChoice,
  type KeepOption,
  type KeepSetting,
  type PreparedOperation,
  type Json,
  type SummaryDomain,
  type PageMessage,
  type SignDecision,
  type SignManyPageMessage,
  type SignReply,

  type SignPageMessage,
  type StatusReply,
  type Summary,
  type UnlockedAdminKey,
} from '@wadeck-app/machine-webcrypto';
import type { PolicyBody } from '@wadeck-app/machine-core';
import { checkBodyClock } from './clockBound.js';
import { checkSender, isOriginPaired, type SenderLike } from './originGate.js';
import { inspectKeyFile } from './pairKeyFile.js';
import { EMPTY_STATE, MAX_BASELINES, StoredStateError, parseStoredState, type StoredState } from './storedState.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// The brain of the signer extension: every decision, with no chrome API in sight (the glue passes the clock, the storage, the unlock and the "open the
// window" call). It lives in the offscreen document, next to the unlocked key (the service worker only routes), so a restart of the worker loses nothing.
//
// Rules it enforces (user rules of 2026-12-09, spec browser-signer-extension.md sections 16 and 17):
//  - the passphrase comes ONLY from the popup (`unlock`, `approve`, `approvePair`): no message of a page has a field for it, nothing here stores,
//    logs or returns it;
//  - EVERY signature waits for `approve` from the popup, on a summary built from the canonical body (prepareSign), and the click carries the digest of that body;
//  - `status` never contains the expiry (review M4).

/** The delay between the first display of a request and the moment Sign is accepted (review H3: a render that just changed cannot be clicked through). */
export const ENABLE_DELAY_MS = 600;
/** How long a request waits for a human, a little under the 120 s the page waits. */
export const PENDING_TIMEOUT_MS = 110_000;
/** At most this many windows opened for one origin per RATE_WINDOW_MS (review H2). */
export const MAX_OPENS = 5;
export const RATE_WINDOW_MS = 60_000;
/** What the Extend buttons of the popup add (+5 min, +1 h); still bounded by the longest keep choice. */
export const EXTEND_MINUTES = [5, 60] as const;
const MAX_KEY_FILE_BYTES = 64 * 1024;

export interface SignerStorage {
  /** The raw stored value, `undefined` the first time. */
  load(): Promise<unknown>;
  save(state: StoredState): Promise<void>;
}

export interface SignerCoreDeps {
  clock: HolderClock;
  storage: SignerStorage;
  /** `unlockAdminKey(file, passphrase, { extractable: false })` in production. Throws on a wrong passphrase or a damaged file. */
  unlockKey: (keyFile: string, passphrase: string) => Promise<UnlockedAdminKey>;
  /** Make the popup visible (open it, or raise a badge when the browser refuses): the core never opens anything itself. */
  requestAttention: (reason: 'sign' | 'pair' | 'keep-change') => void;
  /** The request on screen was answered, refused or timed out: whatever `requestAttention` raised (the badge of a window that could not open) goes away. */
  clearAttention?: () => void;
  extVersion: string;
  newId: () => string;
  /** Called with the new state at every CHANGE of the lock (unlock, lock now, expiry, unpair): the glue shows it on the toolbar icon. */
  onLockState?: (unlocked: boolean) => void;
}

export type CallResult = { ok: true; message?: string } | { ok: false; code: string; message: string };
type Refusal = { ok: false; code: string; message: string };

export interface SignPendingView {
  kind: 'sign';
  id: string;
  origin: string;
  /** The click must carry it (review H3). */
  digest: string;
  domain: SummaryDomain;
  summary: Summary;
  decision: SignDecision;
  pageLabel: string | null;
  needsPassphrase: boolean;
  /** True when everything signed only reads (policy-read): the step before the signature, not the end of the action. */
  readOnly: boolean;
  /** Epoch ms from which Sign is accepted. */
  enabledAt: number;
}
/** ONE request for every document of one user action (protocol 2): one headline, the commands, the technical documents in a fold. */
export interface SignManyPendingView extends ManyView {
  kind: 'sign-many';
  id: string;
  origin: string;
  digest: string;
  /** Each distinct reason once; the first one says whether the whole action widens. */
  reasons: string[];
  requireFullView: boolean;
  pageLabel: string | null;
  needsPassphrase: boolean;
  /** See SignPendingView.readOnly. */
  readOnly: boolean;
  enabledAt: number;
}
export interface PairPendingView {
  kind: 'pair';
  id: string;
  origin: string;
  adminKeyId: string;
  adminPublicKey: string;
  /** False when the page offered the (checked) encrypted key file, or the extension already holds it (a second origin of the same key): then neither the key file nor the key id is asked. */
  needsKeyFile: boolean;
  digest: string;
  enabledAt: number;
}
export interface KeepChangePendingView {
  kind: 'keep-change';
  id: string;
  origin: string;
  from: KeepSetting;
  to: KeepChoice;
  digest: string;
  enabledAt: number;
}
export type PendingView = SignPendingView | SignManyPendingView | PairPendingView | KeepChangePendingView;

export interface PopupView {
  v: 1;
  now: number;
  paired: boolean;
  keyId: string | null;
  origins: string[];
  /** The hint of the key file (decision 57), shown before the passphrase. From the stored copy only, never from a page. */
  hint: string | null;
  unlocked: boolean;
  /** For the popup only: a page never receives it. */
  expiresAt: number | null;
  keep: KeepSetting;
  options: KeepOption[];
  customMinutes: number[];
  limits: { minMinutes: number; maxMinutes: number; maxCount: number };
  pending: PendingView | null;
  /** The last baseline that could not be saved (cause and fix), shown at the top of the popup until the next one is saved. Null when all is well. */
  baselineProblem: string | null;
}

interface Pending {
  id: string;
  origin: string;
  resolve: (reply: unknown) => void;
  timer: unknown;
  shownAt: number | null;
  approving: boolean;
  /** When it was counted against the rate limit of its origin (refunded when the human signs it). */
  countedAt: number | null;
  data:
    | { kind: 'sign'; message: SignPageMessage; digest: string; summary: Summary; decision: SignDecision; pageLabel: string | null; baseline: BaselineChoice }
    | { kind: 'operation'; prepared: PreparedOperation }
    | { kind: 'many'; prepared: PreparedMany }
    | { kind: 'pair'; adminKeyId: string; adminPublicKey: string; offeredKeyFile: string | null }
    | { kind: 'keep-change'; to: KeepChoice };
}

/** What the summary of a policy is compared with: the stored baseline, or the reason there is none. Never anything a page sent. */
type BaselineChoice = { baseline?: PolicyBody; noBaselineReason?: string };
/** Other domains have nothing to compare with. */
const NO_BASELINE_NEEDED: BaselineChoice = {};

/** The baseline for `body`, only if THIS extension signed it for the same machine and admin key and it is the version `body` is edited from (section 18). */
function chooseBaseline(st: StoredState, body: PolicyBody): BaselineChoice {
  const kept = st.baselines[body.target];
  if (kept === undefined) {
    return { noBaselineReason: 'this extension has not signed a policy for this machine, or it signed two different lists under the same version number (then it cannot know which one the machine holds)' };
  }
  if (kept.body.adminKeyId !== body.adminKeyId) {
    return { noBaselineReason: `the last policy signed here for this machine was signed by another admin key (${kept.body.adminKeyId})` };
  }
  if (kept.body.version !== body.baseVersion) {
    return { noBaselineReason: `the last policy signed here for this machine is version ${kept.body.version} but this one is edited from version ${body.baseVersion} (changed from the command line or another browser?)` };
  }
  return { baseline: kept.body };
}

/**
 * What a policy of `sign-many` is compared with. `previous` comes from the page and is used ONLY if its signature verifies with the pinned key and it is this machine,
 * this admin key and the version `body` is edited from. Otherwise the list signed here; otherwise nothing, with the reason.
 */
async function choosePrevious(st: StoredState, adminPublicKey: string, body: PolicyBody, previous: { body: Record<string, Json>; signature: string } | undefined): Promise<BaselineChoice> {
  const kept = chooseBaseline(st, body);
  if (previous === undefined) {
    return kept;
  }
  const sent = previous.body as unknown as PolicyBody;
  let problem: string | undefined;
  if (!(await verifyBody(POLICY_DOMAIN, previous as never, adminPublicKey))) {
    problem = 'the previous policy sent by the page does not verify with the admin key of this extension';
  } else if (sent.target !== body.target) {
    problem = 'the previous policy sent by the page is for another machine';
  } else if (sent.adminKeyId !== body.adminKeyId) {
    problem = 'the previous policy sent by the page names another admin key';
  } else if (sent.version !== body.baseVersion) {
    problem = `the previous policy sent by the page is version ${sent.version} but this one is edited from version ${body.baseVersion}`;
  }
  if (problem !== undefined) {
    return kept.baseline === undefined ? { noBaselineReason: problem } : kept;
  }
  if (kept.baseline !== undefined && canonicalize(kept.baseline as unknown as Json) !== canonicalize(previous.body as Json)) {
    return { noBaselineReason: `your admin key signed two different lists under version ${sent.version} (one here, one sent by the page), so it cannot tell which one the machine holds` };
  }
  return { baseline: sent };
}

const fail = (code: string, message: string): Refusal => ({ ok: false, code, message });

/** What a page may know of the chosen window: the longest preset that is not longer (a page only knows the presets). */
function pageKeep(keep: KeepSetting, custom: readonly number[]): KeepChoice {
  const ms = keepMs(keep, custom);
  if (ms === null) {
    return 'ask';
  }
  let best: KeepChoice = '1';
  for (const p of KEEP_PRESETS) {
    if (p.ms !== null && p.ms <= ms) {
      best = p.value;
    }
  }
  return best;
}

export function createSignerCore(deps: SignerCoreDeps) {
  const { clock } = deps;
  let state: StoredState | null = null;
  let loading: Promise<StoredState> | null = null;
  let pending: Pending | null = null;
  let baselineProblem: string | null = null;
  const opens = new Map<string, number[]>();
  // The stamp of the last `tooManyOpens` that counted: `open` takes it for the request it is about to show.
  let lastCountedAt: number | null = null;

  const holder = createKeyHolder<UnlockedAdminKey>({ clock, customMinutes: () => state?.customMinutes ?? [] });
  let announced = false;
  holder.subscribe(() => {
    const unlocked = holder.snapshot().unlocked;
    if (unlocked === announced) {
      return;
    }
    announced = unlocked;
    // The callback of the glue reports its own failure loudly and never throws: a display problem must not block a lock.
    deps.onLockState?.(unlocked);
  });

  async function ensureLoaded(): Promise<StoredState> {
    if (state !== null) {
      return state;
    }
    loading ??= deps.storage.load().then(raw => {
      const parsed = parseStoredState(raw);
      state = parsed;
      holder.setKeep(parsed.keep);
      return parsed;
    });
    try {
      return await loading;
    } catch (e) {
      loading = null;
      throw e;
    }
  }

  async function persist(next: StoredState): Promise<void> {
    await deps.storage.save(next);
    state = next;
  }

  const internal = (e: unknown): Refusal => fail('internal', (e as Error).message);

  function tooManyOpens(origin: string): boolean {
    const now = clock.now();
    const recent = (opens.get(origin) ?? []).filter(t => now - t < RATE_WINDOW_MS);
    if (recent.length >= MAX_OPENS) {
      opens.set(origin, recent);
      return true;
    }
    recent.push(now);
    lastCountedAt = now;
    opens.set(origin, recent);
    return false;
  }

  /** A signature the human clicked does not count: the limit stops a page that floods the window, not a flow of N documents each approved by a click (spec section 17.3). */
  function refundOpen(origin: string, countedAt: number | null): void {
    if (countedAt === null) {
      return;
    }
    const list = opens.get(origin) ?? [];
    const at = list.indexOf(countedAt);
    if (at >= 0) {
      list.splice(at, 1);
    }
    opens.set(origin, list);
  }

  /** Makes `data` the one request on screen and returns the promise the page waits on. */
  function open(origin: string, data: Pending['data'], reason: 'sign' | 'pair' | 'keep-change'): Promise<unknown> {
    return new Promise(resolve => {
      const id = deps.newId();
      const entry: Pending = {
        id,
        origin,
        data,
        shownAt: null,
        approving: false,
        countedAt: lastCountedAt,
        resolve: reply => {
          clock.clearTimeout(entry.timer);
          if (pending === entry) {
            pending = null;
          }
          deps.clearAttention?.();
          resolve(reply);
        },
        timer: clock.setTimeout(() => {
          entry.resolve(fail('declined', 'no one answered in the extension window within 2 minutes: nothing was signed. Ask again, then click Sign or Refuse in the extension window'));
        }, PENDING_TIMEOUT_MS),
      };
      pending = entry;
      deps.requestAttention(reason);
    });
  }

  /** A refusal for a request that cannot be opened now (busy, too many windows), or null when it can. */
  function cannotOpen(origin: string): Refusal | null {
    if (pending !== null) {
      return fail('busy', 'the extension is busy with another request: answer or close its window, then ask again');
    }
    if (tooManyOpens(origin)) {
      return fail('busy', `too many requests from ${origin} in the last minute: wait a minute, then ask again (the extension limits how often a page can open its window)`);
    }
    return null;
  }

  /** What a policy is compared with is chosen here: the extension's own storage, or a signed list the page sent and this verified (`choosePrevious`). */
  function manyOptions(st: StoredState, adminPublicKey: string, adminKeyId: string, now: number, maxItemsPerSection?: number) {
    return { now, adminKeyId, adminPublicKey, baselineFor: (body: PolicyBody, previous: Parameters<typeof choosePrevious>[3]) => choosePrevious(st, adminPublicKey, body, previous),...(maxItemsPerSection === undefined ? {} : { maxItemsPerSection }) };
  }

  function statusReply(st: StoredState, origin: string): StatusReply {
    const mine = st.paired && isOriginPaired(origin, st.origins);
    return {
      v: 1,
      paired: mine,
      unlocked: mine && holder.current() !== null,
      keep: pageKeep(st.keep, st.customMinutes),
      keyId: mine ? st.keyId : null,
      extVersion: deps.extVersion,
      protocols: [SIGNER_PROTOCOL_VERSION, SIGNER_PROTOCOL_VERSION_MANY],
      // The closed list of documents this build signs: the page checks it BEFORE offering Sign (an older build lacks the field or a domain).
      domains: [...SIGNER_DOMAINS],
      // This build refuses a body dated outside the clock bound (`clockBound.ts`): an older build does not send the field and the page says so.
      clockBound: true,
      previousPolicy: true,
    };
  }

  async function handleExternal(sender: SenderLike, raw: unknown): Promise<unknown> {
    const gate = checkSender(sender);
    if (!gate.ok) {
      return { ok: false, code: gate.code, message: gate.message };
    }
    const origin = gate.origin;
    const parsed = parsePageMessage(raw);
    if (!parsed.ok) {
      return refusalReply(parsed);
    }
    let st: StoredState;
    try {
      st = await ensureLoaded();
    } catch (e) {
      return e instanceof StoredStateError ? fail('damaged-state', getErrorMessage(e)) : internal(e);
    }
    try {
      return await route(st, origin, parsed.message);
    } catch (e) {
      return internal(e);
    }
  }

  async function route(st: StoredState, origin: string, message: PageMessage): Promise<unknown> {
    if (message.type === 'status') {
      return statusReply(st, origin);
    }
    if (message.type === 'pair') {
      if (st.paired && st.keyId !== message.adminKeyId) {
        return fail('wrong-key', `this extension is already paired with another admin key (${st.keyId ?? ''}) than the one the page proposes (${message.adminKeyId}): the signer serves one admin key`);
      }
      // The key file a page offers is checked here, before any window: the key id is COMPUTED from the public key in its header and must equal both the proposed id
      // and the proposed public key (spec browser-signer-extension.md 17.6). A mismatch is a hostile or broken page: nothing is shown, nothing is stored.
      if (message.keyFile !== undefined) {
        const seen = await inspectKeyFile(message.keyFile);
        if (!seen.ok) {
          return fail(seen.code, seen.message);
        }
        if (seen.keyId !== message.adminKeyId || seen.publicKey !== message.adminPublicKey) {
          return fail('key-file-mismatch', `the key file the page sent is for admin key ${seen.keyId}, but the page proposes ${message.adminKeyId}: nothing was paired. Do not pair; reload the machine page and compare the id with \`machine status\` on this machine`);
        }
      }
      const busy = cannotOpen(origin);
      if (busy !== null) {
        return busy;
      }
      return open(origin, { kind: 'pair', adminKeyId: message.adminKeyId, adminPublicKey: message.adminPublicKey, offeredKeyFile: message.keyFile ?? null }, 'pair');
    }
    if (!st.paired || !isOriginPaired(origin, st.origins)) {
      return fail('not-paired', `this extension is not paired with ${origin}: press Pair on the machine page, then confirm in the extension window`);
    }
    switch (message.type) {
      case 'lock':
        holder.lock();
        return { v: 1, ok: true };
      case 'setKeepUnlocked': {
        const change = decideKeepChange(pageKeep(st.keep, st.customMinutes), message.keep);
        if (change.decision === 'free') {
          holder.setKeep(message.keep);
          await persist({ ...st, keep: message.keep });
          return { v: 1, ok: true };
        }
        const busy = cannotOpen(origin);
        if (busy !== null) {
          return busy;
        }
        return open(origin, { kind: 'keep-change', to: message.keep }, 'keep-change');
      }
      case 'sign': {
        if (message.adminKeyId !== st.keyId) {
          return fail('wrong-key', `the page asks to sign with admin key ${message.adminKeyId}, this extension is paired with ${st.keyId ?? 'no key'}: the signer holds one admin key; use the page of the machine that owns it`);
        }
        // The signed timestamps are bounded against THIS clock before anything is shown (convergent-policy-model.md section 7).
        const stale = checkBodyClock(message.domain, message.body, Math.floor(clock.now() / 1000));
        if (stale !== null) {
          return fail(stale.code, stale.message);
        }
        const busy = cannotOpen(origin);
        if (busy !== null) {
          return busy;
        }
        // The baseline is chosen from the parsed body and the extension's own storage: nothing the page sends can name one.
        const parsedBody = parsePageMessage(message);
        const baseline: BaselineChoice | null = parsedBody.ok && parsedBody.message.type === 'sign' && parsedBody.message.domain === POLICY_DOMAIN ? chooseBaseline(st, parsedBody.message.body as unknown as PolicyBody) : null;
        const prepared = await prepareSign(message, { now: Math.floor(clock.now() / 1000), ...(baseline ?? {}) });
        if (!prepared.ok) {
          return refusalReply(prepared);
        }
        const { digest, summary, decision, pageLabel } = prepared.prepared;
        return open(origin, { kind: 'sign', message, digest, summary, decision, pageLabel, baseline: baseline ?? NO_BASELINE_NEEDED }, 'sign');
      }
      case 'sign-many': {
        if (message.adminKeyId !== st.keyId || st.publicKey === null) {
          return fail('wrong-key', `the page asks to sign with admin key ${message.adminKeyId}, this extension is paired with ${st.keyId ?? 'no key'}: the signer holds one admin key; use the page of the machine that owns it`);
        }
        const nowSeconds = Math.floor(clock.now() / 1000);
        for (const [index, item] of message.items.entries()) {
          if (item.kind !== 'sign') {
            continue;
          }
          const stale = checkBodyClock(item.domain, item.body, nowSeconds);
          if (stale !== null) {
            return fail(stale.code, `item ${index}: ${stale.message}`);
          }
        }
        const busy = cannotOpen(origin);
        if (busy !== null) {
          return busy;
        }
        const prepared = await prepareMany(message, manyOptions(st, st.publicKey, st.keyId as string, Math.floor(clock.now() / 1000)));
        if (!prepared.ok) {
          return refusalReply(prepared);
        }
        return open(origin, { kind: 'many', prepared: prepared.prepared }, 'sign');
      }
      case 'approve-candidacy':
      case 'distribute': {
        // E4: the pair secrets are derived in this extension from the inputs shown in the window: no message returns a derived secret.
        if (message.adminKeyId !== st.keyId || st.publicKey === null) {
          return fail('wrong-key', `the page asks to act with admin key ${message.adminKeyId}, this extension is paired with ${st.keyId ?? 'no key'}: the signer holds one admin key; use the page of the machine that owns it`);
        }
        const busy = cannotOpen(origin);
        if (busy !== null) {
          return busy;
        }
        const prepared = await prepareOperation(message, { now: Math.floor(clock.now() / 1000), adminPublicKey: st.publicKey, adminKeyId: st.keyId as string });
        if (!prepared.ok) {
          return refusalReply(prepared);
        }
        return open(origin, { kind: 'operation', prepared: prepared.prepared }, 'sign');
      }
    }
  }

  // ---- what the popup reads

  async function view(): Promise<PopupView> {
    const st = await ensureLoaded();
    const snap = holder.snapshot();
    let hint: string | null = null;
    if (st.keyFile !== null) {
      try {
        hint = adminKeyHint(st.keyFile) ?? null;
      } catch {
        hint = null;
      }
    }
    let pendingView: PendingView | null = null;
    if (pending !== null) {
      pending.shownAt ??= clock.now();
      const enabledAt = pending.shownAt + ENABLE_DELAY_MS;
      const d = pending.data;
      if (d.kind === 'operation') {
        const needsPassphrase = holder.current() === null;
        pendingView = { kind: 'sign', id: pending.id, origin: pending.origin, digest: d.prepared.digest, domain: d.prepared.summary.domain, summary: d.prepared.summary, decision: d.prepared.decision, pageLabel: d.prepared.pageLabel, needsPassphrase, readOnly: false, enabledAt };
      } else if (d.kind === 'many') {
        const needsPassphrase = holder.current() === null;
        const { view: v, decision, digest, pageLabel, message } = d.prepared;
        const readOnly = message.items.every(item => item.kind === 'sign' && item.domain === POLICY_READ_DOMAIN);
        pendingView = { kind: 'sign-many', id: pending.id, origin: pending.origin, digest, ...v, reasons: decision.reasons, requireFullView: decision.requireFullView, pageLabel, needsPassphrase, readOnly, enabledAt };
      } else if (d.kind === 'sign') {
        const needsPassphrase = holder.current() === null;
        pendingView = { kind: 'sign', id: pending.id, origin: pending.origin, digest: d.digest, domain: d.summary.domain, summary: d.summary, decision: d.decision, pageLabel: d.pageLabel, needsPassphrase, readOnly: d.summary.domain === POLICY_READ_DOMAIN, enabledAt };
      } else if (d.kind === 'pair') {
        pendingView = { kind: 'pair', id: pending.id, origin: pending.origin, adminKeyId: d.adminKeyId, adminPublicKey: d.adminPublicKey, needsKeyFile: st.keyFile === null && d.offeredKeyFile === null, digest: `pair:${d.adminKeyId}`, enabledAt };
      } else {
        pendingView = { kind: 'keep-change', id: pending.id, origin: pending.origin, from: st.keep, to: d.to, digest: `keep:${st.keep}>${d.to}`, enabledAt };
      }
    }
    return {
      v: 1,
      now: clock.now(),
      paired: st.paired,
      keyId: st.keyId,
      origins: [...st.origins],
      hint,
      unlocked: snap.unlocked,
      expiresAt: snap.expiresAt,
      keep: st.keep,
      options: keepChoices(st.customMinutes),
      customMinutes: [...st.customMinutes],
      limits: { minMinutes: MIN_CUSTOM_MINUTES, maxMinutes: MAX_CUSTOM_MINUTES, maxCount: MAX_CUSTOM_DURATIONS },
      pending: pendingView,
      baselineProblem,
    };
  }

  // ---- what the popup does

  /** Unlocks the stored key file with a passphrase typed in the popup. The returned key is checked against the pinned one. */
  async function openKey(st: StoredState, keyFile: string, passphrase: string, expectedKeyId: string | null, expectedPublicKey: string | null): Promise<{ ok: true; key: UnlockedAdminKey } | Refusal> {
    let key: UnlockedAdminKey;
    try {
      key = await deps.unlockKey(keyFile, passphrase);
    } catch (e) {
      return fail('wrong-passphrase', `${(e as Error).message}. Nothing was signed. Type the passphrase again${st.keyFile !== null ? ' (the hint of the key file is shown above the field)' : ''}`);
    }
    if ((expectedKeyId !== null && key.keyId !== expectedKeyId) || (expectedPublicKey !== null && key.publicKey !== expectedPublicKey)) {
      key.lock();
      return fail('wrong-key', `this key file is for admin key ${key.keyId}, not the pinned ${expectedKeyId ?? ''}: import the key file of this machine's admin key`);
    }
    return { ok: true, key };
  }

  async function unlock(passphrase: string): Promise<CallResult> {
    try {
      const st = await ensureLoaded();
      if (!st.paired || st.keyFile === null) {
        return fail('not-paired', 'nothing to unlock: press Pair on the machine page first');
      }
      const since = holder.epoch();
      const opened = await openKey(st, st.keyFile, passphrase, st.keyId, st.publicKey);
      if (!opened.ok) {
        return opened;
      }
      if (!holder.hold(opened.key, { since })) {
        return fail('nothing-kept', 'the key was not kept: "Ask every time" keeps nothing. Choose a duration under "Keep unlocked for", then unlock again');
      }
      return { ok: true };
    } catch (e) {
      return internal(e);
    }
  }

  async function lockNow(): Promise<CallResult> {
    holder.lock();
    return { ok: true };
  }

  async function extend(minutes: number = EXTEND_MINUTES[0]): Promise<CallResult> {
    if (!(EXTEND_MINUTES as readonly number[]).includes(minutes)) {
      return { ok: false, code: 'bad-duration', message: `Extend: ${String(minutes)} minutes is not offered (${EXTEND_MINUTES.join(' or ')}): update the extension` };
    }
    holder.extend(minutes * 60_000);
    return { ok: true };
  }

  async function setKeep(choice: unknown): Promise<CallResult> {
    try {
      const st = await ensureLoaded();
      const parsed = parseKeep(choice, st.customMinutes);
      if (!parsed.ok) {
        return fail('bad-duration', parsed.message);
      }
      holder.setKeep(parsed.keep);
      await persist({ ...st, keep: parsed.keep });
      return { ok: true };
    } catch (e) {
      return internal(e);
    }
  }

  async function addCustomMinutes(text: string): Promise<CallResult> {
    try {
      const st = await ensureLoaded();
      const parsed = parseCustomMinutes(text);
      if (!parsed.ok) {
        return fail('bad-duration', parsed.message);
      }
      if (st.customMinutes.includes(parsed.minutes)) {
        return fail('bad-duration', `${parsed.minutes} minutes is already in your list`);
      }
      if (st.customMinutes.length >= MAX_CUSTOM_DURATIONS) {
        return fail('bad-duration', `you can keep at most ${MAX_CUSTOM_DURATIONS} durations of your own: remove one first`);
      }
      await persist({ ...st, customMinutes: [...st.customMinutes, parsed.minutes].sort((a, b) => a - b) });
      return { ok: true };
    } catch (e) {
      return internal(e);
    }
  }

  async function removeCustomMinutes(minutes: number): Promise<CallResult> {
    try {
      const st = await ensureLoaded();
      if (!st.customMinutes.includes(minutes)) {
        return fail('bad-duration', `${String(minutes)} minutes is not one of your durations`);
      }
      const customMinutes = st.customMinutes.filter(m => m !== minutes);
      if (st.keep === String(minutes)) {
        // The duration in use goes away: the default replaces it, said out loud (the held key, if any, now follows the default).
        holder.setKeep(EXTENSION_DEFAULT_KEEP);
        await persist({ ...st, customMinutes, keep: EXTENSION_DEFAULT_KEEP });
        return { ok: true, message: `${minutes} minutes was the duration in use: "Keep unlocked for" is back to ${keepChoices([]).find(o => o.value === EXTENSION_DEFAULT_KEEP)?.label ?? EXTENSION_DEFAULT_KEEP}` };
      }
      await persist({ ...st, customMinutes });
      return { ok: true };
    } catch (e) {
      return internal(e);
    }
  }

  function current(id: string): Pending | Refusal {
    if (pending === null || pending.id !== id) {
      return fail('no-such-request', 'this request is no longer on screen (answered, refused or timed out): ask again from the page');
    }
    return pending;
  }

  const isRefusal = (x: Pending | Refusal): x is Refusal => 'ok' in x;

  function tooSoon(p: Pending): Refusal | null {
    if (p.shownAt === null || clock.now() < p.shownAt + ENABLE_DELAY_MS) {
      return fail('too-soon', 'the request was just displayed: read it, then click again');
    }
    return null;
  }

  async function refuse(id: string): Promise<CallResult> {
    const p = current(id);
    if (isRefusal(p)) {
      return p;
    }
    p.resolve(fail('declined', 'refused in the extension window: nothing was signed'));
    return { ok: true };
  }

  async function showFull(id: string): Promise<CallResult> {
    const p = current(id);
    if (isRefusal(p)) {
      return p;
    }
    if (p.data.kind === 'many') {
      const st = await ensureLoaded();
      if (st.publicKey === null || st.keyId === null) {
        return fail('not-paired', 'the extension is not paired');
      }
      const again = await prepareMany(p.data.prepared.message, manyOptions(st, st.publicKey, st.keyId, p.data.prepared.now, Number.POSITIVE_INFINITY));
      if (!again.ok) {
        return fail('internal', again.message);
      }
      // The digest covers the inputs and the clock only, never the budget of the list: the click that follows still matches.
      if (again.prepared.digest !== p.data.prepared.digest) {
        return fail('internal', 'the full list does not match the request on screen: ask again from the page');
      }
      p.data = { kind: 'many', prepared: { ...again.prepared, pageLabel: p.data.prepared.pageLabel } };
      return { ok: true };
    }
    if (p.data.kind !== 'sign') {
      return fail('bad-request', 'only a signature request has a list to show');
    }
    const summary = summarize(p.data.message.domain, p.data.message.body, { now: Math.floor(clock.now() / 1000), maxItemsPerSection: Number.POSITIVE_INFINITY, ...p.data.baseline });
    p.data = { ...p.data, summary, decision: decide(summary) };
    return { ok: true };
  }

  async function approve(args: { id: string; digest: string; passphrase?: string }): Promise<CallResult> {
    const p = current(args.id);
    if (isRefusal(p)) {
      return p;
    }
    if (p.approving) {
      return fail('busy', 'this request is being signed: wait for the result');
    }
    const d = p.data;
    if (d.kind === 'pair') {
      return fail('bad-request', 'a pairing is completed with the key file, the passphrase and the key id: use the pairing form');
    }
    const expected = d.kind === 'sign' ? d.digest : d.kind === 'operation' || d.kind === 'many' ? d.prepared.digest : `keep:${(state ?? EMPTY_STATE).keep}>${d.to}`;
    if (args.digest !== expected) {
      return fail('digest-mismatch', 'the click does not match the request on screen (it changed): read it again and click again');
    }
    const soon = tooSoon(p);
    if (soon !== null) {
      return soon;
    }
    p.approving = true;
    try {
      const st = await ensureLoaded();
      if (d.kind === 'keep-change') {
        holder.setKeep(d.to);
        await persist({ ...st, keep: d.to });
        p.resolve({ v: 1, ok: true });
        return { ok: true };
      }
      const decision = d.kind === 'sign' ? d.decision : d.prepared.decision;
      if (decision.requireFullView) {
        return fail('show-full-list', 'part of what is granted is not shown: choose "Show the full list" before signing');
      }
      const needsPassphrase = holder.current() === null;
      let key: UnlockedAdminKey | null = null;
      let fresh = false;
      if (needsPassphrase) {
        if (args.passphrase === undefined || args.passphrase === '') {
          return fail('passphrase-needed', 'the key is locked: type the passphrase');
        }
        if (st.keyFile === null) {
          return fail('not-paired', 'the extension is not paired');
        }
        const since = holder.epoch();
        const opened = await openKey(st, st.keyFile, args.passphrase, st.keyId, st.publicKey);
        if (!opened.ok) {
          return opened;
        }
        if (holder.epoch() !== since) {
          opened.key.lock();
          return fail('locked-meanwhile', 'the key was locked while the passphrase was being checked: nothing was signed, click again');
        }
        key = opened.key;
        fresh = true;
      } else {
        key = holder.current();
        if (key === null) {
          return fail('passphrase-needed', 'the key locked itself just now: type the passphrase');
        }
      }
      let reply: unknown;
      try {
        if (st.publicKey === null || st.keyId === null) {
          throw new Error('the extension is not paired');
        }
        if (d.kind === 'operation') {
          // E4: the documents and the pair secrets are built here, from the inputs the human read; only sealed material leaves.
          reply = await executeOperation(d.prepared, key, { adminPublicKey: st.publicKey, adminKeyId: st.keyId });
        } else if (d.kind === 'many') {
          // ONE click, every document: signed and sealed here, in order; a failure anywhere returns nothing at all.
          reply = await executeMany(d.prepared, key, { adminPublicKey: st.publicKey, adminKeyId: st.keyId });
        } else {
          const signed = await signBody(d.message.domain, d.message.body as Record<string, never>, key.privateKey);
          if (!(await verifyBody(d.message.domain, signed, st.publicKey))) {
            throw new Error('the signature did not verify with the pinned admin key');
          }
          reply = { ok: true, signed: { body: signed.body as Record<string, never>, signature: signed.signature } } satisfies SignReply;
        }
      } catch (e) {
        if (fresh) {
          key.lock();
        }
        return fail('internal', `signing failed: ${(e as Error).message}. Nothing was signed`);
      }
      if (d.kind === 'sign' && d.message.domain === POLICY_DOMAIN) {
        await rememberBaseline((reply as SignReply & { signed?: { body: unknown } }).signed?.body as PolicyBody);
      }
      if (d.kind === 'many') {
        const results = (reply as { results: Array<{ signed?: { body: PolicyBody } }> }).results;
        for (let i = 0; i < d.prepared.message.items.length; i++) {
          const item = d.prepared.message.items[i];
          const signed = results[i]?.signed;
          if (item?.kind === 'sign' && item.domain === POLICY_DOMAIN && signed !== undefined) {
            await rememberBaseline(signed.body);
          }
        }
      }
      // The signature is made: now the key follows the timing (a fresh key is held for the chosen window, or dropped for "Ask every time").
      if (fresh) {
        holder.hold(key);
      } else {
        holder.touch();
      }
      refundOpen(p.origin, p.countedAt);
      p.resolve(reply);
      return { ok: true };
    } catch (e) {
      return internal(e);
    } finally {
      p.approving = false;
    }
  }

  /**
   * After a verified signature of a policy: it becomes the baseline of its machine (spec section 18). A failure never takes the signature back (it is made) but is
   * said in the popup, and the old baseline stays: it names an older version, so the next policy will not match it (safe, full list).
   */
  async function rememberBaseline(signed: PolicyBody): Promise<void> {
    try {
      const st = await ensureLoaded();
      const baselines = { ...st.baselines };
      const old = baselines[signed.target];
      if (old !== undefined && old.body.version >= signed.version && canonicalize(old.body as never) !== canonicalize(signed as never)) {
        // Two different lists under one version number (or an older one): the machine holds one of them and nobody here knows which.
        delete baselines[signed.target];
      } else {
        baselines[signed.target] = { body: signed, signedAt: Math.floor(clock.now() / 1000) };
        const oldest = Object.entries(baselines).sort((a, b) => a[1].signedAt - b[1].signedAt);
        while (oldest.length > MAX_BASELINES) delete baselines[(oldest.shift() as [string, unknown])[0]];
      }
      await persist({ ...st, baselines });
      baselineProblem = null;
    } catch (e) {
      baselineProblem = `The list you just signed could not be saved as the baseline for the next summary (${(e as Error).message}). The signature is valid and was sent. The next policy for this machine will show the full list, not the changes. Fix: free disk space or reload the extension`;
    }
  }

  async function approvePair(args: { id: string; keyFile?: string; passphrase: string; typedKeyId: string }): Promise<CallResult> {
    const p = current(args.id);
    if (isRefusal(p)) {
      return p;
    }
    if (p.data.kind !== 'pair') {
      return fail('bad-request', 'this request is not a pairing');
    }
    if (p.approving) {
      return fail('busy', 'this pairing is being checked: wait for the result');
    }
    const soon = tooSoon(p);
    if (soon !== null) {
      return soon;
    }
    const proposal = p.data;
    p.approving = true;
    try {
      const st = await ensureLoaded();
      // The key file: the one the extension already holds, else the one the page offered (checked at the door), else the one the human chose in the popup. Only the last
      // makes the human type the key id: for the others the id was computed from the file itself.
      const stored = st.keyFile ?? proposal.offeredKeyFile;
      const keyFile = stored ?? args.keyFile ?? null;
      if (stored === null && args.typedKeyId.trim().toLowerCase() !== proposal.adminKeyId) {
        return fail('key-id-mismatch', `the key id you typed is not the one the page proposes (${proposal.adminKeyId}): compare it with \`machine status\` on this machine, type it again, and refuse the pairing if they differ`);
      }
      if (keyFile === null) {
        return fail('key-file-needed', 'import the admin key file (the encrypted file of this machine) to pair');
      }
      if (keyFile.length > MAX_KEY_FILE_BYTES) {
        return fail('key-file-too-large', 'this file is too large to be an admin key file: choose the admin key file written by `machine admin init`');
      }
      const since = holder.epoch();
      const opened = await openKey(st, keyFile, args.passphrase, proposal.adminKeyId, proposal.adminPublicKey);
      if (!opened.ok) {
        return opened.code === 'wrong-passphrase' ? { ...opened, message: opened.message.replace('Nothing was signed.', 'Nothing was paired.') } : opened;
      }
      // Refused (or timed out) while the passphrase was being checked: the page was told "declined", so nothing may be paired now.
      if (pending !== p) {
        opened.key.lock();
        return fail('no-such-request', 'this pairing was refused or timed out while the passphrase was being checked: nothing was paired. Ask again from the page');
      }
      const next: StoredState = {
        ...st,
        paired: true,
        keyId: proposal.adminKeyId,
        publicKey: proposal.adminPublicKey,
        origins: st.origins.includes(p.origin) ? st.origins : [...st.origins, p.origin],
        keyFile,
      };
      try {
        await persist(next);
      } catch (e) {
        opened.key.lock();
        throw e;
      }
      holder.hold(opened.key, { since });
      p.resolve({ v: 1, ok: true });
      return { ok: true };
    } catch (e) {
      return internal(e);
    } finally {
      p.approving = false;
    }
  }

  /**
   * Reset (spec question 16, decided in section 17.4). `unpair`: forgets the pairing, the copy of the key file and the paired pages; it keeps the
   * durations and the chosen window (preferences, not secrets). `erase`: replaces EVERYTHING stored by the empty state, also when the data is damaged and cannot be read. Both need
   * the confirmation of the popup and no passphrase: they only REMOVE the power to sign (the key file on this machine is untouched, pairing again restores it), and a damaged or
   * lost passphrase must never leave the extension stuck.
   */
  async function reset(scope: 'unpair' | 'erase', confirmed: boolean): Promise<CallResult> {
    if (scope !== 'unpair' && scope !== 'erase') {
      return fail('bad-request', 'reset: the scope must be "unpair" (forget the pairing, keep the durations) or "erase" (forget everything)');
    }
    if (!confirmed) {
      return fail('confirm-needed', 'confirm the reset in the extension window: nothing was erased');
    }
    try {
      let next: StoredState;
      let message: string;
      if (scope === 'unpair') {
        let st: StoredState;
        try {
          st = await ensureLoaded();
        } catch (e) {
          if (e instanceof StoredStateError) {
            return fail('damaged-state', `${getErrorMessage(e)}`);
          }
          throw e;
        }
        if (!st.paired) {
          return fail('not-paired', 'this extension is not paired: there is nothing to unpair');
        }
        next = { ...structuredClone(EMPTY_STATE), keep: st.keep, customMinutes: [...st.customMinutes] };
        message = 'Unpaired: the copy of the key file, the paired pages were erased; your durations were kept. The key file on this machine is untouched. Pair again from the machine page to sign.';
      } else {
        next = structuredClone(EMPTY_STATE);
        message = 'Erased: everything this extension stored (the pairing, the copy of the key file, your durations) is gone. Pair it again from the machine page.';
      }
      if (pending !== null && pending.approving) {
        return fail('busy', 'a request is being signed: wait for its result, then reset');
      }
      // What is on screen is answered before the data goes: a page never waits on a request that can no longer be signed.
      pending?.resolve(fail('declined', 'the extension was reset while this request was on screen: nothing was signed'));
      holder.lock();
      await persist(next);
      holder.setKeep(next.keep);
      return { ok: true, message };
    } catch (e) {
      return internal(e);
    }
  }

  return { handleExternal, view, unlock, lockNow, extend, setKeep, addCustomMinutes, removeCustomMinutes, approve,approvePair, refuse, showFull, reset };
}

export type SignerCore = ReturnType<typeof createSignerCore>;
export { StoredStateError };
