import { hostname as osHostname } from 'node:os';
import type { AllowListMode } from './allowListStep.js';
import { candidacyCode, finalCode, newCandidacyRandom, getErrorMessage } from '@wadeck-app/machine-core';
import { describeCopyOutcome, recordCopyAudit, type CopyState } from './adminKeyCopy.js';
import { applyApproval, checkApproval, isAlreadyPinned } from './approval.js';
import type { Timing } from './cliTypes.js';
import { readMachine } from './identity.js';
import { expiryText } from './humanTime.js';
import { deviceLoginLines } from './joinScreens.js';
import { exportMachineInfo, type MachineInfo } from './network.js';
import { PromptTimeoutError } from './prompt.js';
import { blankBefore } from './steps.js';
import { createRelayClient, normalizeRelayUrl, RelayError, type DeviceAccess, type DeviceLoginPoll, type DeviceLoginStarted, type RelayClient } from './relayClient.js';
import { deleteCandidacy, readCandidacy, readRelayConfig, relayFile, writeCandidacy, writeRelayConfig, candidacyFile, type CandidacyState } from './relayStore.js';

export const DEFAULT_TIMEOUT_SECONDS = 15 * 60;
// An approval received but not yet confirmed (final code) is kept this long: a later re-run discards it and pins nothing,
// so a stale approval, or one replayed by the relay, cannot be completed days afterwards.
export const APPROVAL_MAX_AGE_SECONDS = 15 * 60;
// Whatever the relay announces, a device code is never waited for longer than this (the relay's own value is 5 minutes).
export const MAX_DEVICE_LOGIN_SECONDS = 15 * 60;
// Margin after the candidacy expiry announced by the relay before the client stops waiting by itself.
const CANDIDACY_EXPIRY_GRACE_MS = 5_000;
const DEFAULT_POLL_MS = 3_000;
// Used when the relay rate limits without saying for how long.
const DEFAULT_RETRY_MS = 30_000;

/**
 * The allow list this machine takes (decision 135): `choose` asks the person, AFTER the relay login and BEFORE the candidacy is posted, and the
 * candidacy carries the answer. `warn` is called when the relay refuses the field (a relay older than poc-node 73b4465): the candidacy is then posted once
 * more without it, and the caller says it again in its summary.
 */
export interface CandidacyPolicy {
  choose: () => Promise<AllowListMode>;
  warn: (text: string, mode: AllowListMode) => void;
}

export interface JoinOptions {
  code: string;
  policy?: CandidacyPolicy;
  relayUrl: string;
  force: boolean;
  /** Tests inject a client; the default talks to the relay over the network. */
  client?: RelayClient;
  now?: () => Date;
  hostname?: () => string;
}

export interface JoinResult {
  relayUrl: string;
  label: string;
  name: string;
  candidacyId: string;
  /** Verification code, to compare with the one the admin sees (decision 35a). */
  verificationCode: string;
  expiresAt: number;
}

/** Printable ASCII only, 1 to 64 characters (relay-api.md field rules): the hostname is informative, never trusted. */
export function sanitizeHostname(raw: string): string {
  const clean = raw.replace(/[^\x20-\x7e]/g, '?').trim().slice(0, 64);
  return clean.length > 0 ? clean : 'unknown';
}

/** Post a fresh candidacy (new random) and remember it, so that `--resume` can continue later. */
async function postNewCandidacy(configDir: string, client: RelayClient, info: MachineInfo, hostname: () => string, policy?: { mode: AllowListMode; warn: CandidacyPolicy['warn'] }): Promise<CandidacyState> {
  const random = newCandidacyRandom();
  // Canonical lower-case: the relay refuses anything else, and the admin signs the registration for exactly this uuid.
  const uuid = info.uuid.toLowerCase();
  const base = { name: info.name, hostname: sanitizeHostname(hostname()), identityPublicKey: info.identityPublicKey, random, uuid };
  let posted;
  try {
    posted = await client.postCandidacy({ ...base, ...(policy !== undefined ? { policyMode: policy.mode } : {}) });
  } catch (e) {
    // A relay older than poc-node 73b4465 refuses the unknown field with a 400 that names it; a refused post creates nothing, so it is posted again without it (once, no loop). Any other 400 stays an error.
    if (policy === undefined || !(e instanceof RelayError) || e.status !== 400 || e.code !== 'invalid_body' || !(e.humanText ?? '').includes('policyMode')) {
      throw e;
    }
    policy.warn(
      `[warn] this relay does not carry the allow-list type yet: the admin will see "not declared" on the candidacy; tell them you chose ${policy.mode}\n`,
      policy.mode,
    );
    posted = await client.postCandidacy(base);
  }
  const state: CandidacyState = { v: 1, id: posted.id, random, name: info.name, identityPublicKey: info.identityPublicKey, createdAt: posted.createdAt, expiresAt: posted.expiresAt, uuid, ...(policy !== undefined ? { policyMode: policy.mode } : {}) };
  writeCandidacy(configDir, state);
  return state;
}

