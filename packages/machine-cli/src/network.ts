import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyPolicy,
  applyRevocation,
  assertPolicyBody,
  canonicalSignedRevocation,
  decodeBase64urlStrict,
  DOCUMENT_SKEW_SECONDS,
  isRecord,
  isUuid,
  machineNameProblem,
  mergeRevocations,
  NOT_YET_VALID_LEEWAY_SECONDS,
  type PolicyBody,
  type PolicyMode,
  type RegistrationBody,
  registrationValidTo,
  retainedOps,
  revocationDigest,
  type RevocationEntry,
  type SignedPolicy,
  type SignedRegistration,
  type SignedRevocation,
  signRegistration,
  tryKeyId,
  verifyPolicySignature,
  verifyRegistration,
  verifyRevocation,
} from '@wadeck-app/machine-core';
import { readAdminPin, unlockAdminKey, adminPinFile, type Prompt } from './admin.js';
import { buildDirectory, type Directory, type PairedRegistration } from './directory.js';
import { withFileLock, writeFileAtomic } from './fsutil.js';
import { readMachine, readNameSerial } from './identity.js';
import { SECRETS_DIRNAME } from './paths.js';
import { policyFiles, readPolicyMode, storeGenerationNames, type ModeInfo } from './policyMode.js';
import { effectivePolicy, installPolicyInStore, lineProblems, nodeStoreCtx, readStoreLine, withSleepBudget } from './policyStore.js';
import { applyConvergentWrites, type PolicyLayers } from './policyWrites.js';

// What this machine knows about the network: the pinned admin key, the registrations of its peers with their pair
// secrets, the revocations and the policy in force. Every piece is admin-signed and re-verified when loaded.

export interface MachineInfo {
  v: 1;
  uuid: string;
  name: string;
  identityPublicKey: string;
}

/** What the admin hands to a machine so that it trusts a peer: the peer's signed registration and the pair secret. */
export interface PeerBundle {
  registration: SignedRegistration;
  /** 32 random bytes, unpadded base64url. */
  pairSecret: string;
}

const peersFile = (configDir: string) => join(configDir, SECRETS_DIRNAME, 'peers.json');
const revocationsFile = (configDir: string) => join(configDir, 'revocations.json');
// The admin-signed lists kept for the catch-up between peers (bounded set): the merged entries carry no signature of their own.
const revocationListsFile = (configDir: string) => join(configDir, 'revocation-lists.json');
// The revocation version each peer announced at its last handshake: shown by `machine list`, so the admin sees who is behind.
const revocationSeenFile = (configDir: string) => join(configDir, 'revocation-seen.json');
// When each revocation was installed on THIS machine (epoch seconds, the first time): the revocation entries carry only uuid and serial, and the
// signed lists are pruned, so the date of a revocation is not derivable from them. Informational: shown by `machine status`.
const revocationTimesFile = (configDir: string) => join(configDir, 'revocation-times.json');
// The policy files of the line of the current mode (policyMode.ts): admin-signed (policy.json, policy-deny.json) or signed by the local policy key (policy-local.json, policy-local-deny.json).
const policyStateFile = (configDir: string, mode: PolicyMode) => policyFiles(configDir, mode).state;

function readJsonObject(file: string, what: string): Record<string, unknown> | undefined {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw new Error(`cannot read ${file}: ${(e as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${file} is corrupt or invalid (not valid JSON): ${what}`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`${file} is corrupt or invalid (not an object): ${what}`);
  }
  return parsed;
}

export function exportMachineInfo(configDir: string): MachineInfo {
  const m = readMachine(configDir);
  return { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey };
}

function readPeers(configDir: string): PairedRegistration[] {
  const file = peersFile(configDir);
  const raw = readJsonObject(file, 'restore it from a backup or import the peers again');
  if (!raw) {
    return [];
  }
  if (raw.v !== 1 || !Array.isArray(raw.peers)) {
    throw new Error(`${file} is corrupt or invalid (unexpected shape): restore it from a backup or import the peers again`);
  }
  return (raw.peers as Array<{ registration?: unknown; pairSecret?: unknown }>).map((p) => ({
    registration: p?.registration as SignedRegistration,
    pairSecret: typeof p?.pairSecret === 'string' ? Buffer.from(p.pairSecret, 'base64url') : Buffer.alloc(0),
  }));
}

function writePeers(configDir: string, peers: PairedRegistration[]): void {
  const content = { v: 1, peers: peers.map((p) => ({ registration: p.registration, pairSecret: p.pairSecret.toString('base64url') })) };
  writeFileAtomic(peersFile(configDir), `${JSON.stringify(content, null, 2)}\n`, 0o600);
}

export interface RegisterOptions {
  /** Epoch seconds, or a function read AFTER the passphrase was typed (a slow prompt must not backdate the registration). */
  now: number | (() => number);
  prompt: Prompt;
  /** An explicit limit, 1 to 3650 days. Absent: no expiry (decision 130). */
  validForDays?: number | undefined;
  /** Reuse the pair secret of an existing pairing (so both sides of a pair hold the same secret). */
  pairSecret?: string;
}

