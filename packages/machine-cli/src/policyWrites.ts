import { composePolicy, denyText, entryExpansion, entryText, tryKeyId, type FoldWrite, type PolicyBody, type PolicyEntry,type SignedPolicyOp } from '@wadeck-app/machine-core';
import { createNodeStoreEnv, createNodeStoreFs } from './storeFs.js';
import { readWriteOps, type WriteAdmitCtx } from './writeAdmit.js';

// Where the convergent writes meet the policy a machine enforces (MACH-239 step 2). The definition of the effective list is machine-core `composePolicy`
// (effectiveWrites.ts, header comment): base whole policy, then the retained format 1 restrictions, then the winning writes. This file only reads the write store
// (every write re-verified against the pinned admin key), calls it, and says why when it cannot: a store that cannot be verified applies NO policy (hard rule 4),
// never the base alone.

/** What the loader knows of the first two layers, before any write. */
export interface PolicyLayers {
  /** The base policy (the last whole policy), null when there is none. */
  base: PolicyBody | null;
  /** The retained format 1 restriction ops. */
  retained: SignedPolicyOp[];
  /** The base with the retained restrictions folded: what was enforced before writes existed. Undefined: no policy (nothing installed, or a refusal said in `problems`). */
  restricted: PolicyBody | undefined;
  /** A layer is unusable (damaged files, a refused store): no write may make a policy out of it. The cause is in the problems. */
  blocked: boolean;
}

export interface WriteWho {
  adminPublicKey: string;
  selfUuid: string;
  /** Epoch seconds. */
  now: number;
}

export const writeAdmitCtx = (configDir: string, who: WriteWho): WriteAdmitCtx => ({
  fs: createNodeStoreFs(),
  env: createNodeStoreEnv(),
  dir: configDir,
  adminPublicKey: who.adminPublicKey,
  targetUuid: who.selfUuid,
  now: who.now,
});

/** The effective policy: the layers with the winning writes on top. Without any write this is `layers.restricted`, untouched. Problems are appended (`[fail] ` = no policy). */
export function applyConvergentWrites(configDir: string, layers: PolicyLayers, who: WriteWho, problems: string[]): PolicyBody | undefined {
  if (layers.blocked) {
    return layers.restricted;
  }
  const line = readWriteOps(writeAdmitCtx(configDir, who));
  if (line.kind === 'refused') {
    problems.push(`[fail] ${line.message}`);
    return undefined;
  }
  problems.push(...line.warnings);
  if (line.state.writes.length === 0) {
    return layers.restricted;
  }
  const composed = composePolicy(layers.base, layers.retained, line.state.writes.map((w) => w.write), { target: who.selfUuid, adminKeyId: layers.base?.adminKeyId ?? (tryKeyId(who.adminPublicKey) as string), now: who.now });
  if (!composed.ok) {
    problems.push(`[fail] the allow writes cannot be applied to the policy (${composed.reason}: ${composed.message}): no policy is in force and every command is refused; ask the admin to remove what is not needed, or sign a whole policy that replaces the entries concerned`);
    return undefined;
  }
  return composed.body;
}

/**
 * MACH-381: the entries of `removed` that the default list would STILL hold once `next` (a whole policy about to be signed for THIS machine) is installed, because a
 * retained allow write is applied on top of it. A store or a composition that cannot be read throws: a removal is never reported done on a guess.
 */
export function entriesKeptByWrites(configDir: string, layers: PolicyLayers, who: WriteWho, next: PolicyBody, removed: readonly PolicyEntry[]): PolicyEntry[] {
  const line = readWriteOps(writeAdmitCtx(configDir, who));
  if (line.kind === 'refused') {
    throw new Error(`${line.message}. Nothing was signed`);
  }
  if (line.state.writes.length === 0) {
    return [];
  }
  const composed = composePolicy(next, layers.retained, line.state.writes.map((w) => w.write), { target: who.selfUuid, adminKeyId: next.adminKeyId, now: who.now });
  if (!composed.ok) {
    throw new Error(`the allow writes of this machine cannot be applied on the new policy (${composed.reason}: ${composed.message}). Nothing was signed`);
  }
  return removed.filter((r) => composed.body.defaults.some((e) => e.shell === r.shell && (entryText(e) === entryText(r) || entryExpansion(e, next.aliases ?? [])?.text === entryExpansion(r, next.aliases ?? [])?.text)));
}

/** The check of an admission: would these winning writes still give a policy? (a problem defers the op, nothing is written). */
export function composeCheck(layers: PolicyLayers, who: WriteWho): (writes: readonly FoldWrite[]) => { reason: 'deny-list-full' | 'fold-invalid'; message: string } | undefined {
  return (writes) => {
    const composed = composePolicy(layers.base, layers.retained, writes, { target: who.selfUuid, adminKeyId: layers.base?.adminKeyId ?? (tryKeyId(who.adminPublicKey) as string), now: who.now });
    return composed.ok ? undefined : { reason: composed.reason, message: `${composed.message}: the op stays queued and is looked at again at every round` };
  };
}

/** True when the base policy still lists the key (a remove of it must then outlive the retention, spec 6). */
export function baseHolds(base: PolicyBody | null, key: string): boolean {
  if (base === null) {
    return false;
  }
  const [list, shell, text] = key.split('\u0000') as [string, string, string];
  if (list === 'deny') {
    return (base.deny ?? []).some((d) => d.shell === shell && (denyText(d) === text || entryExpansion(d, base.aliases ?? [])?.text === text));
  }
  const entries = list === 'defaults' ? base.defaults : (base.peers[list.slice('peers.'.length)] ?? []);
  return entries.some((e) => e.shell === shell && (entryText(e) === text || entryExpansion(e, base.aliases ?? [])?.text === text));
}
