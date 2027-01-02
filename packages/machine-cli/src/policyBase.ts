import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { verifyFetchedBase, type PolicyEntry, type SignedPolicy } from '@wadeck-app/machine-core';
import { renameWithRetry } from './fsutil.js';
import { recordPeerMode } from './peerModes.js';
import type { ReadPolicyResult } from './policyReadRemote.js';
import { pendingNotice, policiesDir, policyPendingFile, policyRecordFile, readPendingPolicy, readPolicyRecord, recordInstalled, takeRecordNotices } from './policyRecord.js';

// The base of an edit for ANOTHER machine: the policy that machine enforces NOW, read from it and verified (policy-read-from-target.md, sections 2 and 3), never
// "the last policy signed here". ONE function for every front-end (CLI flows, `policy refresh`, the page): it takes the read as an injected function, so it holds no
// connection and no key. A verified document replaces the cache atomically; whatever it replaces and is not a verified copy is moved aside (`*.archived-*.json`), never deleted.

export interface FetchBaseInput {
  target: { uuid: string; name: string };
  /** The pinned admin public key of THIS machine. */
  adminPublicKey: string;
  /** Epoch seconds. */
  now: number;
  /** Does the exchange with the target (the admin key is already unlocked by the caller). */
  read: () => Promise<ReadPolicyResult>;
}

export type CacheChange = 'none' | 'created' | 'replaced' | 'kept';

export type FetchedBaseOutcome =
  | {
      ok: true;
      /** `mode` of the target is always `admin` here: a target in mode local fails with `mode-local`. */
      version: number;
      highestSeen: number;
      /** The policy to build on; undefined = the target has none yet (version 0, empty). */
      base: SignedPolicy | undefined;
      /** MACH-382: the default entries of `base` a whole policy cannot remove, as the target says. Undefined: it did not say (older build, unreadable write store). */
      kept: PolicyEntry[] | undefined;
      cache: {
        /** Version of the verified copy held here before the read (undefined: none). */
        before: number | undefined;
        /** `kept`: the target reports an OLDER version than the copy held here, the copy stays as the floor. */
        change: CacheChange;
        /** Files moved aside, not deleted. */
        archived: string[];
      };
      /** A policy signed here and still pending when the read happened: covered by the target (`installed`: the very same document) or `superseded`. */
      pending?: { version: number; outcome: 'installed' | 'superseded' };
      warnings: string[];
    }
  | { ok: false; reason: string; cause: string; fix: string; message: string };

const failed = (reason: string, cause: string, fix: string): FetchedBaseOutcome => ({ ok: false, reason, cause, fix, message: `${cause}: ${fix}` });

function archive(configDir: string, uuid: string, file: string, tag: string): string {
  const base = join(policiesDir(configDir), `${uuid}.archived-${tag}`);
  let target = `${base}.json`;
  for (let n = 2; existsSync(target); n++) target = `${base}-${n}.json`;
  renameWithRetry(file, target);
  return target;
}