/** Admin side: sign the registration of a machine described by its info and produce the bundle to hand to its peer. */
export async function registerMachine(configDir: string, info: MachineInfo, options: RegisterOptions): Promise<PeerBundle> {
  if (typeof info !== 'object' || info === null || typeof info.uuid !== 'string' || !isUuid(info.uuid)) {
    throw new Error('machine info: "uuid" is missing or not a UUID');
  }
  const nameProblem = typeof info.name === 'string' ? machineNameProblem(info.name) : 'a name is required';
  if (nameProblem) {
    throw new Error(`machine info: invalid name: ${nameProblem}`);
  }
  if (typeof info.identityPublicKey !== 'string' || tryKeyId(info.identityPublicKey) === undefined) {
    throw new Error('machine info: "identityPublicKey" is missing or not an Ed25519 public key');
  }
  // Throws before the passphrase is asked when the limit is outside 1 to 3650 days.
  registrationValidTo(0, options.validForDays);
  const pairSecret = options.pairSecret ?? randomBytes(32).toString('base64url');
  decodeBase64urlStrict(pairSecret, 32, 'pair secret');

  const pin = readAdminPin(configDir);
  const admin = await unlockAdminKey(configDir, options.prompt);
  const issuedAt = typeof options.now === 'function' ? options.now() : options.now;
  const body: RegistrationBody = {
    v: 1,
    uuid: info.uuid,
    name: info.name,
    identityPublicKey: info.identityPublicKey,
    // A later registration of the same machine always has a higher serial.
    serial: issuedAt,
    validFrom: issuedAt,
    validTo: registrationValidTo(issuedAt, options.validForDays),
    adminKeyId: pin.adminKeyId,
  };
  return { registration: signRegistration(body, admin.privateKeyPkcs8), pairSecret };
}

/** Machine side: trust a peer. The registration must be signed by the admin key pinned here, otherwise nothing is stored. */
export function importPeer(configDir: string, bundle: PeerBundle, options: { now: number }): void {
  try {
    decodeBase64urlStrict(bundle?.pairSecret, 32, 'pair secret');
  } catch (e) {
    throw new Error(`the bundle's pair secret is invalid (${(e as Error).message}): ask the admin for a new bundle`);
  }
  const pin = readAdminPin(configDir);
  // The same clock tolerance as the documents that carry a registration (machine-core DOCUMENT_SKEW_SECONDS).
  const verified = verifyRegistration(bundle.registration, { adminPublicKey: pin.adminPublicKey, now: options.now, skewSeconds: DOCUMENT_SKEW_SECONDS, notBeforeLeewaySeconds: NOT_YET_VALID_LEEWAY_SECONDS });
  if (!verified.ok) {
    throw new Error(`this machine does not trust that registration: it was not accepted by this network's admin key (${verified.reason}: ${verified.message})`);
  }
  const peers = readPeers(configDir);
  const kept = peers.filter((p) => {
    const body = (p.registration as { body?: RegistrationBody } | undefined)?.body;
    return !(body && body.uuid === verified.body.uuid && body.serial <= verified.body.serial);
  });
  kept.push({ registration: bundle.registration, pairSecret: Buffer.from(bundle.pairSecret, 'base64url') });
  writePeers(configDir, kept);
}

/** The revocations installed on this machine (uuid and serial of each revoked registration). */
export function installedRevocations(configDir: string): RevocationEntry[] {
  return readRevocations(configDir);
}

function readRevocations(configDir: string): RevocationEntry[] {
  const raw = readJsonObject(revocationsFile(configDir), 'restore it from another machine');
  if (!raw) {
    return [];
  }
  if (raw.v !== 1 || !Array.isArray(raw.entries)) {
    throw new Error(`${revocationsFile(configDir)} is corrupt or invalid (unexpected shape): restore it from another machine`);
  }
  return raw.entries as RevocationEntry[];
}

/** Signed lists kept for the catch-up between peers: bounded, so a flood of lists cannot fill the disk or a frame. */
export const MAX_STORED_LISTS = 32;
const MAX_STORED_BYTES = 2 * 1024 * 1024;
/** A list dated further ahead than this (against the caller's clock) is refused: a far future date would hide it among older ones. */
export const MAX_FUTURE_SECONDS = 86_400;

export interface InstallOptions {
  /** The caller's clock (epoch seconds). Given: a list dated more than a day ahead is refused. */
  now?: number;
  /** How long to wait for another process that holds the lock (default 5 s). */
  lockTimeoutMs?: number;
  /** Tests: runs between the read and the write, inside the lock. */
  afterRead?: () => void;
}

export interface InstallResult {
  /** The merged entries grew. */
  changed: boolean;
  /** Lists dropped to stay within the bound (the oldest). */
  dropped: number;
}

const lockOptions = (o: InstallOptions) => (o.lockTimeoutMs !== undefined ? { timeoutMs: o.lockTimeoutMs } : {});

function covers(union: RevocationEntry[], list: RevocationEntry[]): boolean {
  return list.every((entry) => union.some((u) => u.uuid === entry.uuid && u.serial >= entry.serial));
}

/** Dedupe by signature, drop every list fully covered (uuid and serial) by the union of the others, then bound the set (oldest dropped first). */
function pruneLists(lists: SignedRevocation[]): { kept: SignedRevocation[]; dropped: number } {
  const bySignature = new Map<string, SignedRevocation>();
  for (const l of lists) bySignature.set(l.signature, l);
  let kept = [...bySignature.values()].sort((p, q) => p.body.issuedAt - q.body.issuedAt || p.body.entries.length - q.body.entries.length || (p.signature < q.signature ? -1 : 1));
  for (const candidate of [...kept]) {
    const others = kept.filter((l) => l !== candidate);
    if (others.length > 0 && covers(mergeRevocations(...others.map((l) => l.body.entries)), candidate.body.entries)) {
      kept = others;
    }
  }
  let dropped = 0;
  while (kept.length > MAX_STORED_LISTS || (kept.length > 1 && Buffer.byteLength(JSON.stringify(kept)) > MAX_STORED_BYTES)) {
    kept = kept.slice(1);
    dropped += 1;
  }
  return { kept, dropped };
}