const resultOf = (relayUrl: string, label: string, state: CandidacyState): JoinResult => ({
  relayUrl,
  label,
  name: state.name,
  candidacyId: state.id,
  verificationCode: candidacyCode(state.identityPublicKey, state.random),
  expiresAt: state.expiresAt,
});

/**
 * Claim the pairing code, store the machine token, then post this machine's candidacy. The identity is read first so
 * that a machine without identity does not burn a one-shot code.
 */
export async function joinRelay(configDir: string, options: JoinOptions): Promise<JoinResult> {
  const relayUrl = normalizeRelayUrl(options.relayUrl);
  // Throws NotInitializedError with the fix when `machine init` was not run.
  const info = exportMachineInfo(configDir);
  refuseIfAlreadyJoined(configDir, options.force);

  const claimClient = options.client ?? createRelayClient({ baseUrl: relayUrl });
  const claimed = await claimClient.claimPairing(options.code);
  return storeTokenAndPost(configDir, relayUrl, claimed, info, options);
}

function refuseIfAlreadyJoined(configDir: string, force: boolean): void {
  if (readRelayConfig(configDir) !== undefined && !force) {
    throw new Error(
      `this machine already joined a relay (${relayFile(configDir)}): run \`machine join --resume\` to continue with the saved token, or pass --force to join again and replace it (the old token is then forgotten, not revoked: revoke it in the relay console)`,
    );
  }
}

/** Store the claimed token (the same way for a pairing code and for a device login), then post this machine's candidacy. */
async function storeTokenAndPost(configDir: string, relayUrl: string, claimed: { token: string; label: string }, info: MachineInfo, options: Pick<JoinOptions, 'force' | 'client' | 'now' | 'hostname' | 'policy'>): Promise<JoinResult> {
  const claimedAt = (options.now?.() ?? new Date()).toISOString();
  writeRelayConfig(configDir, { relayUrl, token: claimed.token, label: claimed.label, claimedAt }, options.force);
  // A candidacy of the previous token is of no use any more.
  deleteCandidacy(configDir);

  const client = options.client ?? createRelayClient({ baseUrl: relayUrl, token: claimed.token });
  let state: CandidacyState;
  // The question comes after the login and before the post. A question left unanswered in time propagates as such: the token is saved, `--resume` continues.
  const policy = options.policy !== undefined ? { mode: await options.policy.choose(), warn: options.policy.warn } : undefined;
  try {
    state = await postNewCandidacy(configDir, client, info, options.hostname ?? osHostname, policy);
  } catch (e) {
    throw new Error(
      `the token was claimed and saved in ${relayFile(configDir)}, but the candidacy could not be posted: ${(e as Error).message}. Run \`machine join --resume\` to post it again with the saved token`,
    );
  }
  return resultOf(relayUrl, claimed.label, state);
}

// ---- Device login: the relay token without a pairing code (decision 50, layer 1) ----

// The relay answers `slow_down` below 2.5 s: never poll faster than this, whatever the relay announces.
export const MIN_DEVICE_POLL_MS = 3_000;
// Used when the relay rate limits without saying for how long.
const DEFAULT_DEVICE_RETRY_MS = 30_000;
// The relay says `expired` itself; this only stops a relay that never does.
const DEVICE_EXPIRY_GRACE_MS = 5_000;

/** The label asked for the token: the machine name restricted to letters, digits, space and `_ . -`, 1 to 64 characters. */
export function deviceLabel(machineName: string): string {
  const clean = machineName.replace(/[^A-Za-z0-9 _.-]/g, '-').trim().slice(0, 64);
  return clean.length > 0 ? clean : 'machine';
}

