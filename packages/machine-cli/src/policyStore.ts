import { createHash } from 'node:crypto';
import {
  StoreError,
  admitOp,
  applyPolicyToStore,
  assertPolicyBody,
  assessStore,
  collectGarbage,
  commitGeneration,
  emptyOpStore,
  foldRestrictions,
  loadNewestGeneration,
  newOpId,
  readMirror,
  retainedOps,
  verifyPolicyOp,
  verifyPolicySignature,
  type AdmissionReason,
  type AdmissionStatus,
  type CoveredId,
  type GenerationBody,
  type GenerationRecord,
  type LoadedGeneration,
  type MirrorValue,
  type OpStore,
  type PendingReset,
  type PolicyBody,
  type SignedPolicy,
  type SignedPolicyOp,
  type StoreCaps,
  type StoreEnv,
  type StoreFs,
  PROBE_GAP_MS,
} from '@wadeck-app/machine-core';
import { DeferredError } from './deferredError.js';
import { readAdminPin } from './admin.js';
import { readMachine } from './identity.js';
import { policyFileNames, storeGenerationNames } from './policyMode.js';
import { join } from 'node:path';
import { createNodeStoreEnv, createNodeStoreFs } from './storeFs.js';

// The generation store on the REAL load and install paths (policy-deltas-candidate.md 2.5, 2.7, 2.9, 12 "Decisions taken during P3"). Everything here runs on an
// injected `StoreFs`/`StoreEnv`, so the crash and race cases are tested with the in-memory fake. The admin line only: local mode has no store.
//
// A target that never admitted an op keeps today's layout (old names, `readStoreLine` answers `old`). The FIRST admitted op enters store mode, which is sticky.

export const RESET_FILE_NAME = 'policy-store.reset.json';
const NAMES = policyFileNames('admin');
const GENERATION_NAME = /^policy-store\.\d{10}\.json$/;

export interface StoreCtx {
  fs: StoreFs;
  env: StoreEnv;
  dir: string;
  adminPublicKey: string;
  targetUuid: string;
  /** Epoch seconds. */
  now: number;
  /** Caps of the retained ops (tests lower them: nobody builds 256 ops). */
  caps?: StoreCaps;
}

const codeOf = (e: unknown): string => (typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : '');
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const at = (ctx: StoreCtx, name: string): string => ctx.fs.join(ctx.dir, name);
const mirrorFile = (ctx: StoreCtx): string => at(ctx, NAMES.state);

function listNames(ctx: StoreCtx): string[] {
  try {
    return ctx.fs.list(ctx.dir);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') {
      return [];
    }
    throw e;
  }
}