function readStoredLists(configDir: string, adminPublicKey: string): SignedRevocation[] {
  const file = revocationListsFile(configDir);
  const raw = readJsonObject(file, 'delete it: the next admin revocation list restores it');
  if (!raw) {
    return [];
  }
  if (raw.v !== 1 || !Array.isArray(raw.lists)) {
    throw new Error(`${file} is corrupt or invalid (unexpected shape): delete it, the next admin revocation list restores it`);
  }
  return (raw.lists as unknown[]).map((value) => {
    const signed = canonicalSignedRevocation(value);
    const verified = verifyRevocation(signed, { adminPublicKey });
    if (!verified.ok) {
      throw new Error(`${file} does not match its admin signature (${verified.reason}: ${verified.message}): delete it, the next admin revocation list restores it`);
    }
    return signed;
  });
}

/** Remember the time of every machine that became revoked with this install (called inside the revocation lock). */
function recordRevocationTimes(configDir: string, before: RevocationEntry[], after: RevocationEntry[], now: number): void {
  const added = after.filter((entry) => !before.some((b) => b.uuid === entry.uuid && b.serial >= entry.serial)).map((entry) => entry.uuid);
  if (added.length === 0) {
    return;
  }
  const times = readRevocationTimes(configDir);
  for (const uuid of added) times[uuid] ??= now;
  writeFileAtomic(revocationTimesFile(configDir), `${JSON.stringify({ v: 1, times }, null, 2)}\n`, 0o644);
}

function readRevocationTimes(configDir: string): Record<string, number> {
  const raw = readJsonObject(revocationTimesFile(configDir), 'delete it: the dates of the revocations then show as unknown');
  if (!raw) {
    return {};
  }
  const times = raw.times;
  if (raw.v !== 1 || typeof times !== 'object' || times === null || Array.isArray(times)) {
    throw new Error(`${revocationTimesFile(configDir)} is corrupt or invalid (unexpected shape): delete it, the dates of the revocations then show as unknown`);
  }
  return { ...(times as Record<string, number>) };
}

export interface RevokedMachine {
  uuid: string;
  /** From the registration still stored here; absent when this machine never held one (the revocation came from another machine). */
  name: string | undefined;
  serial: number;
  /** Epoch seconds when this machine installed the revocation; absent for a revocation installed before this was recorded. */
  installedAt: number | undefined;
  /** This machine itself: its own uuid is in the list and no registration of its own newer than the revocation is recorded here (see `readNameSerial`). */
  self?: true;
}

/** A machine whose revocation is superseded by a newer registration (higher serial than the revocation entry, `isRevoked`): trusted again, listed for information only. */
export interface ReenrolledMachine {
  uuid: string;
  name: string;
  /** The serial the revocation entry covers (registrations up to it are revoked). */
  revokedSerial: number;
  /** Epoch seconds when this machine installed the revocation; absent when not recorded. */
  revokedAt: number | undefined;
  /** Serial of the registration in force; the admin issues it with serial = issue time, so it is also when the machine was approved again. */
  serial: number;
  /** This machine itself. */
  self?: true;
}

interface RevocationClassification {
  revoked: RevokedMachine[];
  reenrolled: ReenrolledMachine[];
}

/**
 * Every revocation entry, split: still revoked here, or superseded by a registration that is in force (a higher serial). The registration in force is, for a
 * peer, the one the directory trusts; for THIS machine, the highest serial it recorded (identity `nameSerial`, set by an approval or a self-registration) or holds in peers.json.
 */
function classifyRevocations(configDir: string, now: number): RevocationClassification {
  const entries = readRevocations(configDir);
  if (entries.length === 0) {
    return { revoked: [], reenrolled: [] };
  }
  const times = readRevocationTimes(configDir);
  const stored = readPeers(configDir);
  const self = readMachine(configDir);
  const selfSerial = Math.max(readNameSerial(configDir), registeredSerial(configDir, self.uuid) ?? 0);
  const trusted = trustedRegistrations(configDir, now);
  const revoked: RevokedMachine[] = [];
  const reenrolled: ReenrolledMachine[] = [];
  for (const entry of entries) {
    if (entry.uuid === self.uuid) {
      if (selfSerial > entry.serial) {
        reenrolled.push({ uuid: entry.uuid, name: self.name, revokedSerial: entry.serial, revokedAt: times[entry.uuid], serial: selfSerial, self: true });
      } else {
        revoked.push({ uuid: entry.uuid, name: self.name, serial: entry.serial, installedAt: times[entry.uuid], self: true });
      }
      continue;
    }
    const current = trusted.find((r) => r.body.uuid === entry.uuid && r.body.serial > entry.serial);
    if (current) {
      reenrolled.push({ uuid: entry.uuid, name: current.body.name, revokedSerial: entry.serial, revokedAt: times[entry.uuid], serial: current.body.serial });
      continue;
    }
    let name: string | undefined;
    let best = -1;
    for (const p of stored) {
      const body = (p.registration as { body?: RegistrationBody } | undefined)?.body;
      if (body && body.uuid === entry.uuid && body.serial > best) {
        best = body.serial;
        name = body.name;
      }
    }
    revoked.push({ uuid: entry.uuid, name, serial: entry.serial, installedAt: times[entry.uuid] });
  }
  const byInstall = (p: { uuid: string }, q: { uuid: string }, a: number | undefined, b: number | undefined) => (a ?? 0) - (b ?? 0) || (p.uuid < q.uuid ? -1 : 1);
  revoked.sort((p, q) => byInstall(p, q, p.installedAt, q.installedAt));
  reenrolled.sort((p, q) => byInstall(p, q, p.serial, q.serial));
  return { revoked, reenrolled };
}