/**
 * `machine join` argument: made only of digits (spaces and hyphens allowed, as in `1234 5678`) it is a pairing code,
 * anything else is a relay, either a URL or a bare host (`relay.example.com` means `https://relay.example.com`).
 */
export type JoinArgument = { kind: 'code'; code: string } | { kind: 'relay'; relayUrl: string };
export function classifyJoinArgument(argument: string): JoinArgument {
  const text = argument.trim();
  if (text.length === 0) {
    throw new Error('the argument of `machine join` is empty: give a relay host or URL (or nothing for the default relay), or an 8-digit pairing code');
  }
  if (/^[\d\s-]+$/.test(text)) {
    return { kind: 'code', code: text };
  }
  return { kind: 'relay', relayUrl: /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}` };
}

/** Text from the relay shown on a terminal: printable ASCII only, no escape sequence gets through. */
export const printable = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');

export interface DeviceLoginOptions {
  relayUrl: string;
  force: boolean;
  timing: Timing;
  /** Human text (stdout, or stderr with --json). */
  say: (text: string) => void;
  client?: RelayClient;
  now?: () => Date;
  hostname?: () => string;
  policy?: CandidacyPolicy;
  /** False when a step header already names the screen (default true: the screen prints its own title). */
  titled?: boolean;
}

/**
 * Get the machine token by device login: the user types nothing here, they type the code shown on the console page of
 * the relay. The deviceCode lives in this function only (never printed, never written, so an interrupted join leaves
 * nothing behind and starts over). Nothing is stored before the relay delivered a token with scopes exactly ["machine"].
 */
export async function joinWithDeviceLogin(configDir: string, options: DeviceLoginOptions): Promise<JoinResult> {
  const relayUrl = normalizeRelayUrl(options.relayUrl);
  const info = exportMachineInfo(configDir);
  refuseIfAlreadyJoined(configDir, options.force);
  const { timing, say } = options;
  const publicClient = options.client ?? createRelayClient({ baseUrl: relayUrl });

  const started = await publicClient.deviceLoginStart(deviceLabel(info.name));
  const { userCode, verificationUrl } = started;
  // The code is the crucial value: alone on its line. The title is left to the step header when there is one.
  const minutes = Math.max(1, Math.round(Math.min(started.expiresIn, MAX_DEVICE_LOGIN_SECONDS) / 60));
  say(`${blankBefore(say)}${deviceLoginLines({ userCode: printable(userCode), verificationUrl: printable(verificationUrl), minutes, titled: options.titled !== false })}`);

  const restart = 'run `machine join <relay-host-or-url>` again for a new code';
  const polled = await awaitDeviceApproval({ client: publicClient, started, access: 'machine', timing, say, restart });
  // The token is delivered once: a failed write loses it, which is said plainly.
  const claimed = { token: polled.token, label: polled.label };
  try {
    return await storeTokenAndPost(configDir, relayUrl, claimed, info, options);
  } catch (e) {
    if (readRelayConfig(configDir)?.token === polled.token) {
      throw e;
    }
    throw new Error(`the relay delivered a token but it could not be saved (${(e as Error).message}): the token is lost. Revoke "${printable(polled.label)}" in the relay console (Tokens), then ${restart}`);
  }
}

export interface AwaitDeviceApprovalOptions {
  client: RelayClient;
  started: DeviceLoginStarted;
  /** The kind of token the caller agrees to store (the client refuses the other one). */
  access: DeviceAccess;
  timing: Timing;
  say: (text: string) => void;
  /** What to run to start over, for the end of every error ("run `machine join <relay>` again for a new code"). */
  restart: string;
}

/**
 * Polls a device login until the relay delivers its token (returned, not stored: the caller stores it) or the login ends. Never polls faster
 * than `MIN_DEVICE_POLL_MS` (the first poll included), obeys `slow_down` and rate limits, retries a relay that fails, stops at Ctrl-C and at
 * the lifetime of the code. Every end that is not an approval is an error that says nothing was stored and how to start over.
 */
export async function awaitDeviceApproval(o: AwaitDeviceApprovalOptions): Promise<Extract<DeviceLoginPoll, { status: 'approved' }>> {
  const { client, started, timing, say, restart } = o;
  const { deviceCode, userCode } = started;
  let intervalMs = Math.max(MIN_DEVICE_POLL_MS, Math.ceil(started.pollIntervalSeconds * 1000));
  const lifetimeSeconds = Math.min(started.expiresIn, MAX_DEVICE_LOGIN_SECONDS);
  const deadline = timing.nowMs() + lifetimeSeconds * 1000;
  // Slept before every poll, the first one included: never faster than the interval.
  let wait = intervalMs;
  for (;;) {
    await timing.sleep(wait, timing.signal);
    wait = intervalMs;
    if (timing.signal?.aborted) {
      throw new Error(`interrupted: nothing was stored and the code ${printable(userCode)} is dropped (a device login cannot be resumed): ${restart}`);
    }
    if (timing.nowMs() >= deadline + DEVICE_EXPIRY_GRACE_MS) {
      throw new Error(`the code ${printable(userCode)} expired before it was approved (it lives ${Math.round(lifetimeSeconds / 60)} min) and nothing was stored: ${restart}`);
    }
    try {
      const polled = await client.deviceLoginPoll(deviceCode, o.access);
      if (polled.status === 'approved') {
        return polled;
      }
      if (polled.status === 'denied') {
        throw new Error(`the request was denied in the relay console (a different code was chosen than the one shown here, or it was denied there): nothing was stored. If it was a mistake, ${restart}, and approve the request that shows this code`);
      }
      if (polled.status === 'expired') {
        throw new Error(`the code ${printable(userCode)} expired (or was already used) before it was approved: nothing was stored: ${restart}`);
      }
      if (polled.status === 'slow_down') {
        wait = Math.max(polled.retryAfterSeconds !== undefined ? polled.retryAfterSeconds * 1000 : intervalMs * 2, intervalMs);
        // Stay slower from now on.
        intervalMs = wait;
        say(`[warn] the relay asks for fewer checks: next check in ${Math.ceil(wait / 1000)} s
`);
      }
    } catch (e) {
      if (!(e instanceof RelayError)) {
        throw e;
      }
      if (e.status === 429) {
        wait = Math.max(e.retryAfterSeconds !== undefined ? e.retryAfterSeconds * 1000 : DEFAULT_DEVICE_RETRY_MS, intervalMs);
        say(`[warn] the relay is rate limiting: next check in ${Math.ceil(wait / 1000)} s
`);
      } else if (e.status === 0 || e.status >= 500) {
        say(`[warn] ${getErrorMessage(e)} (still waiting, retrying)
`);
      } else {
        throw e;
      }
    }
  }
}

// ---- Waiting for the decision ----

export const realTiming = (): Timing => ({
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) {
        return resolve();
      }
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      }
      signal?.addEventListener('abort', done, { once: true });
    }),
  nowMs: () => Date.now(),
  pollIntervalMs: DEFAULT_POLL_MS,
});

export type WaitOutcome = { kind: 'approved'; approval: unknown } | { kind: 'rejected' } | { kind: 'expired' } | { kind: 'timeout' } | { kind: 'interrupted' };

/**
 * Poll the candidacy until the admin decided, it expired (404), the timeout elapsed or the signal fired. Retry-After of
 * a 429 is honoured; a network failure or a 5xx is reported and retried until the deadline; anything else (revoked
 * token, 403) ends the wait with its own actionable message.
 */
export async function waitForDecision(
  client: RelayClient,
  id: string,
  options: { timing: Timing; timeoutMs: number; signal?: AbortSignal; warn: (text: string) => void },
): Promise<WaitOutcome> {
  const { timing, signal } = options;
  const deadline = timing.nowMs() + options.timeoutMs;
  for (;;) {
    if (signal?.aborted) {
      return { kind: 'interrupted' };
    }
    let wait = timing.pollIntervalMs;
    try {
      const status = await client.getCandidacy(id);
      if (status.status === 'approved') {
        return { kind: 'approved', approval: status.approval };
      }
      if (status.status === 'rejected') {
        return { kind: 'rejected' };
      }
    } catch (e) {
      if (!(e instanceof RelayError)) {
        throw e;
      }
      if (e.status === 404) {
        return { kind: 'expired' };
      }
      if (e.status === 429) {
        wait = Math.max(e.retryAfterSeconds !== undefined ? e.retryAfterSeconds * 1000 : DEFAULT_RETRY_MS, 0);
        options.warn(`[warn] the relay is rate limiting: next check in ${Math.ceil(wait / 1000)} s`);
      } else if (e.status === 0 || e.status >= 500) {
        options.warn(`[warn] ${getErrorMessage(e)} (still waiting, retrying)`);
      } else {
        throw e;
      }
    }
    if (signal?.aborted) {
      return { kind: 'interrupted' };
    }
    const remaining = deadline - timing.nowMs();
    if (remaining <= 0) {
      return { kind: 'timeout' };
    }
    if (wait >= remaining) {
      await timing.sleep(remaining, signal);
      return signal?.aborted ? { kind: 'interrupted' } : { kind: 'timeout' };
    }
    await timing.sleep(wait, signal);
  }
}

// ---- The whole flow ----

export interface FlowOptions {
  /** Pairing code. Absent: the relay token comes from a device login (or from the saved token with `resume`). */
  code?: string;
  resume: boolean;
  /**
   * `machine setup` found the relay token of this machine already saved (the login of the setup stored it, or an earlier run did): it is used
   * as it is, no second login and no pairing code. A candidacy saved earlier is reused, else a new one is posted. Unlike `resume`, the output says
   * "joined", not "resuming".
   */
  useSavedToken?: boolean;
  /** Absent: the relay of the saved token (resume only). There is no default relay: a first join must name it. */
  relayUrl?: string;
  force: boolean;
  wait: boolean;
  timeoutMs: number;
  /** Final code the admin read out, for a script without terminal (T-05: compared by a human before it is passed). */
  yesFinalCode?: string;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  timing: Timing;
  client?: RelayClient;
  now?: () => Date;
  hostname?: () => string;
  /** The allow-list question and what is done when the relay refuses the field. Absent: the candidacy carries no `policyMode`. */
  policy?: CandidacyPolicy;
  /** Human text of the progress (stdout, or stderr with --json). */
  say: (text: string) => void;
  /** Where the candidacy is announced (its candidacy code is shown only with --verbose). */
  onPosted: (info: JoinResult & { resumed: boolean }) => void;
  /**
   * Called after the candidacy is posted and before the wait, only when no approval was received yet. The machine that holds the
   * admin key approves itself there (it returns true when it did): the wait then ends at once and nobody else is asked.
   */
  beforeWait?: (state: CandidacyState) => Promise<boolean>;
  /** The relay login screen names itself (no step header does). Default: titled when no `step` callback is given. */
  titled?: boolean;
  /** Announces the step that begins (decision 67); the caller prints the header, or nothing when that step is not on its path. */
  step?: (key: 'login' | 'candidacy' | 'compare') => void;
}

export interface Enrolled {
  /** What happened to the encrypted admin key the approval carried (admin-key-distribution.md WP2): `text` starts with [ok] or [warn]; never the content of the file. */
  adminKeyCopy: { state: CopyState; text: string; /** The audit line could not be written (a running daemon owns the log, or a write error). */ auditWarning?: string };
  adminKeyId: string;
  adminPublicKey: string;
  finalCode: string;
  self: { uuid: string; name: string };
  peers: { uuid: string; name: string }[];
  /** The approval was signed by this very machine: it is the admin machine, the first of its network. */
  isAdminMachine: boolean;
}

export type FlowResult = { status: 'posted'; posted: JoinResult } | { status: 'enrolled'; posted: JoinResult; enrolled: Enrolled };

const normalizeCode = (code: string) => code.toUpperCase().replace(/[\s-]/g, '');

export async function runJoin(configDir: string, o: FlowOptions): Promise<FlowResult> {
  const info = exportMachineInfo(configDir);
  const hostname = o.hostname ?? osHostname;
  let relayUrl: string;
  let label: string;
  let client: RelayClient;
  let state: CandidacyState;
  let resumed = false;

  if (o.resume || o.useSavedToken === true) {
    const config = readRelayConfig(configDir);
    if (config === undefined) {
      throw new Error(`no relay token on this machine (${relayFile(configDir)} does not exist): run \`machine join\` (device login, approved in the relay console) or \`machine join <code>\` with a pairing code from the admin`);
    }
    if (o.relayUrl !== undefined && normalizeRelayUrl(o.relayUrl) !== config.relayUrl) {
      throw new Error(`the saved token belongs to ${config.relayUrl}, not ${normalizeRelayUrl(o.relayUrl)}: drop --relay, or run \`machine join <code> --relay <url> --force\` to replace the token`);
    }
    relayUrl = config.relayUrl;
    label = config.label;
    client = o.client ?? createRelayClient({ baseUrl: relayUrl, token: config.token });
    const saved = readCandidacy(configDir);
    // A candidacy saved by an older version was posted without the uuid: it cannot be approved, so a new one carries it.
    if (saved !== undefined && saved.uuid !== undefined) {
      state = saved;
      // Already posted: the answer is only kept (it is applied after the enrolment). A file without it (an older version) gets the question now.
      const mode = o.policy !== undefined ? await o.policy.choose() : undefined;
      if (mode !== undefined && state.policyMode !== mode) {
        state = { ...state, policyMode: mode };
        writeCandidacy(configDir, state);
      }
    } else {
      const mode = o.policy !== undefined ? await o.policy.choose() : undefined;
      state = await postNewCandidacy(configDir, client, info, hostname, o.policy !== undefined && mode !== undefined ? { mode, warn: o.policy.warn } : undefined);
    }
    resumed = o.resume;
  } else {
    const common = {
      relayUrl: o.relayUrl ?? noRelay(),
      force: o.force,
      ...(o.client ? { client: o.client } : {}),
      ...(o.now ? { now: o.now } : {}),
      hostname,
      ...(o.policy ? { policy: o.policy } : {}),
    };
    o.step?.('login');
    // No pairing code: device login, the user approves in the relay console.
    const joined = o.code !== undefined ? await joinRelay(configDir, { ...common, code: o.code }) : await joinWithDeviceLogin(configDir, { ...common, timing: o.timing, say: o.say, titled: o.titled ?? o.step === undefined });
    relayUrl = joined.relayUrl;
    label = joined.label;
    client = o.client ?? createRelayClient({ baseUrl: relayUrl, token: (readRelayConfig(configDir) as NonNullable<ReturnType<typeof readRelayConfig>>).token });
    state = readCandidacy(configDir) as CandidacyState;
  }

  o.step?.('candidacy');
  o.onPosted({ ...resultOf(relayUrl, label, state), resumed });
  const posted = resultOf(relayUrl, label, state);
  if (!o.wait) {
    return { status: 'posted', posted };
  }
  // Self-approval only for a candidacy that is still pending: a resume after an approval (or a rejection, or an expiry) goes to the wait, which handles each.
  let approvedHere = false;
  if (state.approval === undefined && o.beforeWait !== undefined) {
    const current = await client.getCandidacy(state.id).catch(() => undefined);
    if (current?.status === 'pending') {
      approvedHere = await o.beforeWait(state);
    }
  }

  const clock = o.now ?? (() => new Date());
  const stopped = (why: string) =>
    new Error(`${why}: the token is saved and the candidacy ${state.id} ${expiryText(state.expiresAt, Math.floor(clock().getTime() / 1000))}. Run \`machine join --resume\` to keep waiting`);

  for (let attempt = 0; state.approval === undefined; attempt++) {
    // The wait never outlasts the candidacy: a relay that forgets to answer 404 does not keep this client waiting.
    const untilExpiry = Math.max(0, state.expiresAt * 1000 - clock().getTime()) + CANDIDACY_EXPIRY_GRACE_MS;
    const cappedByExpiry = untilExpiry < o.timeoutMs;
    const timeoutMs = Math.min(o.timeoutMs, untilExpiry);
    if (!approvedHere || attempt > 0) {
      o.say(`Waiting for the admin, up to ${Math.max(1, Math.round(timeoutMs / 60_000))} min (Ctrl-C stops). On the admin machine run: machine admin approve\n`);
    }
    let outcome = await waitForDecision(client, state.id, { timing: o.timing, timeoutMs, ...(o.timing.signal ? { signal: o.timing.signal } : {}), warn: (t) => o.say(`${t}\n`) });
    if (outcome.kind === 'timeout' && cappedByExpiry) {
      outcome = { kind: 'expired' };
    }
    if (outcome.kind === 'approved') {
      // Kept before anything is verified or asked: the relay drops an approved entry after 5 minutes.
      // An approved answer without approval is kept as null: refused by the check, never polled again.
      state = { ...state, approval: outcome.approval ?? null, approvalReceivedAt: Math.floor(clock().getTime() / 1000) };
      writeCandidacy(configDir, state);
    } else if (outcome.kind === 'rejected') {
      deleteCandidacy(configDir);
      throw new Error(`the admin rejected this candidacy. The token is kept: if it was a mistake, ask the admin, then run \`machine join --resume\` to post a new candidacy`);
    } else if (outcome.kind === 'expired') {
      deleteCandidacy(configDir);
      if (!o.resume || attempt > 0) {
        throw new Error('the candidacy expired before the admin decided (it lives 15 minutes). The token is kept: run `machine join --resume` to post a new candidacy, then ask the admin to run `machine admin approve` again');
      }
      // Resume: the old candidacy is gone, a new one with a fresh random replaces it.
      o.say('[warn] the previous candidacy expired: posting a new one (the admin approves it again with `machine admin approve`)\n');
      state = await postNewCandidacy(configDir, client, info, hostname, o.policy !== undefined && state.policyMode !== undefined ? { mode: state.policyMode, warn: o.policy.warn } : undefined);
      o.onPosted({ ...resultOf(relayUrl, label, state), resumed: true });
    } else if (outcome.kind === 'timeout') {
      throw stopped(`no decision after ${Math.round(o.timeoutMs / 1000)} s`);
    } else {
      throw stopped('interrupted');
    }
  }

  const enrolled = await enroll(configDir, state, info, o);
  return { status: 'enrolled', posted, enrolled };
}

