import { existsSync } from 'node:fs';
import { allowViewFor, NOTHING_WAS_HELD, predictDistribute, type DistributePrediction, type PolicyBody, type Shell } from '@wadeck-app/machine-core';
import { readAdminPin } from './admin.js';
import { readAllowViews } from './allowCache.js';
import { policyRecordFile, readPolicyRecord } from './policyRecord.js';
import { readMachine } from './identity.js';
import { readLogSettings } from './log/logSettings.js';
import { loadNetwork } from './network.js';

// The pre-check of `machine distribute` (D-LOG-14), shared by the CLI and the daemon command `distributeSubmit` so both say the same thing.

/** Longest text of a replicated command (printable ASCII): every machine would refuse a longer one. */
export const COMMAND_MAX = 2048;

// Every known shell: the platform of a peer is not known, its own list says which shell it uses (predictDistribute).
const SHELLS: Shell[] = ['sh', 'bash', 'cmd', 'ps'];

/**
 * What the other machines said they allow this one, or, when newer, what this machine signed for them and they acknowledged (files of `configDir`, no network): the list a
 * target sends arrives after the acknowledgement of a signature. Throws, naming the file, when the views cannot be read.
 */
export function precheckOnDisk(configDir: string, text: string, actor?: string): DistributePrediction {
  const now = Math.floor(Date.now() / 1000);
  const aside = readLogSettings(configDir).leftAside;
  const machines = loadNetwork(configDir, now).directory.machines().filter((m) => !aside.includes(m.name));
  const views = readAllowViews(configDir);
  const self = readMachine(configDir).uuid;
  const predicted = predictDistribute(machines, views, text, self, SHELLS, now, actor);
  // Only a refusal is looked at again: a copy that cannot be read never stops a send that the sent lists allow.
  const refused = predicted.refused.flatMap((r) => {
    const m = machines.find((x) => x.name === r.name) as (typeof machines)[number];
    let newer: PolicyBody | undefined;
    try {
      newer = signedHereAfter(configDir, m.uuid, views[m.uuid] as PolicyBody);
    } catch (e) {
      return [{ ...r, cause: `${r.cause.replace(NOTHING_WAS_HELD, '')} [the copy of its policy signed here could not be used: ${(e as Error).message}]` }];
    }
    if (newer === undefined) {
      return [r];
    }
    return predictDistribute([m], { [m.uuid]: allowViewFor(newer, self) }, text, self, SHELLS, now, actor).refused.map((n) => ({ ...n, checked: { version: newer.version, issuedAt: newer.issuedAt, signedHere: true } }));
  });
  return { ...predicted, refused };
}

/** The acknowledged copy of the policy of `uuid` signed by the same key as `view` and newer than it, else undefined. */
function signedHereAfter(configDir: string, uuid: string, view: PolicyBody): PolicyBody | undefined {
  if (!existsSync(policyRecordFile(configDir, uuid))) {
    return undefined;
  }
  const body = readPolicyRecord(configDir, uuid, readAdminPin(configDir).adminPublicKey)?.body;
  return body !== undefined && body.adminKeyId === view.adminKeyId && body.version > view.version ? body : undefined;
}

/** One line per machine: its cause without the fix (printed once, at the end of the warning) and the policy it was judged on. */
function refusedLine(r: DistributePrediction['refused'][number]): string {
  // nothing is held for a queued message: that end of a cause would be wrong here
  let cause = r.cause.replace(NOTHING_WAS_HELD, '');
  if (r.fix !== undefined) {
    cause = cause.replace(`. Fix: ${r.fix}`, '');
  }
  if (r.checked === undefined) {
    return `  - ${r.name}: ${cause}`;
  }
  const source = r.checked.signedHere === true ? `the copy signed here and acknowledged by ${r.name}` : `as ${r.name} last sent it`;
  return `  - ${r.name}: ${cause} (checked against its policy version ${r.checked.version}, signed ${new Date(r.checked.issuedAt * 1000).toISOString()}, ${source})`;
}

/**
 * The text and fix when at least one machine would not allow `text`; undefined when none refuses. Without `actor` it is a refusal. With `actor` it is a warning: the message
 * is submitted and the queue of that actor waits there until it is allowed.
 */
export function refusalOf(predicted: DistributePrediction, text: string, actor?: string): { message: string; fix: string } | undefined {
  if (predicted.refused.length === 0) {
    return undefined;
  }
  const lines = predicted.refused.map(refusedLine).join('\n');
  const fixes = predicted.refused.map((r) => r.fix).filter((f): f is string => f !== undefined);
  const after = actor === undefined ? 'nothing was submitted.' : `the message is sent anyway and waits in the queue of actor "${actor}" there until it is allowed.`;
  return {
    message: `${predicted.refused.length} machine${predicted.refused.length === 1 ? '' : 's'} would not allow "${text}"${actor === undefined ? '' : ' yet'} (from the allow lists known here):${after}\n${lines}`,
    fix: fixes.length > 0 ? fixes.join('\n     ') : 'see the cause of each machine above',
  };
}