/** The machines revoked on this machine and not approved again, newest installation last. Their registration is no longer trusted but stays in peers.json, so the name is known. */
export function revokedMachines(configDir: string, now: number = Math.floor(Date.now() / 1000)): RevokedMachine[] {
  return classifyRevocations(configDir, now).revoked;
}

/** The machines revoked earlier whose newer registration is in force: trusted again, shown by `machine status` as information. */
export function reenrolledMachines(configDir: string, now: number = Math.floor(Date.now() / 1000)): ReenrolledMachine[] {
  return classifyRevocations(configDir, now).reenrolled;
}

export type RevokedResolution = { ok: true; machine: RevokedMachine } | { ok: false; reason: 'none' | 'ambiguous'; message: string };

/** A revoked machine by name (case-insensitive), network alias, full uuid or unique uuid prefix of 4+ hex characters. */
export function resolveRevokedMachine(configDir: string, reference: string, networkAliases: Record<string, string>): RevokedResolution {
  const ref = reference.trim().toLowerCase();
  const revoked = revokedMachines(configDir);
  const aliased = networkAliases[ref];
  const byAlias = aliased === undefined ? [] : revoked.filter((m) => m.uuid === aliased);
  const byName = revoked.filter((m) => m.name?.toLowerCase() === ref);
  const byUuid = revoked.filter((m) => m.uuid === ref || (/^[0-9a-f-]{4,}$/.test(ref) && m.uuid.startsWith(ref)));
  const matches = [...new Map([...byAlias, ...byName, ...byUuid].map((m) => [m.uuid, m])).values()];
  if (matches.length === 1) {
    return { ok: true, machine: matches[0] as RevokedMachine };
  }
  if (matches.length === 0) {
    return { ok: false, reason: 'none', message: `no revoked machine matches "${reference}"` };
  }
  return {
    ok: false,
    reason: 'ambiguous',
    message: `"${reference}" matches ${matches.length} revoked machines (${matches.map((m) => `${m.name ?? 'unnamed'} ${m.uuid}`).join(', ')}): give the uuid`,
  };
}

/** The body of an install, with the lock held and everything re-read: what another process wrote meanwhile is kept. */
function installLocked(configDir: string, adminPublicKey: string, signed: SignedRevocation, options: InstallOptions): InstallResult {
  const stored = readStoredLists(configDir, adminPublicKey);
  // A list already held is not verified again (cheap against a peer that repeats it).
  if (stored.some((l) => l.signature === signed.signature)) {
    return { changed: false, dropped: 0 };
  }
  const local = readRevocations(configDir);
  const applied = applyRevocation(local, signed, { adminPublicKey });
  if (!applied.ok) {
    throw new Error(`revocation refused (${applied.reason}): ${applied.message}`);
  }
  if (options.now !== undefined && signed.body.issuedAt > options.now + MAX_FUTURE_SECONDS) {
    throw new Error(`revocation refused (future): the list is dated ${signed.body.issuedAt}, more than a day in the future of this machine's clock (${options.now}): check the clock of the machine that signed it, or of this one`);
  }
  options.afterRead?.();
  if (applied.changed) {
    writeFileAtomic(revocationsFile(configDir), `${JSON.stringify({ v: 1, entries: applied.entries }, null, 2)}\n`, 0o644);
    recordRevocationTimes(configDir, local, applied.entries, options.now ?? Math.floor(Date.now() / 1000));
  }
  const { kept, dropped } = pruneLists([...stored, signed]);
  writeFileAtomic(revocationListsFile(configDir), `${JSON.stringify({ v: 1, lists: kept }, null, 2)}\n`, 0o644);
  return { changed: applied.changed, dropped };
}

/**
 * Merge an admin-signed revocation list (grow-only, whatever its date) and keep it for the catch-up between peers. Runs under a lock shared
 * with every other writer of the revocation files: the daemon, the inbox and the CLI never lose each other's update.
 */
export function installRevocation(configDir: string, signed: SignedRevocation, options: InstallOptions = {}): InstallResult {
  const pin = readAdminPin(configDir);
  let list: SignedRevocation;
  try {
    list = canonicalSignedRevocation(signed);
  } catch (e) {
    throw new Error(`revocation refused (malformed): ${(e as Error).message}`);
  }
  return withFileLock(revocationsFile(configDir), () => installLocked(configDir, pin.adminPublicKey, list, options), lockOptions(options));
}

/**
 * Admin side: build the list to sign from what is installed AT THIS MOMENT (read inside the lock, after any slow prompt), sign it with `build`,
 * and install it in the same locked step: an install that landed during the passphrase prompt is part of the signed union.
 */
