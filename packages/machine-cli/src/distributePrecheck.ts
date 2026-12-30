import { NOTHING_WAS_HELD, predictDistribute,type DistributePrediction, type Shell } from '@wadeck-app/machine-core';
import { readAllowViews } from './allowCache.js';
import { readMachine } from './identity.js';
import { readLogSettings } from './log/logSettings.js';
import { loadNetwork } from './network.js';

// The pre-check of `machine distribute` (D-LOG-14), shared by the CLI and the daemon command `distributeSubmit` so both say the same thing.

/** Longest text of a replicated command (printable ASCII): every machine would refuse a longer one. */
export const COMMAND_MAX = 2048;

// Every known shell: the platform of a peer is not known, its own list says which shell it uses (predictDistribute).
const SHELLS: Shell[] = ['sh', 'bash', 'cmd', 'ps'];

/** What the other machines said they allow this one (files of `configDir`, no network). Throws, naming the file, when the views cannot be read. */
export function precheckOnDisk(configDir: string, text: string, actor?: string): DistributePrediction {
  const now = Math.floor(Date.now() / 1000);
  const aside = readLogSettings(configDir).leftAside;
  return predictDistribute(loadNetwork(configDir, now).directory.machines().filter((m) => !aside.includes(m.name)), readAllowViews(configDir), text, readMachine(configDir).uuid, SHELLS, now, actor);
}

/**
 * The text and fix when at least one machine would not allow `text`; undefined when none refuses. Without `actor` it is a refusal. With `actor` it is a warning: the message
 * is submitted and the queue of that actor waits there until it is allowed.
 */
export function refusalOf(predicted: DistributePrediction, text: string, actor?: string): { message: string; fix: string } | undefined {
  if (predicted.refused.length === 0) {
    return undefined;
  }
  // nothing is held for a queued message: that end of a cause would be wrong here
  const lines = predicted.refused.map((r) => `  - ${r.name}: ${r.cause.replace(NOTHING_WAS_HELD, '')}`).join('\n');
  const fixes = predicted.refused.map((r) => r.fix).filter((f): f is string => f !== undefined);
  const after = actor === undefined ? 'nothing was submitted.' : `the message is sent anyway and waits in the queue of actor "${actor}" there until it is allowed.`;
  return {
    message: `${predicted.refused.length} machine${predicted.refused.length === 1 ? '' : 's'} would not allow "${text}"${actor === undefined ? '' : ' yet'} (from the allow lists they sent): ${after}\n${lines}`,
    fix: fixes.length > 0 ? fixes.join('\n     ') : 'see the cause of each machine above',
  };
}
