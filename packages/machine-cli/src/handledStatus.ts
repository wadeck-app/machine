import { existsSync, readFileSync } from 'node:fs';
import { assertDedupeState, pruneDedupe } from '@wadeck-app/machine-core';
import { appMessageHandledFile } from './appMessageDeps.js';
import { readAppMessageSettings } from './appMessageSettings.js';

// The handled-id register as `machine status` tells it: nothing while there is room, a warning when it is full (new messages are refused) or cannot be read.

export interface HandledStatus {
  /** The `[warn]` line. */
  line: string;
  /** The `handledRegister` field of `status --json`. */
  document: { full: true; live: number; limit: number } | { error: string };
}

export function handledStatus(configDir: string, nowSeconds: number): HandledStatus | undefined {
  const file = appMessageHandledFile(configDir);
  if (!existsSync(file)) {
    return undefined;
  }
  let limit: number;
  try {
    limit = readAppMessageSettings(configDir).maxHandledMessageIds;
  } catch (e) {
    const error = (e as Error).message;
    return { line: `[warn] ${error}`, document: { error } };
  }
  let live: number;
  try {
    live = Object.keys(pruneDedupe(assertDedupeState(JSON.parse(readFileSync(file, 'utf8'))), nowSeconds).entries).length;
  } catch (e) {
    const error = `${file} is corrupt or invalid (${(e as Error).message})`;
    return { line: `[warn] ${error}: the daemon does not start with it. Fix: restore it from a backup, or move it aside once you accept that messages still in flight run a second time`, document: { error } };
  }
  if (live < limit) {
    return undefined;
  }
  return { line: `[warn] ${file} is full (${live} live ids, limit ${limit}): new messages from other machines are refused. Fix: raise "maxHandledMessageIds" in app-message-settings.json, or wait until the ids expire`, document: { full: true, live, limit } };
}
