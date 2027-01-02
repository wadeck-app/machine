import type { Activity, RestartRequest } from './restartGate.js';

// `machine cli post-update`: what follows an update or a rollback, run by the NEW install (packaging.md 3.5 step 4). Injectable: no orch, no daemon here.

export interface PostUpdateDeps {
  /** Version of the bundle that runs this code (the one just installed). */
  newVersion: string;
  startup: {
    /** `registeredForm`: the form of the stored command (`legacy-launcher` and `legacy-launcher-wrapper` are jobs of a release before decision 126). */
    /** `orchMissing`: orch was not found, so whether a job exists is unknown. */
    status: () => Promise<{ exists: boolean; registeredForm?: string; orchMissing?: boolean }>;
    /**
     * `machine startup enable`: registers the node form and refreshes the job. `restartIfChanged` false: the stored command changes and the running daemon is left
     * alone (`orch ensure` without `--restart-if-changed`); true: `--restart-if-changed`, orch restarts a running daemon at once.
     */
    enable: (opts?: { restartIfChanged: boolean }) => Promise<{ action: string }>;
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
  /**
   * True for the update the daemon started by itself (every 30 minutes) and for one run by a peer (`machine run`, whose answer a restart would lose): it never cuts
   * a held request or a running command. False (default) for `machine cli update`, `rollback` and a post-update run by hand: a person asked, the restart is immediate.
   */
  automatic?: boolean;
  say: (line: string) => void;
}

export interface PostUpdateResult {
  startup: 'absent' | 'enabled';
  daemon: 'left-alone' | 'not-running' | 'current' | 'restarted' | 'deferred';
}

const UNKNOWN_COMMAND = /Unknown command/;

/**
 * 1. startup job exists: `startup enable` (it also migrates a legacy launcher job to the node form). It does not exist: nothing is changed
 *    (decision: only when it exists), and a daemon started by hand is NOT stopped, since nothing would restart it.
 *    AUTOMATIC update: enable never restarts the daemon (`restartIfChanged: false`), whatever changed in the command: the busy-aware restart of step 2
 *    decides when (decision 122, T-76). Otherwise (a person asked) enable keeps `--restart-if-changed`, and a legacy migration warns first what it cuts.
 * 2. a daemon runs a version other than the new one: one quit, orch relaunches the STORED command (the new one). When step 1 already restarted it
 *    the version matches and nothing is done.
 * Not shared-updater's restartDaemon: it writes config.restart first, which makes a launcher relaunch node itself so orch sees no exit.
 */
export async function postUpdate(deps: PostUpdateDeps): Promise<PostUpdateResult> {
  const { say } = deps;
  let exists: boolean;
  let form: string | undefined;
  let orchMissing: boolean | undefined;
  try {
    ({ exists, registeredForm: form, orchMissing } = await deps.startup.status());
  } catch (e) {
    throw new Error(`cannot read the startup job: ${(e as Error).message}. Run \`machine startup status\` to see why, then \`machine startup enable\``);
  }
  if (!exists) {
    await reportWithoutJob(deps, orchMissing === true);
    return { startup: 'absent', daemon: 'left-alone' };
  }
  const automatic = deps.automatic === true;
  const legacy = form === 'legacy-launcher' || form === 'legacy-launcher-wrapper';
  if (legacy && !automatic) {
    await warnMigrationRestart(deps);
  }
  try {
    const r = await deps.startup.enable({ restartIfChanged: !automatic });
    say(`[ok] startup job ${r.action}\n`);
    if (legacy) {
      say(
        automatic
          ? '[ok] startup job migrated from the launcher to the node form: the daemon was not touched, it restarts through the new command when its restart runs\n'
          : '[ok] startup job migrated from the launcher to the node form\n',
      );
    }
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

/** No job this process can see: the daemon is never stopped (nothing is known to restart it), and one that may still run the old code is a warning. */
async function reportWithoutJob(deps: PostUpdateDeps, orchMissing: boolean): Promise<void> {
  const why = orchMissing ? 'orch was not found, so the startup job could not be checked' : 'no startup job';
  const fix = orchMissing
    ? 'If orch runs it: `orch restart-job machine`. If you started it by hand: `machine stop`, then `machine daemon`'
    : 'Restart it: `machine stop`, then `machine daemon`';
  let running: string | undefined;
  try {
    running = await deps.daemon.version();
  } catch (e) {
    deps.say(`[warn] ${why}, and the daemon cannot be asked for its version (${(e as Error).message}): it may still run the previous version. ${fix}\n`);
    return;
  }
  if (running === undefined || running === deps.newVersion) {
    deps.say(`${orchMissing ? '[ok] orch was not found' : '[ok] no startup job'}: nothing to refresh, ${running === undefined ? 'no daemon running' : `the daemon already runs v${running}`}\n`);
    return;
  }
  deps.say(`[warn] ${why}: the daemon was NOT restarted and still runs v${running}, not v${deps.newVersion}. ${fix}\n`);
}

/** A legacy job migrated by a person: enable restarts the daemon at once (orch --restart-if-changed). Says so BEFORE it happens, with what it cuts. */
export async function warnMigrationRestart(deps: Pick<PostUpdateDeps, 'daemon' | 'say'>): Promise<void> {
  let running: string | undefined;
  try {
    running = await deps.daemon.version();
  } catch (e) {
    deps.say(
      `[warn] cannot ask the daemon whether it runs (${(e as Error).message}): if it does, migrating the startup job from the launcher to the node form restarts it now (orch restarts a job whose command changed), which cuts the requests it holds and the commands it runs\n`,
    );
    return;
  }
  if (running === undefined) {
    return;
  }
  deps.say('[warn] migrating the startup job from the launcher to the node form restarts the daemon now (orch restarts a job whose command changed)\n');
  await warnWhatARestartCuts(deps, running);
}

/** An update asked by a person restarts the daemon at once: say loudly what that cuts (hold-for-approval.md, "Restart"). Never stops the restart. */
async function warnWhatARestartCuts(deps: Pick<PostUpdateDeps, 'daemon' | 'say'>, running: string): Promise<void> {
  if (deps.daemon.activity === undefined) {
    deps.say(`[warn] cannot tell whether the daemon (v${running}) holds requests (no way to ask it here): if it does, their callers are cut by the restart and must run their command again\n`);
    return;
  }
  let activity: Activity;
  try {
    activity = await deps.daemon.activity();
  } catch (e) {
    deps.say(`[warn] cannot tell whether the daemon (v${running}) holds requests (${(e as Error).message}): if it does, their callers are cut by the restart and must run their command again\n`);
    return;
  }
  const parts: string[] = [];
  if (activity.holds > 0) {
    parts.push(`${activity.holds} caller(s) waiting for approval (each gets "the connection ended before the answer" and must run its command again)`);
  }
  if (activity.running > 0) {
    parts.push(`${activity.running} running command(s) (killed)`);
  }
  if (parts.length > 0) {
    deps.say(`[warn] restarting the daemon now cuts ${parts.join(' and ')}\n`);
  }
}
