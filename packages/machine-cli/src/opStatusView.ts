import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { retainedOps, type OpState, type OpStatusView, type OpsStoreState } from '@wadeck-app/machine-core';
import { readAdminPin } from './admin.js';
import { readMachine } from './identity.js';
import { writeAdmitCtx } from './policyWrites.js';
import { WRITE_OPS_STATUS_NAME, writeOpStates } from './writeAdmit.js';
import type { OpStatusDeps } from './peerService.js';
import { nodeStoreCtx, readStoreLine, storeInvolved, type StoreLine, type StoreRefusalCode } from './policyStore.js';

// What this machine answers to an `op-status` (policy-deltas-candidate.md 3.2, 12 decisions 46 and 50): the status of the restriction ops, from the status rows of the
// newest generation. It reads and writes nothing else. A target that never admitted an op has no generation to hold a row (old layout), and a store that cannot be
// loaded cannot hold one either: both say so (`store`) and every id is `unknown`.

const STATE_OF_REFUSAL: Record<StoreRefusalCode, OpsStoreState> = {
  'store-damaged': 'damaged',
  'store-missing': 'missing',
  'store-rolled-back': 'rolled-back',
  'store-io': 'io',
};

/** The store state a loader verdict stands for (shared with the restrictions read of `policy-read`). */
export function opsStoreStateOf(line: StoreLine): OpsStoreState {
  if (line.kind === 'old') {
    return 'old-layout';
  }
  if (line.kind === 'refused') {
    return STATE_OF_REFUSAL[line.code];
  }
  return 'ok';
}

const rowsOf = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null && !Array.isArray(r)) : []);

/** The status of the format 2 ops (allow writes): from their own rows and the write store, independent of the restriction store. Absent when this machine never took one. */
function writeRows(configDir: string): OpStatusView['writes'] {
  if (!existsSync(join(configDir, WRITE_OPS_STATUS_NAME))) {
    return undefined;
  }
  const now = Math.floor(Date.now() / 1000);
  const states = writeOpStates(writeAdmitCtx(configDir, { adminPublicKey: readAdminPin(configDir).adminPublicKey, selfUuid: readMachine(configDir).uuid, now }));
  return [...states].map(([id, state]) => ({ id, state: state as OpState }));
}

export function readOpStatusView(configDir: string): OpStatusView {
  const writes = writeRows(configDir);
  const view = readRestrictionView(configDir);
  return writes === undefined ? view : { ...view, writes };
}

function readRestrictionView(configDir: string): OpStatusView {
  // Nothing was ever stored here: answers without an admin key or an identity, as a bare directory must keep working.
  if (!storeInvolved(configDir)) {
    return { store: 'old-layout', retained: [], covered: [], admissions: [], deferred: [] };
  }
  const line = readStoreLine(nodeStoreCtx(configDir, Math.floor(Date.now() / 1000)));
  const store = opsStoreStateOf(line);
  if (line.kind !== 'store') {
    return { store, retained: [], covered: [], admissions: [], deferred: [] };
  }
  return {
    store,
    retained: retainedOps(line.store).map((o) => o.body.id),
    covered: line.store.covered.map((c) => c.id),
    admissions: rowsOf(line.record.admissions)
      .filter((r) => typeof r['id'] === 'string' && (r['outcome'] === 'admitted' || r['outcome'] === 'refused'))
      .map((r) => ({ id: r['id'] as string, outcome: r['outcome'] as 'admitted' | 'refused', ...(typeof r['reason'] === 'string' ? { reason: r['reason'] } : {}) })),
    deferred: rowsOf(line.record.deferred)
      .filter((r) => typeof r['id'] === 'string' && typeof r['reason'] === 'string')
      .map((r) => ({ id: r['id'] as string, reason: r['reason'] as string })),
  };
}

export function makeOpStatusDeps(configDir: string): OpStatusDeps {
  return { read: () => readOpStatusView(configDir) };
}
