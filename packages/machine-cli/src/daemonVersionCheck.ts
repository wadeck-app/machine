// Does the RUNNING daemon execute the installed version? Pure logic, the query is injected.
// After an update a supervised daemon can keep running old code, an unsupervised one exits: `machine cli version` and `machine status` say which.

export type DaemonVersionCheck =
  | { state: 'not-running'; installed: string }
  | { state: 'current'; installed: string; running: string }
  | { state: 'differs'; installed: string; running: string }
  | { state: 'unknown'; installed: string; reason: string };

export interface DaemonVersionDeps {
  installed: string;
  /** The version the running daemon reports over the local channel; undefined when no daemon answers. May throw (older daemon, closed port). */
  daemonVersion: () => Promise<string | undefined>;
  /** The caller already knows a daemon runs (live pid in the port file): no answer is then a problem, not "not running". */
  expectRunning?: boolean;
}

export async function checkDaemonVersion(deps: DaemonVersionDeps): Promise<DaemonVersionCheck> {
  const { installed } = deps;
  let running: string | undefined;
  try {
    running = await deps.daemonVersion();
  } catch (e) {
    return { state: 'unknown', installed, reason: (e as Error).message };
  }
  if (running === undefined) {
    return deps.expectRunning === true ? { state: 'unknown', installed, reason: 'the daemon did not answer the version request on its local port' } : { state: 'not-running', installed };
  }
  if (typeof running !== 'string' || running.length === 0) {
    return { state: 'unknown', installed, reason: 'the daemon answered without a version' };
  }
  return running === installed ? { state: 'current', installed, running } : { state: 'differs', installed, running };
}

const FIX =
  'run `machine cli post-update` (restarts a daemon run by the startup job), or restart it yourself: `orch restart-job machine` when orch runs it, or `machine stop` then `machine daemon` when it was started by hand (post-update cannot restart a hand-started daemon)';

/** Lines for the user: warnings start with `[warn]` (the caller prints them on stderr), the others are information. */
export function daemonVersionLines(c: DaemonVersionCheck): string[] {
  switch (c.state) {
    case 'not-running':
      return [`daemon: not running (the next start runs ${c.installed})`];
    case 'current':
      return [`daemon version: ${c.running} (same as installed)`];
    case 'differs':
      return [`[warn] the running daemon executes v${c.running} but v${c.installed} is installed: it still runs the OLD code. Fix: ${FIX}`];
    case 'unknown':
      return [`[warn] the running daemon did not report its version (${c.reason}): it may be older than this CLI and run old code (installed: v${c.installed}). Fix: ${FIX}`];
  }
}

export const isDaemonVersionWarning = (line: string): boolean => line.startsWith('[warn]');