/** What the enrollment says when it stops: the relay flow can resume (`join --resume`), the introduction flow cannot (the window closes at the decision and the approval is not kept). */
export interface EnrollWords {
  /** After "ask the admin to approve again": how. */
  again: string;
  /** After "tell the admin": how to start over. */
  fresh: string;
  /** What happens to an approval that was not confirmed. */
  keep: string;
  /** No terminal to compare the code. */
  noTerminal: (code: string, adminRef: string) => string;
}

const RELAY_WORDS = (configDir: string): EnrollWords => ({
  again: 'run `machine join --resume`',
  fresh: 'run `machine join --resume` to post a new candidacy',
  keep: `The approval is kept in ${candidacyFile(configDir)}: run \`machine join --resume\` once you can answer`,
  noTerminal: (code, adminRef) => `Compare it with the one on ${adminRef}, then run \`machine join --resume --yes-final-code "${code}"\` (keep the quotes)`,
});

export type EnrollOptions = Pick<FlowOptions, 'now' | 'step' | 'say' | 'yesFinalCode' | 'ask'> & {
  words?: EnrollWords;
  /**
   * The introduction path (user decision 2026-12-21, threat-model T-05): the PIN proof, the two fingerprints compared by the person and the TLS session already authenticate both machines,
   * so no security code is shown or asked and the admin key of the approval is pinned at once. NEVER set on the relay path, where the relay could swap the admin key.
   */
  authenticatedIntroduction?: boolean;
};

