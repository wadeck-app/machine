import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import type { Json } from '@wadeck-app/machine-core';
import { makeCommands } from './commands.js';
import type { CommandContext } from './cliTypes.js';
import { appVersion } from './version.js';

// The CLI side of the audit line of an admin key copy (admin-key-copy audit events): the line goes to the RUNNING daemon of this machine (the one writer that holds the
// chain head), or is appended in-process when none runs, exactly like the report of a failed admin action (adminFailureCli.ts). Resolves with a sentence when the line
// could NOT be written, undefined when it was: the caller prints it as a warning, never silently drops it.
export function keyCopyAuditVia(ctx: Pick<CommandContext, 'configDir'>): (entry: Record<string, Json>) => Promise<string | undefined> {
  return async (entry) => {
    try {
      const client = createDaemonClient({ configDir: ctx.configDir, commands: makeCommands(ctx.configDir, appVersion) });
      const answer = (await (client as unknown as { send(command: string, payload?: unknown): Promise<unknown> }).send('adminKeyCopyAudit', entry)) as { ok?: boolean; message?: string };
      return answer.ok === true ? undefined : (answer.message ?? 'the daemon refused the audit line of the admin key copy');
    } catch (e) {
      const hint = /Unknown command/.test((e as Error).message) ? ': the running daemon is older than this CLI, run `machine cli update` and restart it' : '';
      return `the audit line of the admin key copy could not be written: ${(e as Error).message}${hint}`;
    }
  };
}
