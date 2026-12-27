import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import type { CommandContext } from './cliTypes.js';
import { makeCommands } from './commands.js';
import { appVersion } from './version.js';

// MACH-258: `machine wake` ran in a terminal and the machine answered. What the pages and `machine list` show comes from the reachability probe of the RUNNING daemon,
// which a wake in a terminal does not touch: the daemon is asked to probe that one machine now. The daemon is never started for this; when it cannot be told, the output says so.

export async function tellDaemonAwake(ctx: CommandContext, peer: { uuid: string; name: string }): Promise<void> {
  const client = createDaemonClient({ configDir: ctx.configDir, commands: makeCommands(ctx.configDir, appVersion) }) as unknown as { isRunning(): Promise<boolean>; send(command: string, payload?: unknown): Promise<unknown> };
  const notRefreshed = (why: string): void => ctx.io.stderr(`[warn] ${peer.name} answers, but ${why}: the Machines page and \`machine list\` keep showing what they knew before until the daemon asks ${peer.name} itself (within a minute once the daemon runs and a page or \`machine list\` asks)\n`);
  try {
    if (!(await client.isRunning())) {
      notRefreshed('the daemon of this machine is not running, so it could not be told (start it with `machine startup enable`, or `orch restart-job machine`)');
      return;
    }
    const answer = (await client.send('peerAwake', { peer: peer.uuid })) as { ok?: boolean; refreshed?: boolean };
    if (answer.ok === true && answer.refreshed === true) {
      ctx.io.stderr(`[ok] the daemon of this machine now knows ${peer.name} as reachable\n`);
    } else {
      notRefreshed('the daemon did not list it as a trusted machine');
    }
  } catch (e) {
    const message = (e as Error).message;
    notRefreshed(`the daemon could not be told (${message}${/Unknown command/.test(message) ? ': it is older than this CLI, run `machine cli update`' : ''})`);
  }
}