export function signAndInstallRevocation(
  configDir: string,
  build: (current: { entries: RevocationEntry[]; version: number }) => SignedRevocation,
  options: InstallOptions = {},
): InstallResult & { signed: SignedRevocation } {
  const pin = readAdminPin(configDir);
  return withFileLock(
    revocationsFile(configDir),
    () => {
      const entries = readRevocations(configDir);
      const version = Math.max(0, ...readStoredLists(configDir, pin.adminPublicKey).map((l) => l.body.issuedAt));
      const signed = canonicalSignedRevocation(build({ entries, version }));
      return { ...installLocked(configDir, pin.adminPublicKey, signed, options), signed };
    },
    lockOptions(options),
  );
}

export interface RevocationState {
  /** revocationDigest of the merged entries. */
  digest: string;
  /** Informational: the highest issuedAt among the signed lists held here, 0 when none. */
  version: number;
  /** The admin-signed lists kept for the catch-up (canonical, verified against the pinned key). */
  lists: SignedRevocation[];
}

const stateCache = new Map<string, { key: string; state: RevocationState }>();

function fileKey(file: string): string {
  try {
    const s = statSync(file);
    return `${s.mtimeMs}:${s.size}:${s.ino}`;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'absent';
    }
    throw e;
  }
}

/** What this machine tells a peer at handshake time about its revocations. Re-read only when one of the files changed. */
export function revocationState(configDir: string): RevocationState {
  const pin = readAdminPin(configDir);
  const key = [revocationsFile(configDir), revocationListsFile(configDir), adminPinFile(configDir)].map(fileKey).join('|');
  const cached = stateCache.get(configDir);
  if (cached && cached.key === key) {
    return cached.state;
  }
  const lists = readStoredLists(configDir, pin.adminPublicKey);
  const state: RevocationState = { digest: revocationDigest(readRevocations(configDir)), version: Math.max(0, ...lists.map((l) => l.body.issuedAt)), lists };
  stateCache.set(configDir, { key, state });
  return state;
}

export interface RevocationSeen {
  version: number;
  /** revocationDigest the peer announced: compared with ours to see who is out of sync. */
  digest: string;
  /** Epoch seconds of that handshake. */
  at: number;
}

const SEEN_HINT = 'it is rebuilt at the next handshake';

/** A corrupt file counts as empty and is reported through `onWarning`: it must never make `list` or `status` fail. */
export function readRevocationSeen(configDir: string, onWarning?: (message: string) => void): Record<string, RevocationSeen> {
  const file = revocationSeenFile(configDir);
  let raw: Record<string, unknown> | undefined;
  try {
    raw = readJsonObject(file, SEEN_HINT);
    if (!raw) {
      return {};
    }
    const peers = raw.peers;
    if (raw.v !== 1 || !isRecord(peers)) {
      throw new Error(`${file} is corrupt or invalid (unexpected shape): ${SEEN_HINT}`);
    }
    const out: Record<string, RevocationSeen> = {};
    for (const [uuid, value] of Object.entries(peers)) {
      const v = value as { version?: unknown; digest?: unknown; at?: unknown } | null;
      if (!isUuid(uuid) || typeof v?.version !== 'number' || typeof v.digest !== 'string' || typeof v.at !== 'number') {
        throw new Error(`${file} is corrupt or invalid (bad entry for "${uuid}"): ${SEEN_HINT}`);
      }
      out[uuid] = { version: v.version, digest: v.digest, at: v.at };
    }
    return out;
  } catch (e) {
    onWarning?.(`${(e as Error).message}; it is treated as empty`);
    return {};
  }
}

/** Remember what a peer announced. Locked read-modify-write: the daemon and the CLI do not lose each other's entries. */
export function recordRevocationSeen(configDir: string, peerUuid: string, announced: { version: number; digest: string }, now: number, onWarning?: (message: string) => void): void {
  withFileLock(revocationSeenFile(configDir), () => {
    const seen = readRevocationSeen(configDir, onWarning);
    seen[peerUuid] = { version: announced.version, digest: announced.digest, at: now };
    writeFileAtomic(revocationSeenFile(configDir), `${JSON.stringify({ v: 1, peers: seen }, null, 2)}\n`, 0o644);
  });
}

interface PolicyState {
  version: number;
  highestSeen: number;
}

function readPolicyState(configDir: string, mode: PolicyMode): PolicyState {
  const file = policyStateFile(configDir, mode);
  const raw = readJsonObject(file, 'delete it only if you accept that an older policy could be installed again');
  if (!raw) {
    return { version: 0, highestSeen: 0 };
  }
  if (raw.v !== 1 || !Number.isSafeInteger(raw.version) || !Number.isSafeInteger(raw.highestSeen)) {
    throw new Error(`${file} is corrupt or invalid (unexpected shape): it protects against installing an older policy`);
  }
  const state = { version: raw.version as number, highestSeen: raw.highestSeen as number };
  return interruptedInstall(configDir, mode, state) ? { ...state, version: state.highestSeen } : state;
}

/**
 * True when an install stopped after the policy file and before the version was recorded: a file of this line holds version `highestSeen`, signed for this machine. That
 * policy is the one enforced (loadPolicy), so its version is the applied one; the next install writes it to the state file.
 */
