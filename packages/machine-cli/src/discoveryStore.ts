import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { destinationProblem, type DiscoveryMode } from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';

// <configDir>/discovery.json: the owner's choice (auto, on, off), LOCAL and unsigned like hold-limits.json: never read from a peer, a request or a
// policy (T-64 pattern). <configDir>/discovered.json: address hints heard on the LAN (uuid, host, port, seenAt), no secret, 0600, a CACHE for the
// processes that have no daemon of their own (`machine run`): it never replaces a signed record and every line is re-checked when read.

export const discoveryFile = (configDir: string): string => join(configDir, 'discovery.json');
export const discoveredFile = (configDir: string): string => join(configDir, 'discovered.json');

const HINT_LIFE_MS = 10 * 60_000;
const HINTS_PER_PEER = 4;

export function readDiscoveryMode(configDir: string): DiscoveryMode {
  const file = discoveryFile(configDir);
  if (!existsSync(file)) {
    return 'auto';
  }
  const fix = `run \`machine discovery enable\` or \`machine discovery disable\` to write it again, or delete the file to go back to auto`;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} cannot be used (${(e as Error).name === 'SyntaxError' ? 'not valid JSON' : (e as Error).message}): ${fix}`);
  }
  const record = raw as { v?: unknown; mode?: unknown } | null;
  if (record === null || typeof record !== 'object' || record.v !== 1) {
    throw new Error(`${file} cannot be used (unsupported version ${JSON.stringify((record as { v?: unknown } | null)?.v)}): ${fix}`);
  }
  if (record.mode !== 'auto' && record.mode !== 'on' && record.mode !== 'off') {
    throw new Error(`${file} cannot be used (mode must be auto, on or off, got ${JSON.stringify(record.mode)}): ${fix}`);
  }
  return record.mode;
}

export function writeDiscoveryMode(configDir: string, mode: DiscoveryMode): void {
  writeFileAtomic(discoveryFile(configDir), `${JSON.stringify({ v: 1, mode }, null, 2)}\n`, 0o600);
}

export interface StoredHint {
  uuid: string;
  host: string;
  port: number;
  seenAt: number;
}

export function writeDiscovered(configDir: string, hints: StoredHint[]): void {
  const perPeer = new Map<string, number>();
  const kept = [...hints]
    .sort((a, b) => b.seenAt - a.seenAt)
    .filter((h) => {
      const n = (perPeer.get(h.uuid) ?? 0) + 1;
      perPeer.set(h.uuid, n);
      return n <= HINTS_PER_PEER;
    });
  writeFileAtomic(discoveredFile(configDir), `${JSON.stringify({ v: 1, hints: kept }, null, 2)}\n`, 0o600);
}

/** Never throws: a cache that cannot be read costs nothing but a `problem` the caller prints. Every hint is re-checked here (T-33 destination rules, 10 minutes, 4 per peer). */
export function readDiscovered(configDir: string, nowMs: number): { hints: StoredHint[]; problems: string[] } {
  const file = discoveredFile(configDir);
  if (!existsSync(file)) {
    return { hints: [], problems: [] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return { hints: [], problems: [`${file} is not usable (${(e as Error).message}): delete it, the daemon writes it again`] };
  }
  const list = (raw as { v?: unknown; hints?: unknown } | null)?.hints;
  if ((raw as { v?: unknown } | null)?.v !== 1 || !Array.isArray(list)) {
    return { hints: [], problems: [`${file} has an unexpected shape: delete it, the daemon writes it again`] };
  }
  const problems: string[] = [];
  const hints: StoredHint[] = [];
  const perPeer = new Map<string, number>();
  for (const item of list as Array<Partial<StoredHint>>) {
    if (typeof item?.uuid !== 'string' || typeof item.host !== 'string' || typeof item.port !== 'number' || typeof item.seenAt !== 'number') {
      problems.push(`${file}: an entry is malformed and was ignored`);
      continue;
    }
    const why = destinationProblem(item.host);
    if (why !== undefined) {
      problems.push(`${file}: ignored ${item.host}: ${why}`);
      continue;
    }
    if (nowMs - item.seenAt > HINT_LIFE_MS) {
      continue;
    }
    const n = (perPeer.get(item.uuid) ?? 0) + 1;
    perPeer.set(item.uuid, n);
    if (n > HINTS_PER_PEER) {
      continue;
    }
    hints.push({ uuid: item.uuid, host: item.host, port: item.port, seenAt: item.seenAt });
  }
  return { hints, problems };
}
