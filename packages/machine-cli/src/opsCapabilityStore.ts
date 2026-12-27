import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyOpsCapability, parseOpsCapability, queryOpsCapability, queryWritesCapability, recordOpsCapability, type OpsCapabilityQuery, type OpsCapabilityRecord, type OpsCapabilitySource } from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';

// The capability record of THIS machine about its targets (machine-core opsCapability.ts, policy-deltas-candidate.md section 7): one small file, no secret. It is learned from
// what a target ANSWERED and never inferred. A damaged file is an error that names the file and the fix: reading it as "nobody is capable" would silently turn every
// restriction into a whole policy.

export const opsCapabilityFile = (configDir: string): string => join(configDir, 'ops-capability.json');

export function readOpsCapability(configDir: string): OpsCapabilityRecord {
  const file = opsCapabilityFile(configDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyOpsCapability();
    }
    throw new Error(`${file} cannot be read (${(e as Error).message}): check its permissions; capability is learned again by \`machine admin policy refresh <machine>\``);
  }
  const damaged = (why: string): Error => new Error(`${file} is not a valid capability record (${why}): move it aside (it only caches what the targets answered); capability is learned again by \`machine admin policy refresh <machine>\``);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw damaged((e as Error).message);
  }
  const parsed = parseOpsCapability(raw);
  if (!parsed.ok) {
    throw damaged(parsed.message);
  }
  return parsed.record;
}

/** Records what a target answered (`level` of its build). The record is replaced atomically; an answer older than the one held is ignored by the core. */
/** `writes`: true/false when the answer said whether the target takes allow writes (D-237-1); omitted when it did not say (the recorded value stays). */
export function noteOpsLevel(configDir: string, input: { target: string; level: number; source: OpsCapabilitySource; now: number; writes?: boolean }): void {
  const next = recordOpsCapability(readOpsCapability(configDir), input);
  writeFileAtomic(opsCapabilityFile(configDir), `${JSON.stringify(next, null, 2)}\n`, 0o644);
}

/** Can this target take a restriction op? Unknown is not capable. Throws when the record is damaged. */
export function opsCapabilityOf(configDir: string, target: string, name: string, need?: number): OpsCapabilityQuery {
  return queryOpsCapability(readOpsCapability(configDir), target, { name, ...(need === undefined ? {} : { need }) });
}

/** Can this target take an allow as a format 2 op (MACH-239)? Unknown is not capable. Throws when the record is damaged. */
export function writesCapabilityOf(configDir: string, target: string, name: string): OpsCapabilityQuery {
  return queryWritesCapability(readOpsCapability(configDir), target, { name });
}
