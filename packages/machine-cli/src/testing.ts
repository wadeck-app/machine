import { dirname, join } from 'node:path';
import { recordInstalled } from './policyRecord.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runCli, type CliIo } from './cli.js';
import { adminInit, adminKeyFile, adminPinFile, assertCanInitAdminKey, readAdminPin, unlockAdminKey } from './admin.js';
import { signAliasesFor } from './aliasesStore.js';
import type { Timing } from './cliTypes.js';
import { readMachine } from './identity.js';
import type { PromptTimer } from './prompt.js';
import { approvalSealContext, pairSecretContext, sealApproval, sealBundle, type SealedBundle } from './approval.js';
import { PLACEHOLDER, registerDraft } from './approvalDraft.js';
import { NotInitializedError } from './errors.js';
import { exportMachineInfo, registerMachine, type MachineInfo } from './network.js';
import { documentSealContext, openSealed, sealTo, type InputDeclaration } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import type { SessionRunner } from './editBase.js';

// Test helpers (not shipped logic): drive the CLI in-process, and provision two machines that trust each other.

/**
 * Like `cliRaw`, but `join` and `setup` get `--policy admin` unless the test names one: the "Allow list" question
 * (decision 70) is not what most tests are about. The tests of that question call `cliRaw`.
 */
export async function cli(configDir: string, args: string[], prompt?: (label: string) => Promise<string>, extraIo: Partial<CliIo> = {}): Promise<{ code: number; out: string; err: string }> {
  const asksAllowList = (args[0] === 'join' || args[0] === 'setup') && !args.includes('--policy');
  return cliRaw(configDir, asksAllowList ? [...args.slice(0, args.includes('--') ? args.indexOf('--') : args.length), '--policy', 'admin', ...args.slice(args.includes('--') ? args.indexOf('--') : args.length)] : args, prompt, extraIo);
}

let autoAcknowledge = false;
/**
 * Tests that sign several policies in a row with no network: the target "acknowledges" each one signed by `admin allow|block|cmd-alias|allow-set` (it becomes the cache, the base of
 * the next edit, as an acknowledged delivery does). Without it a signed policy stays pending and is never a base (MACH-174, decision 201). Call with false in afterEach.
 */
export function acknowledgeSignedPolicies(on: boolean): void {
  autoAcknowledge = on;
}

/** Every pending policy of `configDir` becomes the cache, as if the target had acknowledged it. */
export function acknowledgePending(configDir: string): void {
  const dir = join(configDir, 'policies');
  if (!existsSync(dir)) {
    return;
  }
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.pending.json')) {
      recordInstalled(configDir, JSON.parse(readFileSync(join(dir, name), 'utf8')));
    }
  }
}

export async function cliRaw(configDir: string, args: string[], prompt?: (label: string) => Promise<string>, extraIo: Partial<CliIo> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  // Everything after "--" is the remote command: options must come before it.
  const split = args.indexOf('--');
  const argv = split === -1 ? [...args, '--config-dir', configDir] : [...args.slice(0, split), '--config-dir', configDir, ...args.slice(split)];
  const code = await runCli(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), ...(prompt ? { prompt } : {}), discoveryScan: () => Promise.reject(new Error('a test ran a real LAN scan: inject io.discoveryScan')), discoveryEnv: { platform: 'linux', interfaces: () => ({}), categories: async () => ({ kind: 'undetectable' }) }, ...extraIo }, {});
  if (autoAcknowledge && argv[0] === 'admin' && ['allow', 'block', 'cmd-alias', 'allow-set'].includes(argv[1] ?? '')) {
    acknowledgePending(configDir);
  }
  return { code, out, err };
}

export async function ok(configDir: string, args: string[], prompt?: () => Promise<string>): Promise<{ code: number; out: string; err: string }> {
  const r = await cli(configDir, args, prompt);
  if (r.code !== 0) {
    throw new Error(`machine ${args.join(' ')} failed (${r.code}): ${r.err}`);
  }
  return r;
}

export interface PolicyDraftEntry {
  input?: InputDeclaration;
  shell: string;
  command?: string;
  template?: string;
  limits?: { maxCalls?: number; expiresAt?: number };
}

/**
 * A is the admin machine ("desktop"), B receives commands ("laptop"): initialized, registered with each other through
 * bundles, B pins the admin key and has the policy installed. No daemon is started.
 */
