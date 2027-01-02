import { existsSync, readFileSync } from 'node:fs';
import { POLICY_OP_LEVEL, assertPolicyBody, retainedOps, type PolicyReadData, type SignedPolicy } from '@wadeck-app/machine-core';
import { readAdminPin } from './admin.js';
import { keptByWrites } from './heldByWrites.js';
import { activePolicyState } from './network.js';
import { opsStoreStateOf } from './opStatusView.js';
import type { PolicyReadDeps, PolicyReadOpsSource } from './peerService.js';
import { policyFiles } from './policyMode.js';
import { issueResetToken, nodeStoreCtx, readStoreLine, storeInvolved } from './policyStore.js';

// What the daemon answers to a `policy-read` (policy-read-from-target.md): the policy line in force, read from the files the daemon itself enforces.
// The signature is not checked here (the daemon verified it at install); the ADMIN verifies the document again (`verifyFetchedBase`).

const REINSTALL = 'reinstall the current policy with `machine policy install <file>` (sign one with `machine admin sign-policy` on the admin machine)';

/** Mode, counters and, for the admin line, the signed policy in force. Throws, naming the file and the fix, when the store contradicts itself. */
export function readPolicyForRead(configDir: string): Omit<PolicyReadData, 'id' | 'now'> {
  const { mode, version, highestSeen } = activePolicyState(configDir);
  // The owner's list stays the owner's (less disclosure), and the admin cannot adopt a document signed by a local key.
  if (mode === 'local') {
    return { mode, version, highestSeen };
  }
  // A target in store mode answers from the store: the effective base (the retained restrictions travel in the v 2 read, `readPolicyOpsSource`), the floor
  // max(store, mirror). A damaged, rolled-back or deleted store is the loader's error, with its fix: never a silent version 0.
  const line = storeInvolved(configDir) ? readStoreLine(nodeStoreCtx(configDir, Math.floor(Date.now() / 1000))) : undefined;
  if (line?.kind === 'refused') {
    throw new Error(`policy store ${line.code}: ${line.message}`);
  }
  if (line?.kind === 'store') {
    return { mode, version: line.store.version, highestSeen: line.floor, ...(line.store.base === null ? {} : { document: line.store.base }) };
  }
  if (version === 0) {
    return { mode, version, highestSeen };
  }
  const files = policyFiles(configDir, 'admin');
  const found: Array<{ file: string; signed: SignedPolicy }> = [];
  for (const file of [files.denyPolicy, files.policy]) {
    if (!existsSync(file)) {
      continue;
    }
    try {
      const signed = JSON.parse(readFileSync(file, 'utf8')) as SignedPolicy;
      assertPolicyBody(signed.body);
      found.push({ file, signed });
    } catch (e) {
      throw new Error(`${file} is not a valid policy (${(e as Error).message}): ${REINSTALL}`);
    }
  }
  const current = found.sort((x, y) => y.signed.body.version - x.signed.body.version)[0];
  if (current === undefined) {
    throw new Error(`policy-state.json says version ${version} is applied but there is no policy file (${files.policy}): ${REINSTALL}`);
  }
  if (current.signed.body.version !== version) {
    throw new Error(`${current.file} is version ${current.signed.body.version} but policy-state.json says ${version}: ${REINSTALL}`);
  }
  return { mode, version, highestSeen, document: current.signed };
}

/**
 * What a v 2 `policy-read` reads (policy-deltas-candidate.md 2.3, 3.2): the policy line plus, for a store, the retained signed ops and the generation they come from,
 * ONE loader pass so that the document and the ops are of the same generation. A store that cannot be used is answered, not thrown: cause, floor and fix, and for a
 * damaged one the reset token (written to `policy-store.reset.json`, replacing a pending one: decision 34). Local mode: the plain line.
 */
export function readPolicyOpsSource(configDir: string): PolicyReadOpsSource {
  const { mode, version, highestSeen } = activePolicyState(configDir);
  if (mode === 'local') {
    return { kind: 'plain', line: { mode, version, highestSeen } };
  }
  const line = storeInvolved(configDir) ? readStoreLine(nodeStoreCtx(configDir, Math.floor(Date.now() / 1000))) : undefined;
  if (line?.kind === 'refused') {
    const state = opsStoreStateOf(line);
    if (state === 'ok' || state === 'old-layout') {
      throw new Error(`policy store ${line.code}: unexpected state`);
    }
    const token = line.code === 'store-damaged' ? issueResetToken(nodeStoreCtx(configDir, Math.floor(Date.now() / 1000))) : undefined;
    const reset = token?.state === 'issued' ? { token: token.token, fileDigest: token.fileDigest, resetBase: token.resetBase } : undefined;
    return { kind: 'unusable', state, opsLevel: POLICY_OP_LEVEL, floor: line.floor, message: line.message, ...(reset === undefined ? {} : { reset }) };
  }
  if (line?.kind === 'store') {
    return {
      kind: 'page',
      line: { mode, version: line.store.version, highestSeen: line.floor, ...(line.store.base === null ? {} : { document: line.store.base }) },
      ops: { state: 'ok', opsLevel: POLICY_OP_LEVEL, gen: line.gen, retained: retainedOps(line.store) },
    };
  }
  // Old layout: today's files, today's checks; no generation holds an op.
  return { kind: 'page', line: readPolicyForRead(configDir), ops: { state: 'old-layout', opsLevel: POLICY_OP_LEVEL, gen: 0, retained: [] } };
}

export function makePolicyReadDeps(configDir: string, log: (line: string) => void): PolicyReadDeps {
  return {
    adminPublicKey: () => {
      try {
        return readAdminPin(configDir).adminPublicKey;
      } catch (e) {
        // Nobody may read the policy of a machine that does not know its admin: said in the daemon log, answered as `no-admin`.
        log(`policy-read: ${(e as Error).message}`);
        return undefined;
      }
    },
    read: () => readPolicyForRead(configDir),
    readOps: () => readPolicyOpsSource(configDir),
    keptByWrites: (body) => {
      try {
        return keptByWrites(configDir, body, Math.floor(Date.now() / 1000));
      } catch (e) {
        // The read itself still answers; the admin machine is not told and says so to the person.
        log(`policy-read: the entries kept by allows signed without a read cannot be told: ${(e as Error).message}`);
        return undefined;
      }
    },
  };
}
