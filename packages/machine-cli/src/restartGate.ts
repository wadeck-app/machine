// The restart that follows an AUTOMATIC update (hold-for-approval.md, "Restart"): a held request (a caller waits up to 60 min for the owner) and a running remote
// command live in this process only, so a restart cuts them. The gate defers the restart while there are any, up to a cap, and rechecks on a short timer.

/** The longest a restart is deferred: the 60 min maximum wait of a held request plus a margin. Past it the restart happens and says what it cuts. */
export const RESTART_DEFER_CAP_MS = 70 * 60_000;
/** How often a deferred restart looks again (it restarts within this delay after the last hold and command ended). */
export const RESTART_RECHECK_MS = 15_000;

export interface Activity {
  /** Requests held for approval. */
  holds: number;
  /** Remote commands being executed. */
  running: number;
}

export type RestartRequest = { action: 'restart' } | { action: 'deferred'; holds: number; running: number; capMinutes: number };

export interface RestartGateDeps {
  activity: () => Activity;
  /** Ends the daemon (orch restarts the job). Called once. */
  quit: () => void;
  now: () => number;
  log: (line: string) => void;
  /** Tests only: the recheck timer (default: setInterval, unref'd). */
  timer?: (fn: () => void, ms: number) => { stop: () => void };
}

const defaultTimer = (fn: () => void, ms: number) => {
  const handle = setInterval(fn, ms);
  handle.unref();
  return { stop: () => clearInterval(handle) };
};

export function createRestartGate(deps: RestartGateDeps): { request: (version: string) => RestartRequest; stop: () => void } {
  const { log } = deps;
  let pending: { version: string; since: number; timer: { stop: () => void } } | undefined;
  let quitting = false;
  const quit = (): void => {
    if (quitting) {
      return;
    }
    quitting = true;
    pending?.timer.stop();
    deps.quit();
  };
  const minutesLeft = (since: number): number => Math.max(1, Math.ceil((RESTART_DEFER_CAP_MS - (deps.now() - since)) / 60_000));
  const recheck = (): void => {
    if (pending === undefined || quitting) {
      return;
    }
    const { holds, running } = deps.activity();
    if (holds === 0 && running === 0) {
      log(`update ${pending.version} installed, restarting now: no held request and no running command left`);
      quit();
    } else if (deps.now() - pending.since >= RESTART_DEFER_CAP_MS) {
      log(`ERROR update ${pending.version}: restart deferred for ${RESTART_DEFER_CAP_MS / 60_000} minutes, restarting now with ${holds} held request(s) and ${running} running command(s) that are cut`);
      quit();
    }
  };
  return {
    request(version) {
      const { holds, running } = deps.activity();
      if (pending !== undefined) {
        return { action: 'deferred', holds, running, capMinutes: minutesLeft(pending.since) };
      }
      if (holds === 0 && running === 0) {
        log(`update ${version} installed, restarting now: no held request, no running command`);
        quit();
        return { action: 'restart' };
      }
      pending = { version, since: deps.now(), timer: (deps.timer ?? defaultTimer)(recheck, RESTART_RECHECK_MS) };
      log(`update ${version} installed, restart deferred: ${holds} held request(s), ${running} running command(s); restarting when they end, at the latest in ${RESTART_DEFER_CAP_MS / 60_000} minutes`);
      return { action: 'deferred', holds, running, capMinutes: RESTART_DEFER_CAP_MS / 60_000 };
    },
    stop() {
      pending?.timer.stop();
    },
  };
}