export async function provision(root: string, a: string, b: string, policy: PolicyDraftEntry[]): Promise<string> {
  await ok(a, ['init', '--name', 'desktop']);
  await ok(b, ['init', '--name', 'laptop']);
  const { passphrase } = makeAdmin(a);
  const prompt = async () => passphrase;

  await ok(a, ['peer', 'info', '--out', join(root, 'a-info.json')]);
  await ok(b, ['peer', 'info', '--out', join(root, 'b-info.json')]);
  // One pair secret for the pair: the second registration reuses the first bundle's secret.
  await ok(a, ['admin', 'register', join(root, 'b-info.json'), '--out', join(root, 'for-a.json')], prompt);
  await ok(a, ['admin', 'register', join(root, 'a-info.json'), '--secret-from', join(root, 'for-a.json'), '--out', join(root, 'for-b.json')], prompt);
  await ok(a, ['peer', 'import', join(root, 'for-a.json')]);
  await ok(b, ['admin', 'pin', join(a, 'admin.json')]);
  await ok(b, ['peer', 'import', join(root, 'for-b.json')]);

  const target = readMachine(b).uuid;
  writeFileSync(join(root, 'draft.json'), JSON.stringify({ v: policy.some((e) => e.input !== undefined || e.template !== undefined) ? 3 : 1, target, version: 1, baseVersion: 0, defaults: policy, peers: {} }));
  await ok(a, ['admin', 'sign-policy', join(root, 'draft.json'), '--no-distribute', '--out', join(root, 'policy-b.json')], prompt);
  // The setup policy leaves its `admin-policy-signed` audit line (MACH-149); the tests that use this helper count the audit lines of their own, so they start from an empty log.
  rmSync(join(a, 'audit.log'), { force: true });
  await ok(b, ['policy', 'install', join(root, 'policy-b.json')]);
  // Installing the file on B is the acknowledgement of the target: the policy signed on A is now the cache (the base) of A for B, not a pending one.
  recordInstalled(a, JSON.parse(readFileSync(join(root, 'policy-b.json'), 'utf8')));
  // The admin passphrase, for tests that sign again from the admin machine.
  return passphrase;
}

export interface TestAdmin {
  dir: string;
  passphrase: string;
  adminPublicKey: string;
  adminKeyId: string;
}

interface CachedAdmin {
  admin: Omit<TestAdmin, 'dir'>;
  keyFile: Buffer;
  pinFile: Buffer;
  /** The directories that got this key: it is given again only when none of them exists any more. */
  dirs: string[];
}

// Encrypting an admin key costs a real PBKDF2, so the keys are made once per test file (vitest isolates files) and copied.
const adminCache: CachedAdmin[] = [];

/**
 * An admin key in `dir`, created with the existing admin code (tests only). The key of an earlier test of the same file is
 * reused once its directories are removed: two directories that exist together never share a key or a passphrase.
 */
export function makeAdmin(dir: string): TestAdmin {
  const free = adminCache.find((c) => c.dirs.every((d) => !existsSync(d)));
  if (free) {
    assertCanInitAdminKey(dir);
    mkdirSync(dirname(adminKeyFile(dir)), { recursive: true, mode: 0o700 });
    writeFileSync(adminKeyFile(dir), free.keyFile, { flag: 'wx', mode: 0o600 });
    writeFileSync(adminPinFile(dir), free.pinFile, { mode: 0o644 });
    free.dirs.push(dir);
    return { dir, ...free.admin };
  }
  const r = adminInit(dir);
  const admin = { passphrase: r.passphrase, adminPublicKey: r.adminPublicKey, adminKeyId: r.adminKeyId };
  adminCache.push({ admin, keyFile: readFileSync(adminKeyFile(dir)), pinFile: readFileSync(adminPinFile(dir)), dirs: [dir] });
  return { dir, ...admin };
}

/**
 * The approval an admin console would send for the machine initialized in `candidateDir`, built with the existing admin
 * functions (registerMachine): its own registration, the admin pin document and the registrations of `peerDirs`.
 * `selfInfo` registers another machine than the candidate (mix-up tests).
 * The pair secrets are sealed like `machine admin approve` does, but only when the fake relay stores the approval (the
 * candidacy random is not known before): see approvalDraft.ts. `sealRecipientKey`, `sealRandom` and `sealPlaintext` seal
 * wrongly on purpose (refusal tests).
 */
