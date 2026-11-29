import { bundleLinkLine, type BundleLinkReport } from './bundleLink.js';
import type { Activity, RestartRequest } from './restartGate.js';

// `machine cli post-update`: what follows an update or a rollback, run by the NEW install (packaging.md 3.5 step 4). Injectable: no orch, no daemon here.

export interface PostUpdateDeps {
  /** Version of the bundle that runs this code (the one just installed). */
  newVersion: string;
  startup: {
    status: () => Promise<{ exists: boolean }>;
    /** `machine startup enable`: stages the new launcher when the stamp changed and refreshes the job (`orch ensure --restart-if-changed`). */
    enable: () => Promise<{ action: string; bundleLink?: BundleLinkReport }>;
  };
  daemon: {
    /** Version the running daemon reports, undefined when no daemon runs. */
    version: () => Promise<string | undefined>;
    /** POST /quit: the daemon exits 0, orch restarts the job. Cuts every held request and running command. */
    quit: () => Promise<void>;
    /** What a restart would cut (daemon command `updateActivity`). Absent: unknown, which is said. Rejects for a daemon older than this command. */
    activity?: () => Promise<Activity>;
    /** AUTOMATIC update: the daemon restarts itself now or, when it holds requests or runs commands, later (daemon command `restartForUpdate`). Rejects for an older daemon. */
    restartForUpdate?: (version: string) => Promise<RestartRequest>;
  };
  /** True for the update the daemon started by itself (every 30 minutes): it never cuts a held request. False (default) for `machine cli update`, `rollback` and a post-update run by hand: a person asked, the restart is immediate. */
  automatic?: boolean;
  say: (line: string) => void;
}

export interface PostUpdateResult {
  startup: 'absent' | 'enabled';
  daemon: 'left-alone' | 'not-running' | 'current' | 'restarted' | 'deferred';
}

const UNKNOWN_COMMAND = /Unknown command/;

/**
 * 1. startup job exists: `startup enable`. It does not exist: nothing is changed (decision: only when it exists), and a daemon
 *    started by hand is NOT stopped, since nothing would restart it.
 * 2. a daemon runs a version other than the new one: one quit, orch relaunches the stored command. When step 1 already restarted it
 *    (`--restart-if-changed`) the version matches and nothing is done.
 * Not shared-updater's restartDaemon: it writes config.restart first, which makes the launcher relaunch node itself so orch sees no exit.
 */
export async function postUpdate(deps: PostUpdateDeps): Promise<PostUpdateResult> {
  const { say } = deps;
  let exists: boolean;
  try {
    ({ exists } = await deps.startup.status());
  } catch (e) {
    throw new Error(`cannot read the startup job: ${(e as Error).message}. Run \`machine startup status\` to see why, then \`machine startup enable\``);
  }
  if (!exists) {
    say('[ok] no startup job: nothing to refresh. A daemon you started by hand keeps running the previous version until you restart it (`machine stop`, then start it again)\n');
    return { startup: 'absent', daemon: 'left-alone' };
  }
  try {
    const r = await deps.startup.enable();
    say(`[ok] startup job ${r.action}\n`);
    if (r.bundleLink !== undefined) say(`${bundleLinkLine(r.bundleLink)}\n`);
  } catch (e) {
    throw new Error(`startup enable failed: ${(e as Error).message}. The daemon was not touched. Run \`machine startup enable\` yourself once the cause is fixed`);
  }
  const running = await deps.daemon.version();
  if (running === undefined) {
    say('[ok] no daemon running: the next start uses the new version\n');
    return { startup: 'enabled', daemon: 'not-running' };
  }
  if (running === deps.newVersion) {
    say(`[ok] the daemon already runs v${running}\n`);
    return { startup: 'enabled', daemon: 'current' };
  }
  if (deps.automatic === true && deps.daemon.restartForUpdate !== undefined) {
    try {
      const asked = await deps.daemon.restartForUpdate(deps.newVersion);
      if (asked.action === 'deferred') {
        say(
          `[ok] daemon v${running} keeps running: restart deferred, ${asked.holds} held request(s), ${asked.running} running command(s) would be cut. It restarts with v${deps.newVersion} ` +
            `when they end, at the latest in ${asked.capMinutes} minutes (\`machine log\` shows the restart)\n`,
        );
        return { startup: 'enabled', daemon: 'deferred' };
      }
      say(`[ok] daemon v${running} asked to restart: orch restarts it with v${deps.newVersion}\n`);
      return { startup: 'enabled', daemon: 'restarted' };
    } catch (e) {
      if (!UNKNOWN_COMMAND.test((e as Error).message)) {
        throw new Error(`the daemon (v${running}) did not accept the restart: ${(e as Error).message}. Restart it yourself: \`machine stop\` (orch starts it again from the job)`);
      }
      say(`[warn] the daemon (v${running}) predates the deferred restart and cannot defer it: it is restarted now, and any request it holds is cut (callers are told to run their command again)\n`);
    }
  } else if (deps.automatic !== true) {
    await warnWhatARestartCuts(deps, running);
  }
  try {
    await deps.daemon.quit();
  } catch (e) {
    throw new Error(`the daemon (v${running}) did not accept the restart: ${(e as Error).message}. Restart it yourself: \`machine stop\` (orch starts it again from the job)`);
  }
  say(`[ok] daemon v${running} asked to quit: orch restarts it with v${deps.newVersion}\n`);
  return { startup: 'enabled', daemon: 'restarted' };
}

/** An update asked by a person restarts the daemon at once: say loudly what that cuts (hold-for-approval.md, "Restart"). Never stops the restart. */
async function warnWhatARestartCuts(deps: PostUpdateDeps, running: string): Promise<void> {
  if (deps.daemon.activity === undefined) return;
  let activity: Activity;
  try {
    activity = await deps.daemon.activity();
  } catch (e) {
    deps.say(`[warn] cannot tell whether the daemon (v${running}) holds requests (${(e as Error).message}): if it does, their callers are cut by the restart and must run their command again\n`);
    return;
  }
  const parts: string[] = [];
  if (activity.holds > 0) parts.push(`${activity.holds} caller(s) waiting for approval (each gets "the connection ended while the request was waiting" and must run its command again)`);
  if (activity.running > 0) parts.push(`${activity.running} running command(s) (killed)`);
  if (parts.length > 0) deps.say(`[warn] restarting the daemon now cuts ${parts.join(' and ')}\n`);
}
