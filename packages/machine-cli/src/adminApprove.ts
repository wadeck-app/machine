import { adminLoginFix, capitalized, ADMIN_TOKEN_WHY } from './adminAccess.js';
import { existsSync } from 'node:fs';
import { finalCode, formatFullKeyFingerprint, localModeApprovalNotice, tryKeyId, printableAscii as printable, reviewCandidacy as reviewCoreCandidacy, type CandidacyProblem, type PolicyMode } from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin, unlockAdminKey, type Prompt } from './admin.js';
import { withPassphraseRetry } from './passphraseRetry.js';
import { adminKeyFileForApproval } from './adminKeyCopy.js';
import { recordCopySent } from './adminKeyCopyLedger.js';
import { sealApproval, sealBundle } from './approval.js';
import { distributeAdminRenewal, distributeMachine, formatForCli, type DistributionReport, type FormattedDistribution } from './distribute.js';
import { directDeliveryFor, type DirectDelivery } from './directDelivery.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { clockText, expiryText } from './humanTime.js';
import { PromptTimeoutError } from './prompt.js';
import { blankBefore, createSteps, trackedSay } from './steps.js';
import { NotInitializedError } from './errors.js';
import { exportMachineInfo, importPeer, installedRevocations, loadNetwork, registerMachine, trustedRegistrations, type MachineInfo, type PeerBundle } from './network.js';
import { viaAdminToken } from './adminRelay.js';
import { createRelayClient, normalizeRelayUrl, type RelayClient } from './relayClient.js';
import { noRelayClient } from './noRelayClient.js';
import { readRelayAdminConfig, readRelayConfig, relayAdminFile, writeRelayAdminConfig } from './relayStore.js';

// Admin side of the enrollment by candidacy (decisions 35, 35a, 37): list what machines asked to join, recompute the
// verification code from the key and random AS RECEIVED (the relay is untrusted, a code string it sends proves
// nothing; shown as information and checked against any code the relay sends), show who asks (name, address, key fingerprint), ask the admin passphrase (typing it is the confirmation: empty or Ctrl-C refuses, no y/N),
// sign the registration and send the decision, then print the security code (the final code): the one human comparison (decisions 50, 55).
// The candidacy code is recomputed and checked but shown only with --verbose. A different security code on the new machine means a swapped key: `machine admin revoke <name>`.

const MAX_APPROVAL_BYTES = 16 * 1024;

// ---- admin login: the admin token of the relay (machine-admin scope) ----

/** The one missing step, with the exact command: the admin token is a human step in the relay console (decision 50). */
export function missingAdminTokenMessage(configDir: string, relayUrl?: string): string {
  return `no admin relay token on this machine (${relayAdminFile(configDir)} does not exist): ${ADMIN_TOKEN_WHY}. ${capitalized(adminLoginFix({ relay: relayUrl ?? '<relay-host>' }))}`;
}

/** No admin relay token (and no introduction window): `message` is the whole sentence (log, other callers); the screen says `cause` and `fix` only. */
export class MissingAdminTokenError extends Error {
  readonly short = 'no admin relay token on this machine';
  constructor(message: string, readonly fix: string) {
    super(message);
    this.name = 'MissingAdminTokenError';
  }
}

export interface AdminLoginOptions {
  code: string;
  relayUrl: string;
  force: boolean;
  /** Tests inject a client; the default talks to the relay over the network. */
  client?: RelayClient;
  now?: () => Date;
  /** `--full-access` was given with the code: a FULL-ACCESS token is accepted (else it is refused, never stored by surprise). */
  fullAccess?: boolean;
}

/**
 * Claim a pairing code that gives an admin token (scopes ["machine-admin"]; full access only with `fullAccess`: the opposite of `join`, which
 * refuses both) and store it in `_secrets_/relay-admin.json`. A plain machine token is refused by the client: it could neither list nor decide.
 * `scopes` is null for a full-access token, which the caller must warn about.
 */
export async function adminLogin(configDir: string, options: AdminLoginOptions): Promise<{ relayUrl: string; label: string; scopes: string[] | null }> {
  const relayUrl = normalizeRelayUrl(options.relayUrl);
  // Before the one-shot code is spent.
  if (readRelayAdminConfig(configDir) !== undefined && !options.force) {
    throw new Error(`this machine already holds an admin relay token (${relayAdminFile(configDir)}): pass --force with a new pairing code to replace it (the old token is then forgotten, not revoked: revoke it in the relay console)`);
  }
  const client = options.client ?? createRelayClient({ baseUrl: relayUrl });
  const claimed = await client.claimPairing(options.code, options.fullAccess === true ? 'admin-full' : 'admin');
  const claimedAt = (options.now?.() ?? new Date()).toISOString();
  try {
    writeRelayAdminConfig(configDir, { relayUrl, token: claimed.token, label: claimed.label, claimedAt }, options.force);
  } catch (e) {
    throw new Error(`the pairing code was claimed but the token could not be saved (${(e as Error).message}): the code is used up and the token is lost; revoke it in the relay console and open a new pairing`);
  }
  return { relayUrl, label: claimed.label, scopes: claimed.scopes };
}