export async function buildApproval(
  admin: TestAdmin,
  candidateDir: string,
  options: { peerDirs?: string[]; selfInfo?: MachineInfo; sealRecipientKey?: string; sealRandom?: string; sealPlaintext?: Uint8Array; /** `own`: the approval carries the encrypted admin key file of `admin.dir`, as `machine admin approve` does (WP2 of admin-key-distribution.md). */ adminKeyFile?: 'own' } = {},
): Promise<Record<string, unknown>> {
  const prompt = async () => admin.passphrase;
  const now = () => Math.floor(Date.now() / 1000);
  const register = (info: MachineInfo) => registerMachine(admin.dir, info, { now, prompt, validForDays: 30 });
  const self = await register(options.selfInfo ?? exportMachineInfo(candidateDir));
  const peers: Awaited<ReturnType<typeof register>>[] = [];
  for (const dir of options.peerDirs ?? []) peers.push(await register(exportMachineInfo(dir)));
  let adminUuid: string | null = null;
  try {
    adminUuid = exportMachineInfo(admin.dir).uuid;
  } catch (e) {
    if (!(e instanceof NotInitializedError)) {
      throw e;
    }
  }
  const candidate = exportMachineInfo(candidateDir);
  const placeholder = (b: { registration: SealedBundle['registration'] }): SealedBundle => ({ registration: b.registration, sealedPairSecret: PLACEHOLDER });
  const placeholders = { self: placeholder(self), peers: peers.map(placeholder) };
  const approval = { v: 1, self: placeholders.self, admin: { v: 1, adminPublicKey: admin.adminPublicKey, adminKeyId: admin.adminKeyId }, adminUuid, peers: placeholders.peers, ...(options.adminKeyFile === 'own' ? { adminKeyFile: JSON.parse(readFileSync(adminKeyFile(admin.dir), 'utf8')) as unknown } : {}) };
  registerDraft(approval, {
    secrets: { self: self.pairSecret, peers: peers.map((p) => p.pairSecret) },
    complete: (random) => {
      const sealRandom = options.sealRandom ?? random;
      const key = options.sealRecipientKey ?? candidate.identityPublicKey;
      const seal = (bundle: typeof self, slot: string): SealedBundle => {
        const parts = { adminUuid, candidateUuid: candidate.uuid, random: sealRandom, slot };
        if (options.sealPlaintext === undefined) {
          return sealBundle(bundle, key, parts);
        }
        return { registration: bundle.registration, sealedPairSecret: sealTo(key, options.sealPlaintext, pairSecretContext(parts)) };
      };
      const fill = (target: SealedBundle, bundle: typeof self, slot: string): void => {
        if (target.sealedPairSecret === PLACEHOLDER) {
          target.sealedPairSecret = seal(bundle, slot).sealedPairSecret;
        }
      };
      // Fill the entries this draft created: a test may have replaced approval.self or approval.peers since.
      fill(placeholders.self, self, 'self');
      placeholders.peers.forEach((p, i) => fill(p, peers[i] as typeof self, `peer:${(peers[i] as typeof self).registration.body.uuid}`));
      // The whole approval is sealed to the real candidate key like `machine admin approve` does (options.sealRecipientKey only breaks the pair secrets).
      return sealApproval({ ...approval, random }, candidate.identityPublicKey, candidate.uuid);
    },
  });
  return approval;
}

/**
 * The inner approval of what the relay stores for a candidacy (decision 78: it is one sealed blob). Tests only: it needs the identity key of the candidate,
 * which the relay never has. Throws when the stored approval is not sealed to that candidate.
 */
export function openApprovalFor(candidateDir: string, stored: unknown): any {
  const outer = stored as { random: string; sealed: string };
  const me = readMachine(candidateDir);
  return JSON.parse(Buffer.from(openSealed(me.identity.privateKeyPkcs8, outer.sealed, approvalSealContext(me.uuid, outer.random))).toString('utf8'));
}

/** The clear payload of an inbox document addressed to the machine in `dir` (decision 78: sealed to it). Tests only. */
export function openDocumentFor(dir: string, document: unknown): any {
  const { kind, to, id, payload } = (document as { body: { kind: 'peer' | 'policy' | 'revocation'; to: string; id: string; payload: { sealed: string } } }).body;
  return JSON.parse(Buffer.from(openSealed(readMachine(dir).identity.privateKeyPkcs8, payload.sealed, documentSealContext(kind, to, id))).toString('utf8'));
}

