import { newOpId } from '@wadeck-app/machine-core';
import type { SessionRunner } from './editBase.js';
import { askOpStatus } from './opStatusRemote.js';
import { noteOpsLevel, opsCapabilityOf, writesCapabilityOf } from './opsCapabilityStore.js';

// Can this target take a restriction as an op? (policy-deltas-candidate.md 7, decisions 49 and 59.) A level recorded as capable is trusted without any connection: the
// machine may be asleep and the relay will hold the op. Otherwise the target is ASKED with `op-status` (unsigned, no passphrase, no read of the policy) and the answer is
// recorded. An older build answers `unknown-message`: not capable and NOT recorded (positive knowledge only). Never inferred from the absence of an error.

export type OpsCapabilityOutcome =
  | { kind: 'capable'; level: number; /** A question was asked to learn it. */ asked: boolean }
  | { kind: 'not-capable'; reason: 'unknown' | 'level' | 'peer-too-old' | 'refused'; message: string }
  | { kind: 'unreachable'; error: string };

export interface EnsureOpsCapabilityInput {
  target: { uuid: string; name: string };
  withSession: SessionRunner;
  /** Epoch seconds. */
  now: number;
}

/** Throws (naming the file and the fix) when the capability record is damaged: reading it as "nobody is capable" would silently turn every restriction into a whole policy. */
export async function ensureOpsCapability(configDir: string, i: EnsureOpsCapabilityInput): Promise<OpsCapabilityOutcome> {
  const { target } = i;
  const known = opsCapabilityOf(configDir, target.uuid, target.name);
  if (known.capable) {
    return { kind: 'capable', level: known.level as number, asked: false };
  }

  const asked = await i.withSession((session) => askOpStatus(session, [newOpId()]));
  if (!asked.ok) {
    return { kind: 'unreachable', error: asked.error };
  }
  const answer = asked.value;
  if (!answer.ok) {
    if (answer.reason === 'peer-too-old') {
      return { kind: 'not-capable', reason: 'peer-too-old', message: answer.message };
    }
    return { kind: 'not-capable', reason: 'refused', message: `${target.name} did not answer the question about restrictions (${answer.reason}): ${answer.message}` };
  }
  noteOpsLevel(configDir, { target: target.uuid, level: answer.answer.opsLevel, source: 'op-status', now: i.now, writes: answer.answer.writes === true });
  const now = opsCapabilityOf(configDir, target.uuid, target.name);
  if (now.capable) {
    return { kind: 'capable', level: now.level as number, asked: true };
  }
  return { kind: 'not-capable', reason: 'level', message: now.message };
}

export type WritesCapabilityOutcome =
  | { kind: 'capable'; asked: boolean }
  | { kind: 'not-capable'; reason: 'unknown' | 'peer-too-old' | 'refused'; message: string }
  | { kind: 'unreachable'; error: string };

/**
 * Can this target take an allow as a format 2 op, signed WITHOUT reading it (MACH-239)? Recorded positive knowledge is trusted without a connection (the machine may be
 * asleep and the relay holds the op). Otherwise the target is ASKED with `op-status` (no passphrase, no read of the policy) and its answer is recorded: it takes writes
 * only if it SAID so (`writes: true`). An older build answers `unknown-message`: not capable, nothing recorded.
 */
export async function ensureWritesCapability(configDir: string, i: EnsureOpsCapabilityInput): Promise<WritesCapabilityOutcome> {
  const { target } = i;
  if (writesCapabilityOf(configDir, target.uuid, target.name).capable) {
    return { kind: 'capable', asked: false };
  }
  const asked = await i.withSession((session) => askOpStatus(session, [newOpId()]));
  if (!asked.ok) {
    return { kind: 'unreachable', error: asked.error };
  }
  const answer = asked.value;
  if (!answer.ok) {
    if (answer.reason === 'peer-too-old') {
      return { kind: 'not-capable', reason: 'peer-too-old', message: `${target.name} does not know ops at all (an older build): update it with \`machine cli update\`; until then an allow goes as a whole policy built on a read of ${target.name}` };
    }
    return { kind: 'not-capable', reason: 'refused', message: `${target.name} did not answer the question about allows (${answer.reason}): ${answer.message}` };
  }
  noteOpsLevel(configDir, { target: target.uuid, level: answer.answer.opsLevel, source: 'op-status', now: i.now, writes: answer.answer.writes === true });
  const known = writesCapabilityOf(configDir, target.uuid, target.name);
  return known.capable ? { kind: 'capable', asked: true } : { kind: 'not-capable', reason: 'unknown', message: known.message };
}