// ---- reviewing what the relay lists ----

export interface CandidacyView {
  id: string;
  name: string;
  hostname: string;
  identityPublicKey: string;
  random: string;
  observedIp: string;
  createdAt: number;
  expiresAt: number;
  uuid: string | undefined;
  /** Relay that binds a uuid to a token at approval (relay-api.md, ownership bound at approval): the uuid is already bound. Absent: the relay did not say. */
  uuidBound: boolean | undefined;
  /** The label of the token the uuid is bound to, as the relay says it (informative only; "(revoked token)" when that token is gone). */
  boundTokenLabel: string | undefined;
  /** True: the uuid is bound to the token that posted THIS candidacy (a re-approval, not a rebind). Absent: the relay did not say. */
  boundToCandidateToken: boolean | undefined;
  /** The allow list the candidate says it chose (decision 135): an intent the relay carries, unsigned. Absent: not declared. */
  policyMode: PolicyMode | undefined;
  /** The relay sent a value that is neither admin nor local. */
  policyModeUnusable: boolean;
  /** Where the candidacy came from: absent is the relay; `introduction`: the window of this machine's daemon (`machine admin invite`), `observedIp` is the address this machine saw. */
  source?: 'introduction';
  /** Full fingerprint of identityPublicKey, computed here from the key as received (never a field of the answer). For a candidate of the introduction window that key is the one of the TLS session that proved the PIN. Absent: the key is unusable (a blocker says so). */
  fingerprint: string | undefined;
  /** Recomputed here from identityPublicKey and random, never taken from the relay. */
  code: string;
  /** Why this candidacy must not be approved (reject stays possible). */
  blockers: string[];
}

/** The words of the terminal for what core found wrong with a candidacy (the page words the same facts its own way). */
function blockerText(problem: CandidacyProblem, nowSeconds: number): string {
  switch (problem.kind) {
    // A date the relay sent in a form that cannot be read is worded as a missing one here (the client already turned the dates into epoch seconds, or failed).
    case 'missing':
    case 'bad-date':
      return `the relay sent no "${problem.field}"`;
    case 'bad-name':
      return `the machine name is invalid (${problem.detail})`;
    case 'bad-key':
      return 'identityPublicKey is not an Ed25519 public key';
    case 'code-uncomputable':
      return `the verification code cannot be computed from the key and random of the relay (${problem.message})`;
    case 'relay-code-mismatch':
      return `the relay sent a verification code (${printable(problem.given)}) that does not match the key and random it sent (they give ${problem.computed}): the relay is inconsistent or swapped the key; do NOT approve`;
    case 'uuid-missing':
      return 'the candidacy carries no uuid (posted by an older `machine join`, or the relay dropped it): this machine cannot sign a registration without inventing one. Reject it, and ask the candidate to run `machine join --resume` on the machine, which posts a new candidacy with its uuid';
    case 'uuid-invalid':
      return 'the uuid sent by the relay is not a lower-case UUID';
    case 'bad-boolean':
      return `the relay sent an invalid "${problem.field}" (not true or false): it may be an incompatible version`;
    case 'expired':
      return `this candidacy ${expiryText(problem.expiresAt, nowSeconds)}: the candidate must post a new one (\`machine join --resume\`)`;
  }
}

export function reviewCandidacy(raw: unknown, nowSeconds: number): CandidacyView {
  const r = reviewCoreCandidacy(raw, nowSeconds);
  return {
    id: r.id,
    name: r.name,
    hostname: r.hostname,
    identityPublicKey: r.identityPublicKey,
    random: r.random,
    observedIp: r.observedIp,
    // 0 = unknown (a blocker says so): the rest of this file reads 0 as "no date".
    createdAt: r.createdAt ?? 0,
    expiresAt: r.expiresAt ?? 0,
    uuid: r.uuid,
    uuidBound: r.uuidBound,
    boundTokenLabel: r.boundTokenLabel,
    boundToCandidateToken: r.boundToCandidateToken,
    policyMode: r.policyMode,
    policyModeUnusable: r.policyModeUnusable,
    fingerprint: ((kid) => (kid === undefined ? undefined : formatFullKeyFingerprint(kid)))(tryKeyId(r.identityPublicKey)),
    code: r.code ?? '(cannot be computed)',
    blockers: r.problems.map((p) => blockerText(p, nowSeconds)),
  };
}

/**
 * What approving a uuid that is already bound to ANOTHER token does, to be read before answering (relay-api.md, ownership bound at approval).
 * Only when `uuidBound && !boundToCandidateToken`: a relay that does not say whom the binding is for is read the safe way (a rebind).
 */
function bindingWarning(v: CandidacyView): string | undefined {
  if (v.uuidBound !== true || v.boundToCandidateToken === true) {
    return undefined;
  }
  const which = v.boundTokenLabel !== undefined ? `the token labelled "${printable(v.boundTokenLabel)}"` : 'another token (the relay did not say which)';
  return `the uuid is already bound to ${which}`;
}