/** What a hostile relay cannot do (it cannot open) but a test of the candidate's checks needs: change the inner approval of a stored one, sealed again in place. */
export function rewriteApprovalFor(candidateDir: string, stored: unknown, change: (inner: any) => void): void {
  const outer = stored as { v: 2; random: string; sealed: string };
  const inner = openApprovalFor(candidateDir, stored);
  change(inner);
  outer.sealed = sealApproval(inner, exportMachineInfo(candidateDir).identityPublicKey, exportMachineInfo(candidateDir).uuid).sealed;
}

/** A clock that never waits: sleeping advances it, so a 15 minute wait costs nothing. `onSleep` is the admin's move. */
export function fakeTiming(onSleep: (ms: number, count: number) => void = () => undefined, pollIntervalMs = 3000): Timing & { sleeps: number[]; now: () => number } {
  let t = 1_000_000;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => t,
    nowMs: () => t,
    pollIntervalMs,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
      onSleep(ms, sleeps.length);
    },
  };
}

/** A prompt timer that never waits: the test fires it by hand and reads the delay that was asked for. */
export function fakePromptTimer(): { timer: PromptTimer; pending: () => number; delays: number[]; fire: () => void } {
  const pending = new Map<number, () => void>();
  const delays: number[] = [];
  let next = 0;
  return {
    timer: {
      set: (fn, ms) => {
        delays.push(ms);
        pending.set(++next, fn);
        return next;
      },
      clear: (handle) => void pending.delete(handle as number),
    },
    pending: () => pending.size,
    delays,
    fire: () => {
      const all = [...pending.values()];
      pending.clear();
      for (const fn of all) fn();
    },
  };
}

/** A network alias stored on the admin machine, signed with its passphrase: what `machine admin alias set` stores, without the relay (decision 116). */
export async function storeNetworkAlias(adminDir: string, passphrase: string, alias: string, uuid: string): Promise<void> {
  const key = await unlockAdminKey(adminDir, async () => passphrase);
  signAliasesFor(adminDir, { adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminPublicKey: readAdminPin(adminDir).adminPublicKey, now: Math.floor(Date.now() / 1000), entries: [{ alias, uuid }] });
}

export interface FakeTarget {
  runner: SessionRunner;
  /** Connections opened (a probe counts one, a read one). */
  sessions: number;
  /** The frames the admin sent. */
  frames: any[];
}

/**
 * A target machine as the admin command sees it: `reply(frame)` answers a `policy-read` frame; `online: false` cannot be reached (the wake path included). Tests only.
 */
export function fakeTarget(reply: (frame: any) => unknown, online = true): FakeTarget {
  const state: FakeTarget = {
    sessions: 0,
    frames: [],
    runner: async (use) => {
      state.sessions += 1;
      if (!online) {
        return { ok: false, error: 'connect timed out' };
      }
      let pending: unknown;
      const session = {
        send: (frame: unknown) => {
          state.frames.push(frame);
          // A build that predates a message refuses it as `unknown-message` (the probe of restrictions, `op-status`, reaches such a build): never a crash of the double.
          pending = (frame as { type?: unknown }).type === 'policy-read' ? reply(frame) : { type: 'refused', reason: 'unknown-message', message: 'unknown message type' };
        },
        next: async () => pending,
      } as unknown as PeerSession;
      return { ok: true, value: await use(session) };
    },
  };
  return state;
}

/** The answer of a target that enforces `document` (none: no policy yet), for the request `frame`. */
export const policyAnswer = (frame: any, document: unknown, over: Record<string, unknown> = {}): unknown => {
  const version = document === undefined ? 0 : (document as { body: { version: number } }).body.version;
  return { type: 'policy-read', id: frame.request.body.id, now: Math.floor(Date.now() / 1000), mode: 'admin', version, highestSeen: version, ...(document === undefined ? {} : { document }), ...over };
};

/**
 * A target that enforces exactly what the admin machine `adminDir` recorded for it (the file of the cache, read as is: no migration): "the target is where the
 * admin thinks it is", so a test of the flow around the read does not need a second machine. `online: false`: unreachable. Tests only.
 */
export function targetHoldingCache(adminDir: string, uuid: string, online = true): FakeTarget {
  return fakeTarget((frame) => {
    const file = join(adminDir, 'policies', `${uuid}.json`);
    return policyAnswer(frame, existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined);
  }, online);
}
