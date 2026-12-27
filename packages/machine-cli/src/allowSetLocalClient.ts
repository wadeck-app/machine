import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { parseSetView, type AdminSetView } from '@wadeck-app/machine-core';
import type { LocalSetsAnswer } from './allowSetLocal.js';
import { makeCommands } from './commands.js';
import { appVersion } from './version.js';

// The sets held by THIS machine, read and resolved through the daemon op `allowSetLocal` (in-process when no daemon runs). Used by `machine admin allow-set <this machine>` and by
// `machine policy allow-set | deny-set` (MACH-168).

/** The sets this machine holds for itself, read by the daemon when it runs (it owns the file lock order and the audit chain), in-process otherwise. */
export async function localSets(configDir: string): Promise<AdminSetView[]> {
  const answer = await localCommand(configDir, { op: 'open' });
  if (!answer.ok || answer.op !== 'open') {
    throw new Error(answer.ok ? 'unexpected answer' : answer.message);
  }
  return answer.sets.flatMap((v) => {
    const parsed = parseSetView(v);
    if (parsed === undefined) {
      throw new Error('this machine holds a set it cannot read: delete <configDir>/allow-sets.json, the callers send their manifest again');
    }
    return [parsed];
  });
}

export async function localCommand(configDir: string, payload: unknown): Promise<LocalSetsAnswer> {
  const client = createDaemonClient({ configDir, commands: makeCommands(configDir, appVersion) });
  return (await client.send('allowSetLocal', payload)) as LocalSetsAnswer;
}

export async function resolveLocal(configDir: string, input: { id: string; declined?: number[]; deny?: boolean; reason?: string }): Promise<{ ok: true; ack: Extract<LocalSetsAnswer, { op: 'resolve' }>['ack'] } | { ok: false; reason: string; message: string }> {
  const answer = await localCommand(configDir, { op: 'resolve', ...input });
  if (!answer.ok) {
    return answer;
  }
  if (answer.op !== 'resolve') {
    return { ok: false, reason: 'unexpected-answer', message: 'unexpected answer of the daemon' };
  }
  return { ok: true, ack: answer.ack };
}

/** The sentence for a refused resolve: the cause of the target, and the fix when it is known. */
export function resolveFailure(reason: string, message: string, machine: string, setId: string): string {
  const fix = reason === 'not-a-recipient' || reason === 'recipients-unreadable' ? '' : reason === 'unknown-set' || reason === 'set-closed' ? ` (\`machine requests ${machine}\` lists the sets that wait)` : '';
  return `${machine}: ${message}${fix}${reason === 'not-a-recipient' ? ` [set ${setId.slice(0, 8)}]` : ''}`;
}
