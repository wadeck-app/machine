import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './fsutil.js';

// <configDir>/carry-contact.json: when this machine last reached each trusted peer (epoch ms). It answers ONE question at the next start (carriers.md Q3): "was a
// known peer reachable last time?", which decides whether runs wait up to 5 s for the first carrier round. Public, local, bounded; a damaged file is a warning
// and means "no barrier", never a stop.

export const carryContactFile = (configDir: string): string => join(configDir, 'carry-contact.json');
const MAX_PEERS = 64;

export interface CarryContact {
  reached: Record<string, number>;
}

export function readCarryContact(configDir: string, warn: (line: string) => void): CarryContact {
  const file = carryContactFile(configDir);
  if (!existsSync(file)) {
    return { reached: {} };
  }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { v?: unknown; reached?: unknown };
    const reached = raw.reached;
    if (raw.v !== 1 || typeof reached !== 'object' || reached === null || Array.isArray(reached) || !Object.values(reached).every((n) => typeof n === 'number')) {
      throw new Error('unexpected shape');
    }
    return { reached: { ...(reached as Record<string, number>) } };
  } catch (e) {
    warn(`[warn] carry: ${file} cannot be used (${(e as Error).message}): runs are not delayed at start until it is written again; delete it to silence this`);
    return { reached: {} };
  }
}

/** Remembers that `uuid` answered at `atMs`. A failed write is a warning, never an error. */
export function recordCarryContact(configDir: string, current: CarryContact, uuid: string, atMs: number, warn: (line: string) => void): void {
  current.reached[uuid] = atMs;
  const entries = Object.entries(current.reached).sort((a, b) => b[1] - a[1]).slice(0, MAX_PEERS);
  current.reached = Object.fromEntries(entries);
  try {
    writeFileAtomic(carryContactFile(configDir), `${JSON.stringify({ v: 1, reached: current.reached })}\n`, 0o644);
  } catch (e) {
    warn(`[warn] carry: cannot write ${carryContactFile(configDir)} (${(e as Error).message}): the next start will not wait for the first carrier round; check the permissions of ${configDir}`);
  }
}