function interruptedInstall(configDir: string, mode: PolicyMode, state: PolicyState): boolean {
  if (state.highestSeen <= state.version) {
    return false;
  }
  try {
    const info = readPolicyMode(configDir);
    const adminPublicKey = mode === 'admin' ? readAdminPin(configDir).adminPublicKey : '';
    const self = readMachine(configDir).uuid;
    const files = policyFiles(configDir, mode);
    return info.mode === mode && [files.denyPolicy, files.policy].some((file) => {
      const body = loadPolicyFile(file, info, adminPublicKey, []).body;
      return body !== undefined && body.version === state.highestSeen && body.target === self;
    });
  } catch {
    // Nothing can be proven (unreadable file, pin or identity): the recorded version stands, and the loader reports the damaged file.
    return false;
  }
}

/** The version counters of the policy line of the current mode (0 and 0 when none was ever installed): the base of the next local edit. */
export function activePolicyState(configDir: string): PolicyState & { mode: PolicyMode } {
  const info = readPolicyMode(configDir);
  return { mode: info.mode, ...readPolicyState(configDir, info.mode) };
}

/**
 * Install a policy for THIS machine, signed by whoever the mode of this machine says: the pinned admin key (mode admin) or the local
 * policy key (mode local). A document of the other kind is refused (applyPolicy). Nothing changes when it is refused.
 */
export function installPolicy(configDir: string, signed: SignedPolicy, options: { now: number; onWarning?: (line: string) => void; storeWaitMs?: number }): PolicyBody {
  const info = readPolicyMode(configDir);
  const self = readMachine(configDir);
  // A target in store mode (a generation file exists: sticky, policy-deltas-candidate.md 2.5) installs through the store. Every other target keeps today's layout, byte for byte.
  if (info.mode === 'admin' && storeGenerationNames(configDir).length > 0) {
    const storeCtx = nodeStoreCtx(configDir, options.now);
    // The daemon passes a wait budget: a busy store defers the document (store-busy) instead of stalling the event loop.
    const out = installPolicyInStore(options.storeWaitMs === undefined ? storeCtx : { ...storeCtx, env: withSleepBudget(storeCtx.env, options.storeWaitMs) }, signed);
    for (const warning of out.warnings) (options.onWarning ?? ((w) => process.stderr.write(`[warn] ${w}\n`)))(warning);
    return out.body;
  }
  if (typeof (signed?.body as { resets?: unknown } | undefined)?.resets === 'string') {
    throw new Error('policy refused (reset-not-needed): this machine holds no policy store (no restriction was ever admitted here), so there is nothing to reset: sign a normal policy (machine admin allow ..., after machine admin policy refresh <machine>)');
  }
  const state = readPolicyState(configDir, info.mode);
  // Mode local needs no admin pin to verify (a machine can be local before it ever joined a network); mode admin does.
  const adminPublicKey = info.mode === 'admin' ? readAdminPin(configDir).adminPublicKey : existsSync(adminPinFile(configDir)) ? readAdminPin(configDir).adminPublicKey : '';
  const applied = applyPolicy(state, signed, {
    mode: info.mode,
    adminPublicKey,
    ...(info.mode === 'local' ? { localPublicKey: info.localPublicKey } : {}),
    now: options.now,
    targetUuid: self.uuid,
  });
  if (!applied.ok) {
    throw new Error(`policy refused (${applied.reason}): ${applied.message}`);
  }
  // Order matters: highestSeen first (a version once started can never be applied again), then the policy, then the version.
  const highestSeen = Math.max(state.highestSeen, applied.body.version);
  const stateFile = policyStateFile(configDir, info.mode);
  writeFileAtomic(stateFile, `${JSON.stringify({ v: 1, version: state.version, highestSeen }, null, 2)}\n`, 0o644);
  // A policy with blocks goes under ANOTHER name and the usual one is removed (deny-list.md, Q1): a build that predates the deny list reads only `policy.json`, finds none and refuses
  // everything, instead of enforcing the allow list and ignoring the blocks. The new file is written first, so this build never sees a moment without a policy.
  const files = policyFiles(configDir, info.mode);
  const withBlocks = (applied.body.deny?.length ?? 0) > 0;
  const policyFile = withBlocks ? files.denyPolicy : files.policy;
  try {
    writeFileAtomic(policyFile, `${JSON.stringify(signed, null, 2)}\n`, 0o644);
  } catch (e) {
    const notInstalled = `policy version ${applied.body.version} is NOT installed, version ${state.version} stays in force: ${(e as Error).message}`;
    // Nothing was applied: give the version back, so that the same document can be installed again.
    try {
      writeFileAtomic(stateFile, `${JSON.stringify({ v: 1, ...state }, null, 2)}\n`, 0o644);
    } catch (restore) {
      throw new Error(`${notInstalled}. Also, ${stateFile} could not be restored (${(restore as Error).message}): version ${applied.body.version} is now refused here, sign version ${applied.body.version + 1} on base version ${state.version} (\`machine admin sign-policy\`)`, { cause: e });
    }
    throw new Error(notInstalled, { cause: e });
  }
  // The new policy is in force from here on: a failure below must not say it is not installed.
  try {
    writeFileAtomic(stateFile, `${JSON.stringify({ v: 1, version: applied.body.version, highestSeen }, null, 2)}\n`, 0o644);
  } catch (e) {
    const warn = options.onWarning ?? ((w: string) => process.stderr.write(`[warn] ${w}\n`));
    warn(`policy version ${applied.body.version} is in force, but the version could not be recorded: ${(e as Error).message}. Nothing to do: it is read from the signed policy file and recorded at the next install`);
  }
  removeStalePolicyFile(withBlocks ? files.policy : files.denyPolicy, policyFile);
  return applied.body;
}