function age(nowSeconds: number, createdAt: number): string {
  const seconds = Math.max(0, nowSeconds - createdAt);
  return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

export function formatList(views: CandidacyView[], nowSeconds: number, verbose: boolean, readOnly = false): string {
  const lines = [readOnly ? `${views.length} pending candidac${views.length === 1 ? 'y' : 'ies'} waiting for approval:` : `${views.length} pending candidacy(ies); approve one with \`machine admin approve <id>\` (a unique prefix of the id is enough):`];
  for (const v of views) {
    lines.push(`  ${printable(v.id)}  ${printable(v.name)}  host ${printable(v.hostname)}  from ${printable(v.observedIp)}${v.source === 'introduction' ? ` (introduction window of this machine)  key fingerprint ${v.fingerprint ?? '(unusable key)'}` : ''}  age ${age(nowSeconds, v.createdAt)}${v.policyMode !== undefined ? `  allow list ${v.policyMode}` : ''}${verbose ? `  candidacy code ${v.code}` : ''}`);
    const binding = bindingWarning(v);
    if (binding !== undefined) {
      lines.push(`    [warn] ${binding}: approving replaces that binding (the old token then no longer works for this machine)`);
    }
    for (const b of v.blockers) lines.push(`    [warn] cannot be approved: ${b}`);
  }
  if (readOnly) {
    lines.push('Approve: machine admin approve [<id>] (a unique prefix of the id is enough)');
  }
  return `${lines.join('\n')}\n`;
}

/**
 * What the person reads before the passphrase: who asks and from where, the key fingerprint to compare (introduction window), and the warnings that change the decision. Nothing else.
 * Typing the passphrase is the confirmation: there is no y/N question.
 */
function formatDetail(v: CandidacyView, verbose: boolean, lead: string): string {
  const binding = bindingWarning(v);
  const name = printable(v.name);
  // One block per fact, a blank line between blocks: the values to compare sit alone on their line.
  const blocks = [
    `  New machine   ${name}   (${printable(v.observedIp)})`,
    ...(v.source === 'introduction' ? [`      Fingerprint   ${v.fingerprint ?? '(unusable key)'}`, `  It must read the same on "${name}".`] : []),
    ...(binding !== undefined ? [`  [warn] ${binding}: approving replaces that binding (the old token then no longer works for this machine)`] : []),
    // What the candidate chose changes what the policies signed for it do (policy-mode-exposure.md): said only when it is not the default.
    ...(v.policyMode === 'local' ? [`  [warn] candidate chose allow list: local. ${localModeApprovalNotice(name)}`] : []),
    // Decision 55: the candidacy code is internal (recomputed here from the key and random received); the one comparison is the security code.
    ...(verbose ? [`  Candidacy code (--verbose; there is nothing to compare)\n\n      ${v.code}`] : []),
  ];
  return `${lead}${blocks.join('\n\n')}\n\n`;
}

/** The label of the passphrase prompt in the screen of the approval: the same question, said once, with the way out. */
const approvalPromptLabel = (label: string): string => label.replace(/^Hint: /, '  Hint: ').replace(/Admin passphrase: $/, '  Admin passphrase (Enter alone cancels): ');

// ---- the approval ----

/** The candidacy of the introduction window of this machine's daemon (relay-free.md 3.1): the approver reads it like a relay candidacy and answers it through the daemon. */
export interface IntroductionSource {
  /** `unavailable`: why the window cannot be asked (no daemon): said only when nothing else can be approved either. */
  list(): Promise<{ candidacies: unknown[]; unavailable?: string }>;
  /** Throws an Error whose message names the cause and the fix. */
  decide(id: string, decision: { approval: unknown } | { reject: true }): Promise<void>;
  /** After the approval: one sealed document for the approved machine over its introduction session; resolves when it acknowledged. Throws an Error whose message names the cause. */
  deliver(id: string, document: unknown): Promise<void>;
  /** Nothing more comes for the approved machine (best effort, never throws). */
  finish(id: string): Promise<void>;
}

export interface ApproveOptions {
  /** The window of this machine's daemon, listed next to the relay candidacies. Absent: relay only. */
  introduction?: IntroductionSource;
  /** Candidacy id or unique prefix. Absent: none or several are listed, exactly one is approved directly. */
  id?: string;
  /**
   * `machine join` on the machine that holds the admin key: the candidacy it just posted, approved here without the y/N question and
   * without the details (the relay's copy must match every field, or nothing is signed). The passphrase is still asked.
   */
  selfJoin?: { id: string; uuid: string; identityPublicKey: string; random: string; name: string };
  /** `machine admin` alone (decision 66): only list what is pending, even when exactly one is. Never asks, never approves. */
  listOnly?: boolean;
  /** Absent: the relay of the saved admin token; a different one is refused. */
  relayUrl?: string;
  /** An explicit limit of the registration, 1 to 3650 days. Absent: no expiry (decision 130). */
  days?: number | undefined;
  reject: boolean;
  /** Also show the candidacy code (internal by default, decision 55). */
  verbose?: boolean;
  /** Hidden passphrase prompt. */
  prompt: Prompt;
  /** Print the step headers of `machine admin approve` (decision 67). Off for the approval inside `join` and `setup`, which have their own steps. */
  headers?: boolean;
  /** Replaces the line that announces the passphrase prompt (the caller already holds the passphrase and says so itself). */
  signingNote?: string;
  /** Not used by the approval any more (typing the passphrase is the confirmation, no y/N question): kept only so the callers that still pass it compile. */
  ask?: (label: string) => Promise<string>;
  /** Human text (stdout, or stderr with --json). */
  say: (text: string) => void;
  /** `out.detail`: where the technical facts of the distribution go (the command log). */
  detail?: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  client?: RelayClient;
}

/**
 * The other peers could not be told (an exception, not a per-machine failure): `[fail] <cause>` then ONE `Fix:` line. The approval stands; the caller keeps `failed: true` (exit code unchanged).
 * `about` is what was being sent ("the renewal of "x"" or ""x"").
 */
export function distributionFailedText(i: { about: string; cause: string; retry: string; renewal?: boolean }): string {
  const verb = i.renewal === true ? 'to send it again' : 'to send what is missing';
  return `[fail] the other peers could not be informed about ${i.about}: ${i.cause}\nFix: the approval stands (nothing was undone): run \`${i.retry}\` ${verb} (safe to run again)\n`;
}

export type ApproveResult =
  | { kind: 'list'; candidacies: CandidacyView[] }
  | { kind: 'rejected'; candidacy: CandidacyView }
  | {
      kind: 'approved';
      candidacy: CandidacyView;
      finalCode: string;
      adminKeyId: string;
      registered: { uuid: string; name: string };
      /** What was sent to the other peers (distribution.md). A failure never undoes the approval: `formatted.failed` makes the command exit 1. */
      distribution: { report: DistributionReport | undefined; formatted: FormattedDistribution };
    };

/**
 * The delivery of an approval: the other machines directly (their address and pair secret are known), the approved machine over its introduction session when it came through the window of this
 * machine. A document handed over that way is installed by the new machine once its human confirmed the security code, so the report says "handed over".
 */
export function directFor(configDir: string, now: () => number, via: { intro: Pick<IntroductionSource, 'deliver'>; id: string; uuid: string } | undefined): DirectDelivery {
  const base = directDeliveryFor(configDir, { now, wake: currentDeliveryWake() });
  if (via === undefined) {
    return base;
  }
  return async (to, document) => {
    if (to.uuid !== via.uuid) {
      return base(to, document);
    }
    const started = performance.now();
    try {
      await via.intro.deliver(via.id, document);
      return { ok: true, outcome: 'installed', handedOver: true, ms: Math.round(performance.now() - started) };
    } catch (e) {
      return { ok: false, code: 'unreachable', cause: (e as Error).message, ms: Math.round(performance.now() - started) };
    }
  };
}

function pick(views: CandidacyView[], id: string): CandidacyView {
  const exact = views.filter((v) => v.id === id);
  const matches = exact.length > 0 ? exact : views.filter((v) => v.id.startsWith(id));
  if (matches.length === 0) {
    throw new Error(`no pending candidacy matches "${id}": run \`machine admin approve\` without an id to list them (a candidacy lives 15 minutes; the candidate can run \`machine join --resume\` to post a new one)`);
  }
  if (matches.length > 1) {
    throw new Error(`"${id}" matches ${matches.length} candidacies (${matches.map((m) => printable(m.id)).join(', ')}): type more characters of the id`);
  }
  return matches[0] as CandidacyView;
}

export async function runApprove(configDir: string, options: ApproveOptions): Promise<ApproveResult> {
  // The step headers see how the prose ended (one blank line between, never two).
  const o: ApproveOptions = { ...options, say: trackedSay(options.say) };
  if (!existsSync(adminKeyFile(configDir))) {
    throw new Error(`this machine has no admin key (${adminKeyFile(configDir)} does not exist): run \`machine admin init\` here, or run this command on the machine that holds the admin key`);
  }
  const pin = readAdminPin(configDir);
  const config = readRelayAdminConfig(configDir);
  const intro = o.introduction;
  // Both sources are read (relay-free.md 3.1): the relay when this machine has its admin token, the introduction window when its daemon has one.
  const introListed = intro === undefined ? undefined : await intro.list();
  if (config === undefined && (intro === undefined || introListed?.unavailable !== undefined)) {
    const relayUrl = o.relayUrl ?? readRelayConfig(configDir)?.relayUrl;
    const base = missingAdminTokenMessage(configDir, relayUrl);
    const fix = `run \`machine admin login --relay ${relayUrl ?? '<relay-host>'}\` and confirm the request in the relay console${intro !== undefined ? '; without a relay, start the daemon (`machine startup enable`) and run `machine admin invite`' : ''}`;
    throw new MissingAdminTokenError(introListed?.unavailable !== undefined ? `${base}. Without a relay: run \`machine admin invite\` on this machine (${introListed.unavailable})` : base, fix);
  }
  if (config !== undefined && o.relayUrl !== undefined && normalizeRelayUrl(o.relayUrl) !== config.relayUrl) {
    throw new Error(`the saved admin token belongs to ${config.relayUrl}, not ${normalizeRelayUrl(o.relayUrl)}: drop --relay, or replace the token: ${adminLoginFix({ relay: '<url>', force: true })}`);
  }
  const client: RelayClient | undefined = config === undefined ? undefined : (o.client ?? createRelayClient({ baseUrl: config.relayUrl, token: config.token }));
  // What goes to the other machines: the relay inbox when there is a relay, else direct delivery only (a machine that cannot be reached is reported with its retry command).
  const sendClient: RelayClient = client ?? noRelayClient();

  const views: CandidacyView[] = [];
  if (client !== undefined) {
    try {
      const listed = await viaAdminToken(() => client.listCandidacies());
      views.push(...listed.map((c) => reviewCandidacy(c, o.now())));
    } catch (e) {
      // A relay that cannot be asked must not hide the candidate that knocked on this machine.
      if (introListed === undefined || introListed.candidacies.length === 0) {
        throw e;
      }
      o.say(`[warn] the relay could not be asked (${(e as Error).message}): only the candidacy of the introduction window is listed\n`);
    }
  }
  const decide = async (view: CandidacyView, decision: { decision: 'approve'; approval: unknown } | { decision: 'reject' }): Promise<void> => {
    if (view.source === 'introduction') {
      await (intro as IntroductionSource).decide(view.id, decision.decision === 'approve' ? { approval: decision.approval } : { reject: true });
    } else {
      await viaAdminToken(() => (client as RelayClient).decideCandidacy(view.id, decision));
    }
  };
  for (const c of introListed?.candidacies ?? []) views.push({ ...reviewCandidacy(c, o.now()), source: 'introduction' });

  // Without an id: none or several are listed; exactly ONE goes straight to its details (no id to copy).
  let wanted = o.id ?? o.selfJoin?.id;
  if (wanted === undefined) {
    if (o.listOnly === true) {
      o.say(views.length === 0 ? `no pending candidacy: nothing waits for approval. A new machine asks to join with \`machine join <relay>\` (its candidacy appears here at once)${intro !== undefined ? '; without a relay, run `machine admin invite` here, then `machine join --via <host:port>` on the new machine' : ''}\n` : formatList(views, o.now(), o.verbose === true, true));
      return { kind: 'list', candidacies: views };
    }
    if (views.length === 0) {
      o.say(`no pending candidacy: on the new machine run \`machine join <relay>\` (its candidacy appears here at once), then run \`machine admin approve\` again${intro !== undefined ? '. Without a relay: run `machine admin invite` here, then `machine join --via <host:port>` on the new machine' : ''}\n`);
      return { kind: 'list', candidacies: views };
    }
    if (views.length > 1) {
      o.say(formatList(views, o.now(), o.verbose === true));
      return { kind: 'list', candidacies: views };
    }
    wanted = (views[0] as CandidacyView).id;
  }

  // Without a relay the window of the daemon is the only source: an id it does not list means the window is closed (Ctrl-C, time-out, restart) and the candidate is gone.
  if (client === undefined && intro !== undefined && !views.some((v) => v.id.startsWith(wanted as string))) {
    throw new Error('the window is closed (Ctrl-C or timeout).\nRun `machine admin invite` again, then `machine join` on the new machine.');
  }
  const view = pick(views, wanted);
  // This machine approving the candidacy it posted itself a moment ago: the relay's copy must be exactly that one.
  const joining = o.selfJoin;
  if (joining !== undefined && (view.id !== joining.id || view.uuid !== joining.uuid || view.identityPublicKey !== joining.identityPublicKey || view.random !== joining.random || view.name !== joining.name)) {
    throw new Error(`the relay lists a candidacy ${printable(view.id)} that is not the one this machine just posted (key, name, uuid or random differ): nothing was signed or sent. Do not trust this relay answer; run \`machine join --resume\` to post a new candidacy`);
  }
  // The questions can take minutes: a candidacy that expired meanwhile is not signed for (the relay would refuse the decision anyway).
  const stillPending = (when: string): void => {
    if (view.expiresAt !== 0 && o.now() >= view.expiresAt) {
      throw new Error(`the candidacy ${printable(view.id)} ${expiryText(view.expiresAt, o.now())}, ${when}: nothing was signed or sent. Ask the candidate to run \`machine join --resume\` and approve the new candidacy`);
    }
  };
  // The very first machine of a network is its admin machine: its own candidacy is approved here, and it is no peer of itself.
  let adminInfo: MachineInfo | undefined;
  try {
    adminInfo = exportMachineInfo(configDir);
  } catch (e) {
    if (!(e instanceof NotInitializedError)) {
      throw e;
    }
  }
  const selfApproval = adminInfo !== undefined && adminInfo.uuid === view.uuid;
  // The steps of this path (decision 67), known before the first one: the other peers are told only when there is somebody to tell. A rejection and
  // the approval inside `join`/`setup` (the caller's own steps) print no header.
  const nobodyToTell = selfApproval && trustedRegistrations(configDir, o.now()).length === 0;
  const stepsOf =
    o.headers === true && joining === undefined && !o.reject
      ? createSteps(o.say, [
          { key: 'candidacy', title: 'Pending candidacy' },
          { key: 'sign', title: 'Passphrase and signature' },
          // An introduction has no security code (user decision 2026-12-21: the PIN proof and the fingerprints authenticate both machines).
          ...(view.source === 'introduction' ? [] : [{ key: 'code', title: 'Security code' }]),
          ...(nobodyToTell ? [] : [{ key: 'distribute', title: 'Documents distributed' }]),
        ])
      : undefined;
  stepsOf?.begin('candidacy');
  // The details of a candidacy this very command just posted are the machine's own: not repeated.
  if (joining === undefined) {
    o.say(formatDetail(view, o.verbose === true, blankBefore(o.say)));
  } else {
    const binding = bindingWarning(view);
    // The caller says the enrollment in one line: the self-approval is a fact for the log.
    o.detail?.(`approve: this machine holds the admin key and approves its own candidacy "${printable(view.name)}" (nothing to compare, nobody else to ask)`);
    if (binding !== undefined) {
      o.say(`[info] ${binding}: it is this machine's own uuid, its new token replaces the old binding\n`);
    }
  }

  if (o.reject) {
    await decide(view, { decision: 'reject' });
    o.say(`[ok] candidacy ${printable(view.id)} rejected: ${view.source === 'introduction' ? 'the candidate is told now' : 'the candidate is told on its next check'}\n`);
    return { kind: 'rejected', candidacy: view };
  }

  if (view.blockers.length > 0) {
    throw new Error(`refusing to approve ${printable(view.id)}: ${view.blockers.join('; ')}. Nothing was signed or sent (\`machine admin approve ${printable(view.id)} --reject\` rejects it)`);
  }
  const uuid = view.uuid as string;
  // The encrypted admin key file of THIS machine goes into the approval as it is (admin-key-distribution.md WP2): the passphrase is not asked for it and never travels.
  // A file that is damaged or of another key stops here, before the question and the signature.
  const adminKeyCopy = adminKeyFileForApproval(configDir, pin);

  // A candidacy that takes the uuid of this machine with another key or name is not this machine (a squatter): refused before anything is asked or signed.
  if (joining !== undefined && !selfApproval) {
    throw new Error('internal: a self-join approval was requested for a uuid that is not this machine: nothing was signed or sent');
  }
  if (adminInfo !== undefined && selfApproval && (adminInfo.identityPublicKey !== view.identityPublicKey || adminInfo.name !== view.name)) {
    throw new Error(
      `refusing to approve ${printable(view.id)}: it claims the uuid of this machine (${uuid}) with another key or name than this machine has. Nothing was signed or sent (\`machine admin approve ${printable(view.id)} --reject\` rejects it)`,
    );
  }

  // A uuid this machine already trusts with another identity key is a replacement of the key, not a renewal: only when the relay says the
  // uuid is bound (the explicit rebind, confirmed below) is it allowed.
  const known = selfApproval ? undefined : loadNetwork(configDir, o.now()).directory.find(uuid);
  const keyChanged = known !== undefined && known.identityPublicKey !== view.identityPublicKey;
  if (keyChanged && view.uuidBound !== true) {
    throw new Error(
      `refusing to approve ${printable(view.id)}: it claims the uuid of "${printable(known?.name ?? view.name)}" (${uuid}), already trusted here, with another identity key. The relay does not say that the uuid is bound to a token (uuidBound is not true), so this cannot be told from someone taking the uuid. Nothing was signed or sent. Reject it (\`machine admin approve ${printable(view.id)} --reject\`); if the machine really has a new key, revoke the old machine (\`machine admin revoke ${printable(view.name)}\`) and enroll it again`,
    );
  }
  // A machine revoked on this machine that asks again (`join --resume` after a revoke): approving enrolls it again with a new registration.
  const revokedBefore = view.uuid === undefined ? undefined : installedRevocations(configDir).filter((entry) => entry.uuid === view.uuid).at(-1);
  if (revokedBefore !== undefined) {
    o.say(`  [warn] this machine was REVOKED on this machine earlier (serial ${revokedBefore.serial}): approving it enrolls it again with a new registration.\n  To refuse it instead, run:   machine admin approve ${printable(view.id)} --reject\n\n`);
  }
  if (keyChanged) {
    o.say('  [warn] this uuid is already trusted here with another identity key: approving replaces the old key on this machine (it is not revoked)\n\n');
  }
  // Typing the passphrase IS the confirmation (no y/N before it): an empty answer or Ctrl-C refuses, a wrong one fails when the key is decrypted (nothing is signed or sent either way).
  // One passphrase typed, used for both registrations of this command, then dropped with the process.
  let typed: string | undefined;
  const prompt: Prompt = async (label) => {
    if (typed !== undefined) {
      return typed;
    }
    let answer: string;
    try {
      answer = await o.prompt(approvalPromptLabel(label));
    } catch (e) {
      if (e instanceof PromptTimeoutError || !/^cancelled/i.test((e as Error).message)) {
        throw e;
      }
      throw new Error('not approved: cancelled. Nothing was signed or sent');
    }
    if (answer === '') {
      throw new Error('not approved: no passphrase typed. Nothing was signed or sent');
    }
    return (typed = answer);
  };
  stepsOf?.begin('sign');
  // The details above end with a blank line: the passphrase prompt follows them directly. A caller that already holds the passphrase says so itself.
  if (o.signingNote !== undefined) {
    o.say(o.signingNote);
  }
  // A wrong passphrase is asked again (PASSPHRASE_ATTEMPTS in all, the same hint), it never ends the command at the first typo; a damaged key file is not retried.
  const self: PeerBundle = await withPassphraseRetry(
    () => registerMachine(configDir, { v: 1, uuid, name: view.name, identityPublicKey: view.identityPublicKey }, { now: o.now, prompt, validForDays: o.days }),
    (line) => o.say(`  ${line}\n`),
    // The wrong answer is forgotten: the prompt asks again.
    () => {
      typed = undefined;
    },
  );

  // The candidate also gets this machine as a peer, with the SAME pair secret, and this machine trusts the candidate with it
  // (the pairing of `machine admin register --secret-from`). The pair secrets this machine shares with its existing peers
  // are not given to a third machine.
  const peers: PeerBundle[] = [];
  let adminSelfImported = false;
  let adminUuid: string | null = null;
  if (adminInfo === undefined) {
    o.say('\n  [warn] this machine has no identity (`machine init`): the candidate is enrolled without this machine as a peer\n');
  } else {
    adminUuid = adminInfo.uuid;
    // The candidate is this machine: no peer entry, no pair secret with itself, nothing to import.
    if (!selfApproval) {
      peers.push(await registerMachine(configDir, adminInfo, { now: o.now, prompt, validForDays: o.days, pairSecret: self.pairSecret }));
      adminSelfImported = true;
    }
  }

  // The relay is untrusted and reads everything it carries: the pair secrets are sealed to the identity key of the candidate
  // (decision 22), bound to this admin machine, the candidate, the candidacy random and the entry they sit in.
  const parts = (slot: string) => ({ adminUuid, candidateUuid: uuid, random: view.random, slot });
  const sealedSelf = sealBundle(self, view.identityPublicKey, parts('self'));
  const sealedPeers = peers.map((p) => sealBundle(p, view.identityPublicKey, parts(`peer:${p.registration.body.uuid}`)));

  // `random` binds the approval to this candidacy (unsigned: the relay can set it, so it only catches old or mixed-up approvals).
  const plainApproval = { v: 1, self: sealedSelf, admin: { v: 1, adminPublicKey: pin.adminPublicKey, adminKeyId: pin.adminKeyId }, adminUuid, peers: sealedPeers, random: view.random, ...(adminKeyCopy !== undefined ? { adminKeyFile: adminKeyCopy } : {}) };
  // The whole approval is sealed to the candidate too (decision 78): the relay stores one blob and the `random` it already holds, never a registration or the admin key.
  const approval = sealApproval(plainApproval, view.identityPublicKey, uuid);
  const size = Buffer.byteLength(JSON.stringify(approval));
  if (size > MAX_APPROVAL_BYTES) {
    throw new Error(`the approval is ${size} bytes once sealed (a third bigger than in clear), the relay accepts ${MAX_APPROVAL_BYTES} bytes: nothing was sent. It lists ${peers.length} peer(s): too many for one approval`);
  }

  stillPending('while the passphrase was typed');

  // Trust the candidate here BEFORE telling the relay: when the decision fails, the extra entry is harmless (a key a human
  // verified), while the opposite order could leave an enrolled machine that this one does not know.
  if (adminSelfImported) {
    importPeer(configDir, self, { now: o.now() });
  }
  try {
    await decide(view, { decision: 'approve', approval });
  } catch (e) {
    throw new Error(`${(e as Error).message}. The candidate was NOT approved${adminSelfImported ? `; its registration was already added to the peers of this machine (harmless, the candidate cannot use it before it is enrolled)` : ''}. Run \`machine admin approve\` again to see whether the candidacy is still pending`);
  }

  // Never silent about the copy: the admin is told whether the new machine will hold one, and what an older build does with it.
  // (Approving its own candidacy, this machine holds the file already: nothing to announce.)
  if (!selfApproval && adminKeyCopy !== undefined) {
    // A copy cannot be recalled: remember it left, for `share-key` (refuses a second one) and `revoke` (warns that the machine keeps the file).
    try {
      recordCopySent(configDir, { uuid, name: view.name, adminKeyId: pin.adminKeyId, at: o.now(), via: 'approval' });
    } catch (e) {
      o.say(`\n  [warn] the copy of the admin key sent to "${printable(view.name)}" could not be recorded (${(e as Error).message}): \`machine admin revoke\` will not know that this machine holds one\n`);
    }
  }
  if (!selfApproval) {
    if (adminKeyCopy === undefined) {
      o.say(`\n  [warn] this machine holds no admin key file to send: "${printable(view.name)}" will NOT hold an encrypted copy of the admin key and cannot sign or introduce\n`);
    }
  }
  const code = finalCode(view.identityPublicKey, pin.adminPublicKey, view.random);
  if (stepsOf?.has('code') === true) {
    stepsOf.begin('code');
  }
  // Under a step header the blank line is already there; the passphrase was typed on the line above otherwise.
  const lead = stepsOf === undefined ? '\n' : '';
  const approvedLine = `${lead}  Approved: "${printable(view.name)}"\n` + (o.days === undefined ? '' : `\n  Valid for ${o.days} day(s), until ${clockText(self.registration.body.validTo, o.now())}. After that the machines stop trusting it until you approve it again.\n`);
  if (joining !== undefined) {
    o.detail?.(`approve: approved "${printable(view.name)}"`);
  } else if (view.source === 'introduction') {
    o.say(approvedLine);
  } else {
    o.say(
      approvedLine +
        `\n      Security code   ${code}\n\n` +
        (selfApproval
          ? '  This machine is the admin machine: it created the admin key it enrolls with, so there is no other machine to compare the code with.\n  To finish, run here:   machine join --resume\n'
          : `  It must read the same on "${printable(view.name)}". If not, run:   machine admin revoke ${printable(view.name)}\n`),
    );
  }

  // Only after the decision went through: the other peers are told about the new machine (and it about them). A failure is reported
  // loudly with the retry command and never undoes the approval.
  const retry = `machine admin resend ${uuid}`;
  // The approved machine is reached over the introduction session it is still connected with (it has no address here and its key is not pinned yet); the others directly.
  const direct = directFor(configDir, o.now, view.source === 'introduction' ? { intro: intro as IntroductionSource, id: view.id, uuid } : undefined);
  // A delivery can take seconds: say at once who is being tried, before the first result.
  const onPlan = (names: string[]): void => {
    if (names.length > 0) {
      o.say(`${blankBefore(o.say)}  Delivering to ${names.map(printable).join(', ')}...\n`);
    }
  };
  let report: DistributionReport | undefined;
  let formatted: FormattedDistribution;
  if (selfApproval) {
    // A renewal of the registration of this machine: the peers must learn the new one (they learned the first when they were approved).
    // The very first approval has nobody to tell, and says nothing about it.
    const retryRenewal = 'machine join --resume, then `machine admin approve <id>` again';
    if (nobodyToTell) {
      formatted = { out: '', err: '', failed: false };
    } else {
      stepsOf?.begin('distribute');
      try {
        const unlocked = await unlockAdminKey(configDir, prompt);
        report = await distributeAdminRenewal(configDir, self.registration, { client: sendClient, adminPrivateKeyPkcs8: unlocked.privateKeyPkcs8, adminUuid, now: o.now, configDir, direct, onPlan });
        formatted = formatForCli(report, 'the approval', retryRenewal, { configDir, detail: o.detail });
      } catch (e) {
        formatted = {
          out: '',
          err: distributionFailedText({ about: `the renewal of "${printable(view.name)}"`, cause: (e as Error).message, retry: retryRenewal, renewal: true }),
          failed: true,
        };
      }
    }
  } else if (!adminSelfImported) {
    stepsOf?.begin('distribute');
    formatted = {
      out: '',
      err: `[warn] the other peers were NOT told about "${printable(view.name)}": this machine has no identity (\`machine init\`), so the new machine is not in its peer list. They learn it only through the manual flow (\`machine admin register\`, then \`machine peer import\` on each machine)\n`,
      failed: false,
    };
  } else {
    stepsOf?.begin('distribute');
    try {
      const unlocked = await unlockAdminKey(configDir, prompt);
      report = await distributeMachine(configDir, uuid, { client: sendClient, adminPrivateKeyPkcs8: unlocked.privateKeyPkcs8, adminUuid, now: o.now, configDir, direct, onPlan });
      formatted = formatForCli(report, 'the approval', retry, { configDir, detail: o.detail });
    } catch (e) {
      formatted = {
        out: '',
        err: distributionFailedText({ about: `"${printable(view.name)}"`, cause: (e as Error).message, retry }),
        failed: true,
      };
    }
  }
  if (view.source === 'introduction') {
    await (intro as IntroductionSource).finish(view.id);
  }
  if (formatted.out) {
    o.say(`${blankBefore(o.say)}${formatted.out.replace(/^(?=.)/gm, '  ')}`);
  }
  if (keyChanged) {
    o.say(
      `\n  [warn] the old key of "${printable(view.name)}" is replaced on this machine by the key of this candidacy, and the other peers were told the new registration. Nothing was revoked automatically: \`machine admin revoke ${printable(view.name)}\` revokes the machine (its uuid), not only the old key\n`,
    );
  }
  return {
    kind: 'approved',
    candidacy: view,
    finalCode: code,
    adminKeyId: pin.adminKeyId,
    registered: { uuid: self.registration.body.uuid, name: self.registration.body.name },
    distribution: { report, formatted },
  };
}
