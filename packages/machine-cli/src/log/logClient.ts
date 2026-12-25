import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import type { LogResult } from './logService.js';
import type { LogResultAnswer, LogSubmitAnswer } from './logWiring.js';

// How the CLI process talks to the RUNNING daemon: the daemon-kit client every other verb uses (loopback HTTP, bearer token from <configDir>/health_token,
// the daemon registers the commands `logSubmit` and `logResult`). The log lives in the daemon (it votes and applies), so there is no in-process fallback:
// without a daemon the call fails loudly with the fix.

type Client = { send(command: string, payload?: unknown): Promise<unknown> };

async function call<T extends { ok: boolean }>(configDir: string, command: string, payload: unknown): Promise<T> {
  // no local fallback commands: the log exists only inside the daemon
  const client = createDaemonClient({ configDir, commands: {} }) as unknown as Client;
  try {
    return (await client.send(command, payload)) as T;
  } catch (e) {
    const message = (e as Error).message;
    if (/not running/i.test(message)) throw new Error(`the daemon of this machine is not running, and the ordered log lives in it: start it (\`machine startup enable\`, or \`orch restart-job machine\`), then run the command again. (${message})`);
    if (/Unknown command/i.test(message)) throw new Error(`the daemon of this machine is older than this CLI and does not know "${command}": run \`machine cli update\`, then restart the daemon. (${message})`);
    throw new Error(`cannot reach the daemon of this machine (${message}): check \`machine status\``);
  }
}

/** Queues a command in the log of this machine's daemon. Returns the proposalId when the proposal is started. */
export async function submitViaDaemon(configDir: string, cmd: { topic: string; args: unknown }): Promise<{ id: string }> {
  const answer = await call<LogSubmitAnswer>(configDir, 'logSubmit', cmd);
  if (!answer.ok) throw new Error(answer.message);
  return { id: answer.id };
}

/** done when decided AND applied on this machine; pending with the reason; failed with the cause and the fix. */
export async function resultViaDaemon(configDir: string, id: string): Promise<LogResult> {
  const answer = await call<LogResultAnswer>(configDir, 'logResult', { id });
  if (!answer.ok) throw new Error(answer.message);
  return answer.result;
}