/** The file of the other name is removed once the new one is stored. A file that cannot be removed is an error naming it: the loader takes the higher version, but a rolled-back build would read it. */
function removeStalePolicyFile(stale: string, current: string): void {
  try {
    unlinkSync(stale);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw new Error(`the new policy is stored in ${current}, but ${stale} (the previous one) cannot be removed: ${(e as Error).message}. Remove it by hand, otherwise a build older than the deny list would keep reading it`);
  }
}

export interface Network {
  /** An admin key is pinned: this machine belongs to a network. */
  enrolled: boolean;
  directory: Directory;
  policy: PolicyBody | undefined;
  /** Who manages the allow list of this machine (hard rule 4 as amended): the admin (default) or this machine itself. */
  policyMode: PolicyMode;
  /** Mode local: the id of the pinned local policy key. */
  localPolicyKeyId?: string;
  revocations: RevocationEntry[];
  /** Everything that was left out and why: shown by `machine status`, never silent. */
  problems: string[];
}

/** The mode of this machine for a reader that must not fail: a damaged mode file is a problem line and an EMPTY list (fail closed), never mode admin. */
function modeForLoad(configDir: string, problems: string[]): ModeInfo | 'damaged' {
  try {
    return readPolicyMode(configDir);
  } catch (e) {
    problems.push(`${(e as Error).message}: every command is refused until it is fixed`);
    return 'damaged';
  }
}

/** One policy file, verified: the body, or undefined with the cause in `problems`. A file that is there and not usable is never skipped silently. */
function loadPolicyFile(file: string, info: ModeInfo, adminPublicKey: string, problems: string[]): { present: boolean; body?: PolicyBody } {
  const raw = readJsonObject(file, 'reinstall the policy');
  if (!raw) {
    return { present: false };
  }
  const signed = raw as unknown as SignedPolicy;
  const publicKey = info.mode === 'local' ? info.localPublicKey : adminPublicKey;
  // Re-verified at every load: a policy file edited by hand is not a policy.
  if (typeof signed.signature !== 'string' || typeof signed.body !== 'object' || signed.body === null || !verifyPolicySignature(signed, publicKey, info.mode)) {
    problems.push(`${file} does not match its ${info.mode === 'local' ? 'local policy key' : 'admin'} signature: it is ignored and every command is refused until a valid policy is installed`);
    return { present: true };
  }
  // The body is read as strictly as the one that was installed (a damaged or too-new body is never read in part): unknown field, bad version, bad deny list.
  try {
    assertPolicyBody(signed.body);
  } catch (e) {
    problems.push(`${file} is signed but is not a policy this build reads (${(e as Error).message}): it is ignored and every command is refused until a valid policy is installed (\`machine policy install <file>\`)`);
    return { present: true };
  }
  return { present: true, body: signed.body };
}

/**
 * The policy in force: the file of the list with blocks, or the usual one (policyMode.ts). When both are there (an install that stopped between its two steps) the higher
 * version wins. A file that is there and not usable gives NO policy, and the other file is never used instead: a stale list must not stand in for a damaged one.
 */
function loadPolicy(configDir: string, info: ModeInfo, adminPublicKey: string, problems: string[]): PolicyBody | undefined {
  const files = policyFiles(configDir, info.mode);
  const found = [loadPolicyFile(files.denyPolicy, info, adminPublicKey, problems), loadPolicyFile(files.policy, info, adminPublicKey, problems)].filter((f) => f.present);
  if (found.some((f) => f.body === undefined)) {
    return undefined;
  }
  return (found as Array<{ body: PolicyBody }>).map((f) => f.body).sort((x, y) => y.version - x.version)[0];
}

/** The policy in force: the generation store when this admin-line target holds one (retained restrictions folded on the base), else the old layout (loadPolicy). */
function loadPolicyInForce(configDir: string, info: ModeInfo, adminPublicKey: string, selfUuid: string, now: number, problems: string[]): PolicyBody | undefined {
  const layers = readPolicyLayers(configDir, info, adminPublicKey, selfUuid, now, problems);
  // The allow writes (MACH-239) exist on the admin line only: a machine that manages its own list takes no op.
  if (info.mode !== 'admin') {
    return layers.restricted;
  }
  return applyConvergentWrites(configDir, layers, { adminPublicKey, selfUuid, now }, problems);
}

/** The first two layers of the effective list (policyWrites.ts `PolicyLayers`): the base whole policy and the retained restrictions folded on it. Failures are appended to `problems`. */
export function readPolicyLayers(configDir: string, info: ModeInfo, adminPublicKey: string, selfUuid: string, now: number, problems: string[]): PolicyLayers {
  if (info.mode === 'admin') {
    const ctx = nodeStoreCtx(configDir, now, { targetUuid: selfUuid, adminPublicKey });
    const line = readStoreLine(ctx);
    problems.push(...lineProblems(line));
    if (line.kind === 'refused') {
      return { base: null, retained: [], restricted: undefined, blocked: true };
    }
    if (line.kind === 'store') {
      const effective = effectivePolicy(ctx, line);
      problems.push(...effective.problems);
      return { base: line.store.base?.body ?? null, retained: retainedOps(line.store), restricted: effective.policy, blocked: effective.problems.length > 0 };
    }
  }
  const before = problems.length;
  const policy = loadPolicy(configDir, info, adminPublicKey, problems);
  return { base: policy ?? null, retained: [], restricted: policy, blocked: problems.length > before };
}

