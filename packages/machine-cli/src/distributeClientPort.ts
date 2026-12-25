import { predictDistribute, type Shell } from '@wadeck-app/machine-core';
import { readAllowViews } from './allowCache.js';
import { readDaemonState } from './daemonPortFile.js';
import type { DistributePort } from './distributeTypes.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';

// The real port of `machine distribute`: the daemon is reached through log/logClient.ts (written by the log service agent). Tests use a fake port instead.
// The client is loaded on first use, so that every other command starts without loading the log client.
const client = () => import('./log/logClient.js');

// The shells an alias command is tried in, as the apply side does on this platform (cmdApplier.ts).
const SHELLS: Shell[] = process.platform === 'win32' ? ['cmd', 'ps'] : ['sh', 'bash', 'ps'];

export const daemonDistributePort: DistributePort = {
  daemonRunning: (configDir) => readDaemonState(configDir).running,
  submit: async (configDir, cmd) => (await client()).submitViaDaemon(configDir, cmd),
  result: async (configDir, id) => (await client()).resultViaDaemon(configDir, id),
  status: async (configDir) => (await client()).statusViaDaemon(configDir),
  acknowledge: async (configDir) => (await client()).acknowledgeViaDaemon(configDir),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowMs: () => Date.now(),
  precheck: (configDir, text) => {
    const now = Math.floor(Date.now() / 1000);
    return predictDistribute(loadNetwork(configDir, now).directory.machines(), readAllowViews(configDir), text, readMachine(configDir).uuid, SHELLS, now);
  },
};
