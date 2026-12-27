import { readDaemonState } from './daemonPortFile.js';
import { precheckOnDisk } from './distributePrecheck.js';
import type { DistributePort } from './distributeTypes.js';

// The real port of `machine distribute`: the daemon is reached through log/logClient.ts (written by the log service agent). Tests use a fake port instead.
// The client is loaded on first use, so that every other command starts without loading the log client.
const client = () => import('./log/logClient.js');

export const daemonDistributePort: DistributePort = {
  daemonRunning: (configDir) => readDaemonState(configDir).running,
  submit: async (configDir, cmd) => (await client()).submitViaDaemon(configDir, cmd),
  result: async (configDir, id) => (await client()).resultViaDaemon(configDir, id),
  status: async (configDir) => (await client()).statusViaDaemon(configDir),
  acknowledge: async (configDir) => (await client()).acknowledgeViaDaemon(configDir),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowMs: () => Date.now(),
  precheck: precheckOnDisk,
};
