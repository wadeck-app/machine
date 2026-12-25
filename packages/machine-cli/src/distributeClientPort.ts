import { predictDistribute, type Shell } from '@wadeck-app/machine-core';
import { readAllowViews } from './allowCache.js';
import { readLogSettings } from './log/logSettings.js';
import { readDaemonState } from './daemonPortFile.js';
import type { DistributePort } from './distributeTypes.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';

// The real port of `machine distribute`: the daemon is reached through log/logClient.ts (written by the log service agent). Tests use a fake port instead.
// The client is loaded on first use, so that every other command starts without loading the log client.
const client = () => import('./log/logClient.js');

// Every known shell: the platform of a peer is not known, its own list says which shell it uses (predictDistribute).
const SHELLS: Shell[] = ['sh', 'bash', 'cmd', 'ps'];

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
    const aside = readLogSettings(configDir).leftAside;
    return predictDistribute(loadNetwork(configDir, now).directory.machines().filter((m) => !aside.includes(m.name)), readAllowViews(configDir), text, readMachine(configDir).uuid, SHELLS, now);
  },
};