export async function fetchVerifiedBase(configDir: string, input: FetchBaseInput): Promise<FetchedBaseOutcome> {
  const { target, adminPublicKey, now } = input;
  const warnings: string[] = [];
  const archived: string[] = [];

  const read = await input.read();
  if (!read.ok) {
    return failed(read.reason, `could not read the policy of ${target.name} (${read.reason})`, read.message);
  }
  const { answer } = read;
  // The mode a target reports is remembered, so that the commands that sign for it can refuse a machine in mode local before the passphrase.
  try {
    recordPeerMode(configDir, target.uuid, answer.mode, now);
  } catch (e) {
    warnings.push(`[warn] the mode of ${target.name} (${answer.mode}) could not be remembered: ${(e as Error).message}`);
  }

  // The copy held here: a damaged one is a warning and ignored (the read does not need it), never advice to delete it by hand.
  let cache: SignedPolicy | undefined;
  let damaged: string | undefined;
  try {
    cache = readPolicyRecord(configDir, target.uuid, adminPublicKey);
  } catch (e) {
    damaged = (e as Error).message;
    warnings.push(`[warn] the copy of the policy of ${target.name} held here is unusable and was ignored (it is moved aside, not deleted, when the read one replaces it): ${damaged}`);
  }
  // A record written by the old code and never confirmed was moved aside by the read above: the sentence about "building on version 0" is obsolete after a read.
  for (const notice of takeRecordNotices()) warnings.push(notice.split(' This machine now builds')[0] as string);

  let pending: SignedPolicy | undefined;
  try {
    pending = readPendingPolicy(configDir, target.uuid, adminPublicKey);
  } catch (e) {
    warnings.push(`[warn] ${(e as Error).message}`);
  }

  const verified = verifyFetchedBase(answer, { adminPublicKey, targetUuid: target.uuid, targetName: target.name, now, ...(cache === undefined ? {} : { cache: { version: cache.body.version } }) });
  if (!verified.ok) {
    return failed(verified.reason, verified.cause, verified.fix);
  }
  warnings.push(...verified.warnings.map((w) => `[warn] ${w}`));

  const { base } = verified;
  let change: CacheChange = 'none';
  let pendingOutcome: { version: number; outcome: 'installed' | 'superseded' } | undefined;
  if (base === undefined) {
    if (cache !== undefined) {
      change = 'kept';
    }
  } else {
    const known = cache?.body.version;
    if (known !== undefined && base.body.version < known) {
      change = 'kept';
    } else {
      const same = cache !== undefined && cache.signature === base.signature;
      const covered = pending !== undefined && base.body.version >= pending.body.version;
      if (pending !== undefined && covered) {
        pendingOutcome = { version: pending.body.version, outcome: pending.signature === base.signature ? 'installed' : 'superseded' };
      }
      if (!same || covered) {
        if (damaged !== undefined) {
          archived.push(archive(configDir, target.uuid, policyRecordFile(configDir, target.uuid), 'damaged'));
        }
        // Same version, other document: both are kept (the older one is moved aside).
        else if (cache !== undefined && !same && cache.body.version === base.body.version) {
          archived.push(archive(configDir, target.uuid, policyRecordFile(configDir, target.uuid), `v${cache.body.version}`));
        }
        // A pending document that is not the one the target holds is obsolete (it would be refused stale-base): kept aside, not deleted.
        if (pending !== undefined && covered && pendingOutcome?.outcome === 'superseded') {
          archived.push(archive(configDir, target.uuid, policyPendingFile(configDir, target.uuid), `v${pending.body.version}`));
        }
        recordInstalled(configDir, base);
        if (!same) {
          change = cache === undefined ? 'created' : 'replaced';
        }
      }
    }
  }
  return {
    ok: true,
    version: verified.version,
    highestSeen: verified.highestSeen,
    base,
    kept: base === undefined ? [] : answer.keptByWrites?.map((at) => base.body.defaults[at] as PolicyEntry),
    cache: { before: cache?.body.version, change, archived },
    ...(pendingOutcome === undefined ? {} : { pending: pendingOutcome }),
    warnings,
  };
}

/** The last verified copy held here, for the explicit choice "sign on the last verified copy without reading X": a damaged copy is not a base (said in `notes`, never silent). */
export function copyOfTarget(configDir: string, target: { uuid: string; name: string }, adminPublicKey: string): { copy: SignedPolicy | undefined; notes: string[] } {
  const notes: string[] = [];
  let copy: SignedPolicy | undefined;
  try {
    copy = readPolicyRecord(configDir, target.uuid, adminPublicKey);
  } catch (e) {
    notes.push(`[warn] ${(e as Error).message}`);
  }
  notes.unshift(...takeRecordNotices());
  const pending = pendingNotice(configDir, target.uuid, target.name, adminPublicKey, copy);
  if (pending !== undefined) {
    notes.push(pending);
  }
  return { copy, notes };
}
