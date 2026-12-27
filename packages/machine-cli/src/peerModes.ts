import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KnownTargetMode, PolicyMode } from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';

// MACH-168 (b): the allow list mode a peer REPORTED in an answer of `requests-list` (`machine requests <machine>`, `admin allow-set`), remembered on this machine so that the commands
// that sign a policy for that peer can refuse a peer in mode local BEFORE the passphrase. It is a claim of an authenticated peer, DISPLAY data (T-83): nothing authorizes from it, the
// target still refuses a wrong-mode policy by itself. The signed address record v2 (policy-mode-exposure.md R2) will replace it with a verified source.

const SOURCE = 'machine requests';

export const peerModesFile = (configDir: string): string => join(configDir, 'peer-modes.json');

type Stored = { v: 1; peers: Record<string, { mode: PolicyMode; seenAt: number }> };

function load(configDir: string): { data: Stored; problem?: string } {
  const file = peerModesFile(configDir);
  if (!existsSync(file)) {
    return { data: { v: 1, peers: {} } };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Stored;
    if (parsed.v !== 1 || typeof parsed.peers !== 'object' || parsed.peers === null || Array.isArray(parsed.peers)) {
      throw new Error('not a peer modes file');
    }
    return { data: parsed };
  } catch (e) {
    return { data: { v: 1, peers: {} }, problem: `${file} cannot be read (${(e as Error).message}): the modes of the peers are unknown until it is rewritten; delete it, \`machine requests <machine>\` records the mode again` };
  }
}

/** What a peer reported last, or `known: undefined`; `problem` when the file is damaged (said by the caller, never silent). */
export function readPeerMode(configDir: string, uuid: string): { known: KnownTargetMode | undefined; problem?: string } {
  const { data, problem } = load(configDir);
  const entry = Object.hasOwn(data.peers, uuid) ? data.peers[uuid] : undefined;
  const known = entry !== undefined && (entry.mode === 'admin' || entry.mode === 'local') && Number.isFinite(entry.seenAt) ? { mode: entry.mode, seenAt: entry.seenAt, source: SOURCE } : undefined;
  return { known, ...(problem !== undefined ? { problem } : {}) };
}

/** Remembers the mode a peer reported (replaces the previous one). A damaged file is replaced: the record is only a memory of the last answers. */
export function recordPeerMode(configDir: string, uuid: string, mode: PolicyMode, now: number): void {
  const { data } = load(configDir);
  data.peers[uuid] = { mode, seenAt: now };
  writeFileAtomic(peerModesFile(configDir), `${JSON.stringify(data, null, 2)}\n`, 0o600);
}