/** The layers of THIS machine now (admin line), for the admission of an allow write. Throws nothing: a layer that cannot be read is `blocked`, with its cause in `problems`. */
export function currentPolicyLayers(configDir: string, now: number): { layers: PolicyLayers; who: { adminPublicKey: string; selfUuid: string; now: number }; mode: PolicyMode; problems: string[] } {
  const problems: string[] = [];
  const info = modeForLoad(configDir, problems);
  const mode: PolicyMode = info === 'damaged' ? 'local' : info.mode;
  const who = { adminPublicKey: readAdminPin(configDir).adminPublicKey, selfUuid: readMachine(configDir).uuid, now };
  if (info === 'damaged') {
    return { layers: { base: null, retained: [], restricted: undefined, blocked: true }, who, mode, problems };
  }
  return { layers: readPolicyLayers(configDir, info, who.adminPublicKey, who.selfUuid, now, problems), who, mode, problems };
}

export function loadNetwork(configDir: string, now: number): Network {
  const self = readMachine(configDir);
  const modeProblems: string[] = [];
  const info = modeForLoad(configDir, modeProblems);
  // A damaged mode file: nothing is allowed, and the mode shown is the safer one (local: a machine that left it must say so).
  const policyMode: PolicyMode = info === 'damaged' ? 'local' : info.mode;
  const localKey = info !== 'damaged' && info.mode === 'local' ? { localPolicyKeyId: info.localKeyId } : {};
  if (!existsSync(adminPinFile(configDir))) {
    // Not enrolled: no peer can call, so the policy does not matter yet; the mode is still reported.
    return {
      enrolled: false,
      directory: buildDirectory([], { adminPublicKey: '', now, revocations: [], selfUuid: self.uuid }),
      policy: undefined,
      policyMode,
      ...localKey,
      revocations: [],
      problems: modeProblems,
    };
  }
  const pin = readAdminPin(configDir);
  const revocations = readRevocations(configDir);
  const directory = buildDirectory(readPeers(configDir), { adminPublicKey: pin.adminPublicKey, now, revocations, selfUuid: self.uuid });
  const problems = [...directory.problems, ...modeProblems];
  const policy = info === 'damaged' ? undefined : loadPolicyInForce(configDir, info, pin.adminPublicKey, self.uuid, now, problems);
  return { enrolled: true, directory, policy, policyMode, ...localKey, revocations, problems };
}

/** The highest serial among the registrations stored here for `uuid`: what a revocation of that machine must cover. */
export function registeredSerial(configDir: string, uuid: string): number | undefined {
  let highest: number | undefined;
  for (const p of readPeers(configDir)) {
    const body = (p.registration as { body?: RegistrationBody } | undefined)?.body;
    if (body && body.uuid === uuid && (highest === undefined || body.serial > highest)) {
      highest = body.serial;
    }
  }
  return highest;
}

export interface UntoldPeer {
  uuid: string;
  name: string;
  /** Why the directory leaves this machine out: it is never handed a document. */
  cause: 'revoked' | 'registration expired' | 'registration not trusted';
}

/**
 * The machines this one holds a registration for but does NOT trust right now (revoked, or registration expired, or another key than the one registered): a
 * distribution built from `trustedRegistrations` leaves them out, so a report that names only who was told would hide them. Sorted by name.
 */
export function untoldPeers(configDir: string, now: number): UntoldPeer[] {
  const self = readMachine(configDir);
  const trusted = new Set(trustedRegistrations(configDir, now).map((r) => r.body.uuid));
  const revocations = readRevocations(configDir);
  const best = new Map<string, RegistrationBody>();
  for (const p of readPeers(configDir)) {
    const body = (p.registration as { body?: RegistrationBody } | undefined)?.body;
    if (!body || body.uuid === self.uuid || trusted.has(body.uuid)) {
      continue;
    }
    const held = best.get(body.uuid);
    if (held === undefined || body.serial > held.serial) {
      best.set(body.uuid, body);
    }
  }
  const untold: UntoldPeer[] = [];
  for (const body of best.values()) {
    const revoked = revocations.some((r) => r.uuid === body.uuid && r.serial >= body.serial);
    untold.push({ uuid: body.uuid, name: body.name, cause: revoked ? 'revoked' : body.validTo < now ? 'registration expired' : 'registration not trusted' });
  }
  return untold.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The registrations of the peers this machine trusts right now (admin-signed, current, unrevoked, newest serial per machine):
 * what the admin distributes to the other peers. A registration that the directory left out is never handed on.
 */
export function trustedRegistrations(configDir: string, now: number): SignedRegistration[] {
  const network = loadNetwork(configDir, now);
  const stored = readPeers(configDir);
  const trusted: SignedRegistration[] = [];
  for (const machine of network.directory.machines()) {
    const peer = network.directory.find(machine.uuid);
    if (!peer) {
      continue;
    }
    let best: SignedRegistration | undefined;
    for (const p of stored) {
      const body = (p.registration as { body?: RegistrationBody } | undefined)?.body;
      if (!body || body.uuid !== machine.uuid || body.identityPublicKey !== peer.identityPublicKey) {
        continue;
      }
      if (best === undefined || body.serial > best.body.serial) {
        best = p.registration;
      }
    }
    if (best) {
      trusted.push(best);
    }
  }
  return trusted;
}