/** True once a generation file exists in the directory: store mode is sticky, so this decides which layout an install uses. */
export function storeModeActive(ctx: StoreCtx): boolean {
  return listNames(ctx).some((n) => GENERATION_NAME.test(n));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Old-name bases (the layout of an older build, or of this one before the first op)

interface LegacyFile {
  name: string;
  path: string;
  signed?: SignedPolicy;
  /** Why the file does not verify. */
  problem?: string;
}

function readLegacyFiles(ctx: StoreCtx): LegacyFile[] {
  const out: LegacyFile[] = [];
  for (const name of [NAMES.denyPolicy, NAMES.policy]) {
    const path = at(ctx, name);
    let text: string;
    try {
      text = ctx.fs.readFile(path);
    } catch (e) {
      if (codeOf(e) === 'ENOENT') {
        continue;
      }
      out.push({ name, path, problem: `${path} cannot be read (${messageOf(e)})` });
      continue;
    }
    out.push(verifiedBase(path, name, text, ctx.adminPublicKey));
  }
  return out;
}

function verifiedBase(path: string, name: string, text: string, adminPublicKey: string): LegacyFile {
  let signed: SignedPolicy;
  try {
    signed = JSON.parse(text) as SignedPolicy;
  } catch {
    return { name, path, problem: `${path} is not valid JSON` };
  }
  const why = baseProblem(signed, adminPublicKey);
  return why === undefined ? { name, path, signed } : { name, path, problem: `${path} ${why}` };
}

function baseProblem(signed: SignedPolicy, adminPublicKey: string): string | undefined {
  if (typeof signed !== 'object' || signed === null || typeof signed.signature !== 'string' || typeof signed.body !== 'object' || signed.body === null) {
    return 'is not a signed policy';
  }
  if (!verifyPolicySignature(signed, adminPublicKey, 'admin')) {
    return 'does not match the admin signature';
  }
  try {
    assertPolicyBody(signed.body);
  } catch (e) {
    return `is signed but is not a policy this build reads (${messageOf(e)})`;
  }
  return undefined;
}

const sameBase = (a: SignedPolicy, b: SignedPolicy): boolean => a.signature === b.signature && JSON.stringify(a.body) === JSON.stringify(b.body);

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// The loader

export interface LegacyAction {
  file: LegacyFile;
  /** `remove`: adopted or identical, nothing is lost. `archive`: a different or damaged file is linked aside first, never deleted. */
  action: 'remove' | 'archive';
  /** Suffix of the archive name. */
  tag: string;
  warning?: string;
}

export interface LegacyView {
  files: LegacyFile[];
  /** At least one old-name file is present: a writer commits (when one is newer) and removes or archives them. */
  reconcile: boolean;
  /** An old-name base is newer than the base of the newest generation. */
  newer: boolean;
  actions: LegacyAction[];
}

export type StoreRefusalCode = 'store-damaged' | 'store-missing' | 'store-rolled-back' | 'store-io';

export type StoreLine =
  /** No generation file: today's layout. `notes` are failures to show (a deleted policy that the mirror still remembers). */
  | { kind: 'old'; notes: string[] }
  | { kind: 'store'; gen: number; store: OpStore; record: GenerationRecord; floor: number; mirror: MirrorValue | null; legacy: LegacyView; warnings: string[] }
  | {
      kind: 'refused';
      code: StoreRefusalCode;
      message: string;
      floor: number;
      /** The newest generation file, when it is the damaged thing: what a reset token is bound to. */
      damaged?: { file: string; fileDigest: string };
      /** `store-rolled-back` only: the store as it stands, for the recovery by a whole policy on the mirror version. */
      recover?: { store: OpStore; gen: number };
    };

type MirrorRead = { mirror: MirrorValue | null; problem?: string };

function readMirrorSafe(ctx: StoreCtx): MirrorRead {
  try {
    return { mirror: readMirror(ctx.fs, mirrorFile(ctx)) };
  } catch (e) {
    return { mirror: null, problem: messageOf(e) };
  }
}

const isCovered = (c: unknown): c is CoveredId =>
  typeof c === 'object' && c !== null && typeof (c as CoveredId).id === 'string' && typeof (c as CoveredId).digest === 'string' && Number.isSafeInteger((c as CoveredId).until);

const arrayOf = <T>(value: unknown, keep: (x: unknown) => x is T): T[] => (Array.isArray(value) ? value.filter(keep) : []);
const isString = (x: unknown): x is string => typeof x === 'string';

/** Verifies the content of an ok generation. Anything that fails puts NO policy in force (integrity rule, 2.5): the answer names the file and the op ids. */
function verifyRecord(ctx: StoreCtx, loaded: Extract<LoadedGeneration, { state: 'ok' }>): { ok: true; base: SignedPolicy | null; ops: SignedPolicyOp[]; covered: CoveredId[]; resetsConsumed: string[] } | { ok: false; message: string } {
  const rec = loaded.record;
  const fail = (what: string): { ok: false; message: string } => ({
    ok: false,
    message: `${loaded.file} ${what}: no policy is in force and every command is refused until it is repaired: ask this machine for a reset token (machine admin policy refresh <machine>) and sign a reset policy, or restore the file from a backup`,
  });
  let base: SignedPolicy | null = null;
  if (rec.base !== null) {
    if (typeof rec.base !== 'object' || rec.base === undefined) {
      return fail('holds a base policy that is not a signed policy');
    }
    const why = baseProblem(rec.base as SignedPolicy, ctx.adminPublicKey);
    if (why !== undefined) {
      return fail(`holds a base policy that ${why}`);
    }
    base = rec.base as SignedPolicy;
  }
  if (!Array.isArray(rec.ops)) {
    return fail('has no list of restrictions');
  }
  const ops: SignedPolicyOp[] = [];
  const failing: string[] = [];
  for (const raw of rec.ops as unknown[]) {
    const verified = verifyPolicyOp(raw, { adminPublicKey: ctx.adminPublicKey, targetUuid: ctx.targetUuid });
    if (verified.ok) {
      ops.push(raw as SignedPolicyOp);
    } else {
      failing.push(`${String((raw as { body?: { id?: unknown } } | null)?.body?.id ?? '?')} (${verified.reason})`);
    }
  }
  if (failing.length > 0) {
    return fail(`holds restriction${failing.length === 1 ? '' : 's'} that fail${failing.length === 1 ? 's' : ''} verification: ${failing.join(', ')}`);
  }
  return { ok: true, base, ops, covered: arrayOf(rec.covered, isCovered), resetsConsumed: arrayOf(rec.resetsConsumed, isString) };
}

function legacyView(files: LegacyFile[], storeBase: SignedPolicy | null): { view: LegacyView; effective: SignedPolicy | null; warnings: string[] } {
  const storeVersion = storeBase?.body.version ?? -1;
  const verified = files.filter((f) => f.signed !== undefined).sort((a, b) => (b.signed as SignedPolicy).body.version - (a.signed as SignedPolicy).body.version);
  const best = verified[0]?.signed;
  const newer = best !== undefined && best.body.version > storeVersion;
  const effective = newer ? (best as SignedPolicy) : storeBase;
  const warnings: string[] = [];
  const actions: LegacyAction[] = files.map((file): LegacyAction => {
    if (file.signed === undefined) {
      const warning = `${file.problem ?? file.path} while this machine is in store mode (the store is authoritative)`;
      warnings.push(`${warning}: it is archived at the next write`);
      return { file, action: 'archive', tag: 'damaged', warning };
    }
    const signed = file.signed;
    if (effective !== null && sameBase(signed, effective)) {
      return { file, action: 'remove', tag: `v${signed.body.version}` };
    }
    const effectiveVersion = effective?.body.version ?? -1;
    const warning =
      signed.body.version === effectiveVersion
        ? `${file.path} holds a DIFFERENT policy of the same version ${signed.body.version} as the store, the store wins`
        : `${file.path} holds version ${signed.body.version}, older than the policy in force (${effectiveVersion})`;
    warnings.push(`${warning}: it is archived at the next write`);
    return { file, action: 'archive', tag: `v${signed.body.version}`, warning };
  });
  // An adopted newer base is not a warning: it is the old build's install, taken in by the next commit.
  return { view: { files, reconcile: files.length > 0, newer, actions }, effective, warnings };
}

function interpret(ctx: StoreCtx, loaded: LoadedGeneration, read: MirrorRead, files: LegacyFile[]): StoreLine {
  const mirror = read.mirror;
  const floor = Math.max(mirror?.version ?? 0, mirror?.highestSeen ?? 0);
  if (loaded.state === 'none') {
    if (mirror !== null && (mirror.gen ?? 0) > 0) {
      return {
        kind: 'refused',
        code: 'store-missing',
        floor,
        message: `no policy store file exists but this machine already committed generation ${mirror.gen}: the store was deleted or archived (antivirus, a backup restore, a cleanup, a mode switch): no policy is in force and every command is refused; sign one whole policy on version ${mirror.version} (machine admin allow ..., after machine admin policy refresh <machine>) to restore it; restrictions that were retained are NOT in force`,
      };
    }
    const health = assessStore(loaded, mirror, { legacyPresent: files.length > 0 });
    return { kind: 'old', notes: health.status === 'missing' ? [health.message] : [] };
  }
  if (loaded.state === 'damaged') {
    return { kind: 'refused', code: 'store-damaged', floor, message: loaded.message, damaged: { file: loaded.file, fileDigest: loaded.fileDigest } };
  }
  const content = verifyRecord(ctx, loaded);
  if (!content.ok) {
    return { kind: 'refused', code: 'store-damaged', floor, message: content.message, damaged: { file: loaded.file, fileDigest: loaded.digest } };
  }

  const { view, effective, warnings } = legacyView(files, content.base);
  const version = effective?.body.version ?? loaded.record.version;
  const store: OpStore = {
    base: effective,
    version,
    highestSeen: Math.max(loaded.record.highestSeen, mirror?.highestSeen ?? 0, version),
    ops: content.ops,
    covered: content.covered,
    resetsConsumed: content.resetsConsumed,
  };
  if (read.problem !== undefined) {
    warnings.push(`${read.problem}: the rollback floor of the store alone is used until it is fixed`);
  }
  const health = assessStore(loaded, mirror, { effectiveVersion: version });
  if (health.status === 'rolled-back') {
    const recoverVersion = Math.max(version, mirror?.version ?? 0);
    return {
      kind: 'refused',
      code: 'store-rolled-back',
      floor: health.floor,
      message: health.message,
      recover: { store: { ...store, version: recoverVersion, highestSeen: Math.max(store.highestSeen, health.floor) }, gen: loaded.gen },
    };
  }
  return { kind: 'store', gen: loaded.gen, store, record: loaded.record, floor: store.highestSeen, mirror, legacy: view, warnings };
}

/** What is in force in the directory: the old layout, a healthy store, or a refusal that names cause and fix. Writes nothing. */
export function readStoreLine(ctx: StoreCtx): StoreLine {
  let loaded: LoadedGeneration;
  try {
    loaded = loadNewestGeneration(ctx.fs, ctx.env, ctx.dir);
  } catch (e) {
    return { kind: 'refused', code: 'store-io', floor: 0, message: `${messageOf(e)}: no policy is in force until it is fixed` };
  }
  const read = readMirrorSafe(ctx);
  const names = loaded.state === 'none' ? listNames(ctx) : [];
  const files = loaded.state === 'none' ? (names.includes(NAMES.policy) || names.includes(NAMES.denyPolicy) ? readLegacyFiles(ctx) : []) : readLegacyFiles(ctx);
  return interpret(ctx, loaded, read, files);
}

/** The folded policy a loader enforces: the base with the retained restrictions on top. `undefined` when there is no base (nothing is allowed). */
export function effectivePolicy(ctx: StoreCtx, line: Extract<StoreLine, { kind: 'store' }>): { policy?: PolicyBody; problems: string[] } {
  const base = line.store.base;
  if (base === null) {
    return { problems: [] };
  }
  const retained = retainedOps(line.store);
  if (retained.length === 0) {
    return { policy: base.body, problems: [] };
  }
  const folded = foldRestrictions(base.body, retained, { target: ctx.targetUuid, adminKeyId: base.body.adminKeyId, now: ctx.now });
  if (!folded.ok) {
    return { problems: [`[fail] the retained restrictions cannot be applied to the policy (${folded.reason}: ${folded.message}): no policy is in force and every command is refused; sign a whole policy that reads them (machine admin policy refresh <machine>) or reset the store`] };
  }
  return { policy: folded.body, problems: [] };
}

/** The problem lines of a line, for `Network.problems`: failures start with `[fail] `, warnings are plain (the printers add `[warn] `). */
export function lineProblems(line: StoreLine): string[] {
  if (line.kind === 'old') {
    return line.notes.map((n) => `[fail] ${n}`);
  }
  if (line.kind === 'refused') {
    return [`[fail] ${line.message}`];
  }
  return line.warnings;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Writing

const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** One row of the status log (`admissions`, the last 512) that the `op-status` frame (package 5) reads. Never a command text. */
export interface AdmissionRow {
  id: string;
  outcome: 'admitted' | 'refused';
  reason?: string;
  time: number;
}
/** An op that is held (`deferred`, at most 256) with the reason it is held for. */
export interface DeferredRow {
  id: string;
  reason: string;
  since: number;
}
export const ADMISSION_ROWS = 512;
export const DEFERRED_ROWS = 256;

function recordOf(store: OpStore, previous?: GenerationRecord, rows: { admissions?: unknown[]; deferred?: unknown[] } = {}): GenerationBody {
  return {
    version: store.version,
    highestSeen: store.highestSeen,
    base: store.base,
    ops: store.ops,
    covered: store.covered,
    resetsConsumed: store.resetsConsumed,
    admissions: rows.admissions ?? arr(previous?.admissions),
    deferred: rows.deferred ?? arr(previous?.deferred),
  };
}

const minGenOf = (ctx: StoreCtx): number => (readMirrorSafe(ctx).mirror?.gen ?? 0) + 1;

interface SettleResult {
  removed: string[];
  archived: string[];
  warnings: string[];
}

/** Old-name files after a commit: removed when adopted or identical, linked aside (never deleted) when different or damaged. Failures are warnings that name the file. */
function settleLegacy(ctx: StoreCtx, actions: LegacyAction[]): SettleResult {
  const result: SettleResult = { removed: [], archived: [], warnings: [] };
  for (const { file, action, tag, warning } of actions) {
    try {
      if (action === 'archive') {
        const archive = `${file.path}.archived-${tag}`;
        try {
          ctx.fs.link(file.path, archive);
        } catch (e) {
          if (codeOf(e) !== 'EEXIST') {
            throw e;
          }
        }
        result.archived.push(archive);
        if (warning !== undefined) {
          result.warnings.push(`${warning}: archived as ${archive}, never deleted`);
        }
      }
      ctx.fs.unlink(file.path);
      if (action === 'remove') {
        result.removed.push(file.path);
      }
    } catch (e) {
      if (codeOf(e) === 'ENOENT') {
        continue;
      }
      if (e instanceof Error && e.name === 'SimulatedCrash') {
        throw e;
      }
      result.warnings.push(`the new policy store is committed but ${file.path} (an older build's copy) cannot be moved aside (${messageOf(e)}): remove it by hand, otherwise it is read again at every load`);
    }
  }
  return result;
}

function afterCommit(ctx: StoreCtx, warnings: string[]): void {
  try {
    const gc = collectGarbage(ctx.fs, ctx.env, ctx.dir);
    for (const f of gc.failed) warnings.push(`${at(ctx, f.name)} could not be removed (${f.code}): it is retried at the next commit`);
  } catch (e) {
    warnings.push(`cleanup of old policy store files failed (${messageOf(e)}): it is retried at the next commit`);
  }
}

/** A refused store line is a state that is cured outside the document (a repaired or restored file): the document is DEFERRED, never an endless error. */
const refusal = (line: Extract<StoreLine, { kind: 'refused' }>): Error => new DeferredError(line.code, `policy store ${line.code}: ${line.message}`);

/**
 * The daemon must not stall its event loop on a busy store (spec 2.7 step 4): the blocking back-off of the commit is cut to `budgetMs` IN TOTAL, then the commit
 * fails `store-busy` (deferred, retried at the next round). The one-second probe gap of an unsupported file system is not a back-off and is let through.
 */
export function withSleepBudget(env: StoreEnv, budgetMs: number): StoreEnv {
  let spent = 0;
  return {
    ...env,
    sleep: (ms) => {
      if (ms >= PROBE_GAP_MS) {
        return env.sleep(ms);
      }
      if (spent + ms > budgetMs) {
        throw new StoreError('store-busy', `policy store: still busy after ${spent} ms (a scanner, a backup tool or another writer holds it): the document stays queued and is tried again at the next round`);
      }
      spent += ms;
      return env.sleep(ms);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Whole policy

export interface InstallOutcome {
  kind: 'installed' | 'already-installed';
  body: PolicyBody;
  gen?: number;
  warnings: string[];
}

const resetOf = (signed: SignedPolicy): string | undefined => {
  const resets = (signed?.body as { resets?: unknown } | undefined)?.resets;
  return typeof resets === 'string' ? resets : undefined;
};

const pendingResetFile = (ctx: StoreCtx): string => at(ctx, RESET_FILE_NAME);

function readPendingReset(ctx: StoreCtx): PendingReset | undefined {
  let text: string;
  try {
    text = ctx.fs.readFile(pendingResetFile(ctx));
  } catch (e) {
    if (codeOf(e) === 'ENOENT') {
      return undefined;
    }
    throw new Error(`${pendingResetFile(ctx)} cannot be read (${messageOf(e)}): ask this machine for a new reset token (machine admin policy refresh <machine>)`);
  }
  try {
    const raw = JSON.parse(text) as Partial<PendingReset> & { v?: unknown };
    if (raw.v === 1 && typeof raw.token === 'string' && typeof raw.fileDigest === 'string' && Number.isSafeInteger(raw.resetBase)) {
      return { token: raw.token, fileDigest: raw.fileDigest, resetBase: raw.resetBase as number };
    }
  } catch {
    // Falls through: an unreadable token file is no pending reset.
  }
  throw new Error(`${pendingResetFile(ctx)} is corrupt or invalid: delete it and ask this machine for a new reset token (machine admin policy refresh <machine>)`);
}

/** The covered ids and used reset tokens of a damaged file, when it still parses: copied into the reset generation so a relay copy of a dropped op is not re-admitted. */
function salvage(ctx: StoreCtx, file: string): { covered: CoveredId[]; resetsConsumed: string[] } {
  try {
    const raw = JSON.parse(ctx.fs.readFile(file)) as { covered?: unknown; resetsConsumed?: unknown };
    return { covered: arrayOf(raw.covered, isCovered), resetsConsumed: arrayOf(raw.resetsConsumed, isString) };
  } catch {
    return { covered: [], resetsConsumed: [] };
  }
}

function archiveDamaged(ctx: StoreCtx, damaged: { file: string; fileDigest: string }): string {
  const text = ctx.fs.readFile(damaged.file);
  if (sha256(text) !== damaged.fileDigest) {
    throw new Error(`${damaged.file} changed while the reset was prepared: run the command again`);
  }
  const stamp = new Date(ctx.now * 1000).toISOString().replace(/[:.]/g, '-');
  const archive = at(ctx, `policy-store.archived-${stamp}-${damaged.fileDigest.slice(0, 8)}.json`);
  try {
    ctx.fs.createFileSynced(archive, text);
  } catch (e) {
    // A re-run of the same reset (a lost race) already copied it.
    if (codeOf(e) !== 'EEXIST') {
      throw e;
    }
  }
  return archive;
}

/**
 * Installs a whole policy on a target in store mode: one `commitGeneration` (reconcile of old-name bases, compare-and-set against the EFFECTIVE version and the floor
 * max(store, mirror), `reads` and the deny cap through `applyPolicyToStore`). A policy with `resets` is the signed reset of a damaged store: the damaged file is COPIED
 * aside, then ONE exclusive link publishes the fresh generation. Refusals throw `policy refused (<reason>): <cause and fix>`, like the old layout.
 */
export function installPolicyInStore(ctx: StoreCtx, signed: SignedPolicy): InstallOutcome {
  const warnings: string[] = [];
  let actions: LegacyAction[] = [];
  let archived: string | undefined;
  const applyCtx = { adminPublicKey: ctx.adminPublicKey, targetUuid: ctx.targetUuid, now: ctx.now, mode: 'admin' as const };
  const result = commitGeneration<InstallOutcome>(ctx.fs, ctx.env, { dir: ctx.dir, mirrorFile: mirrorFile(ctx), minGen: minGenOf(ctx) }, (current) => {
    const line = interpret(ctx, current, readMirrorSafe(ctx), readLegacyFiles(ctx));
    if (line.kind === 'old') {
      throw new Error('policy store: no generation file exists, use the old layout install');
    }
    let store: OpStore;
    let previous: GenerationRecord | undefined;
    let reset: { pending: PendingReset | undefined; fileDigest: string } | undefined;
    if (line.kind === 'store') {
      store = line.store;
      previous = line.record;
      actions = line.legacy.actions;
      warnings.push(...line.warnings.filter((w) => !line.legacy.actions.some((a) => a.warning !== undefined && w.startsWith(a.warning))));
    } else if (line.code === 'store-rolled-back' && line.recover !== undefined) {
      store = line.recover.store;
    } else if (line.code === 'store-damaged' && line.damaged !== undefined && resetOf(signed) !== undefined) {
      const kept = salvage(ctx, line.damaged.file);
      store = { ...emptyOpStore(), version: Math.max(line.floor, 0), highestSeen: line.floor, covered: kept.covered, resetsConsumed: kept.resetsConsumed };
      reset = { pending: readPendingReset(ctx), fileDigest: line.damaged.fileDigest };
    } else {
      throw refusal(line);
    }
    const applied = applyPolicyToStore(store, signed, {
      ...applyCtx,
      ...(resetOf(signed) !== undefined ? { reset: { ...(reset?.pending === undefined ? {} : { pending: reset.pending }), health: reset === undefined ? ({ state: 'ok' } as const) : ({ state: 'damaged', fileDigest: reset.fileDigest } as const) } } : {}),
    });
    if (!applied.ok) {
      throw new Error(`policy refused (${applied.reason}): ${applied.message}`);
    }
    // The core counts the retained ops of the store it was given: for a reset that store is the salvaged shell of the damaged file, so its own sentence would say 0.
    if (reset === undefined) {
      warnings.push(...applied.warnings);
    }
    if (applied.kind === 'already-installed') {
      return { abort: { kind: 'already-installed', body: signed.body, warnings: [] } };
    }
    if (reset !== undefined && line.kind === 'refused' && line.damaged !== undefined) {
      archived = archiveDamaged(ctx, line.damaged);
    }
    return { write: recordOf(applied.store, previous), result: { kind: 'installed', body: signed.body, warnings } };
  });
  if (result.status === 'aborted') {
    return { ...result.result, warnings };
  }
  if (!result.mirror.ok) {
    warnings.push(result.mirror.message);
  }
  if (archived !== undefined) {
    warnings.push(`this reset drops every retained restriction of this machine without reading them; the damaged store file was copied to ${archived} (kept, never deleted)`);
    try {
      ctx.fs.unlink(pendingResetFile(ctx));
    } catch {
      // The token is consumed inside the new generation: a leftover file is harmless (reset-stale).
    }
  }
  const settled = settleLegacy(ctx, actions);
  warnings.push(...settled.warnings);
  afterCommit(ctx, warnings);
  return { kind: 'installed', body: signed.body, gen: result.gen, warnings };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Op (entering store mode)

/** Reasons an op is held by this layer; the typed deferred reasons through the inbox are package 4. */
export type StoreDeferred = 'store-missing' | 'store-damaged' | 'store-rolled-back' | 'base-damaged' | 'store-io';

export interface StoreAdmission {
  status: AdmissionStatus;
  reason?: AdmissionReason | StoreDeferred;
  ack: boolean;
  message: string;
  warnings: string[];
  /** The generation this admission committed. */
  gen?: number;
  /** This op moved the target from the old layout to store mode. */
  entered: boolean;
}

/**
 * Admits one op through the store (what the inbox will call in package 4; nothing calls it yet). The first admitted op enters store mode: generation 1 holds the
 * current policy (verified), the old maxima and the op; then the old names are removed. A damaged old policy, a deleted store and an old copy below the mirror
 * refuse entering (`deferred`, nothing written): a base:null store is created only for a target that never had a policy.
 */
export function admitOpToStore(ctx: StoreCtx, signedOp: SignedPolicyOp): StoreAdmission {
  const warnings: string[] = [];
  let actions: LegacyAction[] = [];
  let entered = false;
  const held = (reason: StoreDeferred, message: string): { abort: StoreAdmission } => ({ abort: { status: 'deferred', reason, ack: false, message, warnings, entered: false } });
  const result = commitGeneration<StoreAdmission>(ctx.fs, ctx.env, { dir: ctx.dir, mirrorFile: mirrorFile(ctx), minGen: minGenOf(ctx) }, (current) => {
    const read = readMirrorSafe(ctx);
    const files = readLegacyFiles(ctx);
    const line = interpret(ctx, current, read, files);
    let store: OpStore;
    let previous: GenerationRecord | undefined;
    if (line.kind === 'store') {
      store = line.store;
      previous = line.record;
      actions = line.legacy.actions;
      warnings.push(...line.warnings.filter((w) => !line.legacy.actions.some((a) => a.warning !== undefined && w.startsWith(a.warning))));
    } else if (line.kind === 'old') {
      // Entering store mode.
      const mirror = read.mirror;
      const broken = files.filter((f) => f.signed === undefined);
      if (broken.length > 0) {
        return held('base-damaged', `${broken.map((f) => f.problem).join('; ')}: the restriction is held until the policy is reinstalled (machine policy install <file>, signed with machine admin sign-policy), it cannot be added to a policy that does not verify`);
      }
      const best = files.map((f) => f.signed as SignedPolicy).sort((a, b) => b.body.version - a.body.version)[0] ?? null;
      if (best === null && ((mirror?.version ?? 0) > 0 || (mirror?.gen ?? 0) > 0)) {
        return held('store-missing', line.notes[0] ?? `no policy file exists but this machine applied policy version ${mirror?.version}: sign one whole policy on version ${mirror?.version} first (machine admin allow ..., after machine admin policy refresh <machine>); the restriction is held, never applied to an empty policy`);
      }
      if (best !== null && best.body.version < (mirror?.version ?? 0)) {
        return held('store-rolled-back', `the policy on disk is version ${best.body.version} but this machine already applied version ${mirror?.version}: an older copy was restored: sign one whole policy on version ${mirror?.version} first (machine admin policy refresh <machine>); the restriction is held`);
      }
      const version = best?.body.version ?? 0;
      store = { ...emptyOpStore(), base: best, version, highestSeen: Math.max(version, mirror?.highestSeen ?? 0, mirror?.version ?? 0) };
      actions = files.map((file): LegacyAction => ({ file, action: 'remove', tag: `v${file.signed?.body.version ?? 0}` }));
      entered = true;
    } else {
      return held(line.code === 'store-io' ? 'store-io' : line.code, line.message);
    }
    const admission = admitOp(store, signedOp, { adminPublicKey: ctx.adminPublicKey, targetUuid: ctx.targetUuid, now: ctx.now, mode: 'admin', ...(ctx.caps === undefined ? {} : { caps: ctx.caps }) });
    const out: StoreAdmission = { status: admission.status, ...(admission.reason === undefined ? {} : { reason: admission.reason }), ack: admission.ack, message: admission.message, warnings: [...warnings, ...admission.warnings], entered: false };
    const adm = arr(previous?.admissions) as AdmissionRow[];
    const def = arr(previous?.deferred) as DeferredRow[];
    // Past admitOp the signature is verified, so the id is the admin's and may be recorded (a forged op is never a row).
    const id = signedOp.body.id;
    if (admission.status === 'admitted') {
      return { write: recordOf(admission.store, previous, { admissions: [...adm, { id, outcome: 'admitted', time: ctx.now }].slice(-ADMISSION_ROWS), deferred: def.filter((d) => d.id !== id) }), result: out };
    }
    // Rows exist only in store mode (a target in the old layout has no generation to hold them: the audit line is its record), and only once per outcome: a held op
    // looked at every round must not rewrite a generation every round.
    if (line.kind !== 'store') {
      return { abort: out };
    }
    if (admission.status === 'refused' && (admission.reason === 'expired' || admission.reason === 'fold-invalid')) {
      if (adm.some((r) => r.id === id && r.outcome === 'refused' && r.reason === admission.reason)) {
        return { abort: out };
      }
      return { write: recordOf(store, previous, { admissions: [...adm, { id, outcome: 'refused', reason: admission.reason, time: ctx.now }].slice(-ADMISSION_ROWS), deferred: def.filter((d) => d.id !== id) }), result: out };
    }
    if (admission.status === 'deferred' && admission.reason !== undefined) {
      const held = def.find((d) => d.id === id);
      if (held?.reason === admission.reason) {
        return { abort: out };
      }
      return { write: recordOf(store, previous, { deferred: [...def.filter((d) => d.id !== id), { id, reason: admission.reason, since: held?.since ?? ctx.now }].slice(-DEFERRED_ROWS) }), result: out };
    }
    return { abort: out };
  });
  if (result.status === 'aborted') {
    return { ...result.result, entered: false };
  }
  const out = { ...result.result, gen: result.gen, entered };
  if (!result.mirror.ok) {
    out.warnings.push(result.mirror.message);
  }
  const settled = settleLegacy(ctx, actions);
  out.warnings.push(...settled.warnings);
  afterCommit(ctx, out.warnings);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Reconcile

export interface ReconcileResult {
  committed: boolean;
  gen?: number;
  removed: string[];
  archived: string[];
  warnings: string[];
}

/**
 * Takes in what an older build installed under the old names while this target was in store mode: a newer base is committed as a new generation (ops unchanged),
 * then every old-name file is removed (adopted or identical) or archived (different, older or damaged). Every writer calls it first and the daemon at start; the
 * loader itself writes nothing.
 */
export function reconcileStore(ctx: StoreCtx): ReconcileResult {
  const none: ReconcileResult = { committed: false, removed: [], archived: [], warnings: [] };
  const first = readStoreLine(ctx);
  if (first.kind !== 'store' || !first.legacy.reconcile) {
    return none;
  }
  let actions = first.legacy.actions;
  const warnings: string[] = [];
  let gen: number | undefined;
  if (first.legacy.newer) {
    const result = commitGeneration<null>(ctx.fs, ctx.env, { dir: ctx.dir, mirrorFile: mirrorFile(ctx), minGen: minGenOf(ctx) }, (current) => {
      const line = interpret(ctx, current, readMirrorSafe(ctx), readLegacyFiles(ctx));
      if (line.kind !== 'store' || !line.legacy.newer) {
        return { abort: null };
      }
      actions = line.legacy.actions;
      return { write: recordOf(line.store, line.record), result: null };
    });
    if (result.status === 'committed') {
      gen = result.gen;
      if (!result.mirror.ok) {
        warnings.push(result.mirror.message);
      }
    }
  }
  const settled = settleLegacy(ctx, actions);
  warnings.push(...settled.warnings);
  if (gen !== undefined) {
    afterCommit(ctx, warnings);
  }
  return { committed: gen !== undefined, ...(gen === undefined ? {} : { gen }), removed: settled.removed, archived: settled.archived, warnings };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Reset token

export type ResetToken = { state: 'issued'; token: string; fileDigest: string; resetBase: number; file: string } | { state: 'not-needed'; message: string };

/**
 * The token of a signed reset (2.3): bound to the digest of the damaged file and to the floor `max(mirror.version, mirror.highestSeen)`, kept in
 * `policy-store.reset.json`. A second call on a newly damaged file replaces it. A store that verifies clean needs none (nothing is written).
 */
export function issueResetToken(ctx: StoreCtx): ResetToken {
  const line = readStoreLine(ctx);
  if (line.kind !== 'refused' || line.code !== 'store-damaged' || line.damaged === undefined) {
    return { state: 'not-needed', message: 'the policy store of this machine verifies clean (or has no generation file): there is nothing to reset' };
  }
  const token = newOpId();
  const value = { v: 1, token, fileDigest: line.damaged.fileDigest, resetBase: line.floor };
  try {
    ctx.fs.writeFileAtomic(pendingResetFile(ctx), `${JSON.stringify(value, null, 2)}\n`);
  } catch (e) {
    throw new Error(`${pendingResetFile(ctx)} cannot be written (${messageOf(e)}): check the folder permissions, then ask for the token again`);
  }
  return { state: 'issued', token, fileDigest: line.damaged.fileDigest, resetBase: line.floor, file: pendingResetFile(ctx) };
}

export { StoreError };

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Real file system and printing

/** The store context of THIS machine on the real file system (admin line: the pinned admin key and this machine's uuid). */
export function nodeStoreCtx(configDir: string, now: number, known: { targetUuid?: string; adminPublicKey?: string } = {}): StoreCtx {
  const targetUuid = known.targetUuid ?? readMachine(configDir).uuid;
  return { fs: createNodeStoreFs(), env: createNodeStoreEnv(), dir: configDir, adminPublicKey: known.adminPublicKey ?? readAdminPin(configDir).adminPublicKey, targetUuid, now };
}

/**
 * True when this directory is, or was, in store mode: a generation file exists, or the mirror remembers a generation (a deleted store). Cheap and needs no identity or
 * pin, so a reader that must keep working on a bare directory (the policy-read view of an old-layout target) asks it before building a context.
 */
export function storeInvolved(configDir: string): boolean {
  if (storeGenerationNames(configDir).length > 0) {
    return true;
  }
  try {
    return (readMirror(createNodeStoreFs(), join(configDir, NAMES.state))?.gen ?? 0) > 0;
  } catch {
    // A corrupt mirror is reported by the readers that need it (install, the old layout's own check): this question only decides which layout to read.
    return false;
  }
}

export { problemLine } from './problemLine.js';

/**
 * Daemon start (2.5): takes in an old-name base that an older build installed while this target was in store mode. Only a target that holds a store is touched.
 * What it does is logged; a failure is logged as `[fail]` and never thrown (the loader refuses loudly right after, with the cause).
 */
export function reconcileAtStart(configDir: string, nowSeconds: number, log: (line: string) => void): void {
  if (storeGenerationNames(configDir).length === 0) {
    return;
  }
  try {
    const r = reconcileStore(nodeStoreCtx(configDir, nowSeconds));
    if (r.committed) {
      log(`policy store: reconcile committed generation ${r.gen} (an older build had installed a newer policy under the old name)`);
    }
    for (const file of r.removed) log(`policy store: reconcile removed ${file} (taken in by the store)`);
    for (const file of r.archived) log(`policy store: reconcile archived a file as ${file} (never deleted)`);
    for (const warning of r.warnings) log(`[warn] policy store: ${warning}`);
  } catch (e) {
    log(`[fail] policy store: reconcile at start failed: ${messageOf(e)}`);
  }
}
