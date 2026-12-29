import type { AllowApi } from './allowFlow.js';
import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';

// The Start buttons of the daemon-down notice (admin-ui.md, "Start the daemon"): POST /daemon/start {mode}. `orch` asks orch to start the supervised job, `direct` starts the
// daemon without orch (not supervised). The PIN of app-core first (the route starts a process). The route answers a refusal with a sentence that names the cause and the fix;
// the shell fetcher rejects with it.

export type StartMode = 'orch' | 'direct';

export interface DaemonStarted {
  started: true;
  pid: number;
  port: number;
}

/** Starts the daemon. Rejects with the sentence of the route (or of the PIN dialog) when it did not start. */
export async function startDaemonFromPage(api: AllowApi, mode: StartMode): Promise<DaemonStarted> {
  await api.elevate();
  const answer = await api.post('/daemon/start', { mode });
  const o = isRecord(answer) ? answer : {};
  if (o['started'] !== true || typeof o['pid'] !== 'number' || typeof o['port'] !== 'number') {
    throw new Error(`the module answered the start of the daemon with something this page does not understand (${JSON.stringify(answer)?.slice(0, 200) ?? 'nothing'}): the module and the page are not the same version, update both`);
  }
  return { started: true, pid: o['pid'], port: o['port'] };
}