export async function enroll(configDir: string, state: CandidacyState, info: MachineInfo, o: EnrollOptions): Promise<Enrolled> {
  const words = o.words ?? RELAY_WORDS(configDir);
  const now = Math.floor((o.now?.() ?? new Date()).getTime() / 1000);
  // A stored approval is only good for a short time after it was received (an old file without the date is as old as it gets).
  const tooOld = (at: number): string | undefined => {
    const received = state.approvalReceivedAt;
    if (received !== undefined && at - received <= APPROVAL_MAX_AGE_SECONDS) {
      return undefined;
    }
    const age = received === undefined ? 'its date of receipt is unknown' : `it was received ${Math.round((at - received) / 60)} min ago, the limit is ${APPROVAL_MAX_AGE_SECONDS / 60} min`;
    return `the approval is too old (${age}): ask the admin to approve again: ${words.again}. It was discarded and nothing was pinned or imported`;
  };
  const stale = tooOld(now);
  if (stale !== undefined) {
    deleteCandidacy(configDir);
    throw new Error(stale);
  }
  // Read before the check: a damaged identity file is its own error, not a reason to drop the approval.
  const identityPrivateKey = readMachine(configDir).identity.privateKeyPkcs8;
  let checked;
  try {
    checked = checkApproval(state.approval, info, now, state.random, identityPrivateKey);
  } catch (e) {
    // An approval that does not verify is useless: dropped, so that --resume posts a fresh candidacy.
    deleteCandidacy(configDir);
    throw new Error(`${(e as Error).message}. Nothing was pinned or imported. Do not trust this approval: tell the admin, then ${words.fresh}`);
  }

  const code = finalCode(info.identityPublicKey, checked.admin.adminPublicKey, state.random);
  // The admin machine is named when the approval carries it among the peers (always, unless the admin machine has no identity).
  const adminName = checked.approval.adminUuid === null ? undefined : checked.peerBodies.find((b) => b.uuid === checked.approval.adminUuid)?.name;
  const adminRef = adminName !== undefined ? `"${printable(adminName)}"` : 'the admin machine';
  // Throws when another admin key is already pinned: before the human is asked anything.
  const alreadyPinned = isAlreadyPinned(configDir, checked);
  if (o.authenticatedIntroduction !== true) {
    o.step?.('compare');
  }
  if (o.authenticatedIntroduction === true) {
    // Nothing to compare: the machine the key came from was authenticated by the PIN proof and the fingerprints.
  } else if (alreadyPinned) {
    // The first machine of a network created this admin key itself: no code, and nothing to explain. Any other machine says why it is not asked.
    if (checked.approval.adminUuid !== checked.selfBody.uuid) {
      o.say(`${blankBefore(o.say)}Admin key ${checked.admin.adminKeyId} is already pinned here: no security code to compare.\n`);
    }
  } else {
    o.say(`${blankBefore(o.say)}Security code   ${code}\n`);
    const keep = words.keep;
    if (o.yesFinalCode !== undefined) {
      if (normalizeCode(o.yesFinalCode) !== normalizeCode(code)) {
        throw new Error(`--yes-final-code "${o.yesFinalCode}" does not match the security code ${code}: the admin key was NOT pinned. Either you mistyped it, or the admin key offered here is not the one of the admin (a swapped key): ask the admin to read the code again. ${keep}`);
      }
    } else {
      let answer: string;
      try {
        // The reason is in the question itself (docs: "Why the security code is compared on the joining machine"; threat-model T-05).
        answer = await o.ask(`This pins the admin key ${checked.admin.adminKeyId}. Same code on ${adminRef}? [y/N] `);
      } catch (e) {
        if (e instanceof PromptTimeoutError) {
          throw e;
        }
        throw new Error(`no terminal to confirm the security code ${code}: the admin key was NOT pinned. ${words.noTerminal(code, adminRef)}. ${keep}`);
      }
      if (!/^\s*(y|yes)\s*$/i.test(answer)) {
        throw new Error(`security code not confirmed: the admin key was NOT pinned. ${keep}`);
      }
    }
  }

  // The questions can take long (--prompt-timeout up to an hour): the age is checked again at the moment of the pin.
  const later = Math.floor((o.now?.() ?? new Date()).getTime() / 1000);
  const staleNow = tooOld(later);
  if (staleNow !== undefined) {
    deleteCandidacy(configDir);
    throw new Error(staleNow);
  }
  const copy = applyApproval(configDir, checked, later);
  deleteCandidacy(configDir);
  const copyAuditWarning = recordCopyAudit(configDir, copy, checked.admin.adminKeyId, later);
  return {
    adminKeyCopy: { ...describeCopyOutcome(copy, configDir), ...(copyAuditWarning !== undefined ? { auditWarning: copyAuditWarning } : {}) },
    adminKeyId: checked.admin.adminKeyId,
    adminPublicKey: checked.admin.adminPublicKey,
    finalCode: code,
    self: { uuid: checked.selfBody.uuid, name: checked.selfBody.name },
    peers: checked.peerBodies.map((b) => ({ uuid: b.uuid, name: b.name })),
    isAdminMachine: checked.approval.adminUuid === checked.selfBody.uuid,
  };
}

/** There is no default relay: reaching this means the caller forgot to resolve it (the CLI reports it as a usage error). */
function noRelay(): never {
  throw new Error('no relay given: pass the relay to `machine join <relay-host-or-url>`');
}
