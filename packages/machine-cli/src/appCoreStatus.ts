import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './fsutil.js';

// <configDir>/app-core-registration.json: the last outcome of the registration with app-core. Public data (no secret), written by
// registerOnStart (daemon start and `machine cli register`), read by `machine status` and `machine cli self-check` WITHOUT calling app-core.
// It reports; it grants nothing.

export const appCoreStatusFile = (configDir: string): string => join(configDir, 'app-core-registration.json');

export type AppCoreOutcome = 'ok' | 'failed' | 'skipped';
const OUTCOMES: readonly string[] = ['ok', 'failed', 'skipped'];

export interface AppCoreRecord {
  v: 1;
  outcome: AppCoreOutcome;
  /** The version stamp the module was offered with. */
  stamp: string;
  /** The cause (failed) or the reason (skipped). */
  detail?: string;
  /** Epoch milliseconds. */
  at: number;
}

const FIX = 'machine cli register';

export function recordAppCoreStatus(configDir: string, r: Omit<AppCoreRecord, 'v'>): void {
  const record: AppCoreRecord = { v: 1, outcome: r.outcome, stamp: r.stamp, ...(r.detail === undefined ? {} : { detail: r.detail }), at: r.at };
  writeFileAtomic(appCoreStatusFile(configDir), `${JSON.stringify(record)}\n`, 0o644);
}

/** Undefined when nothing was recorded yet. A file that cannot be read stops with the path and the way out. */
export function readAppCoreStatus(configDir: string): AppCoreRecord | undefined {
  const file = appCoreStatusFile(configDir);
  if (!existsSync(file)) {
    return undefined;
  }
  const unusable = (why: string): Error =>
    new Error(`${file} cannot be used (${why}): it only records the last registration with app-core, nothing secret. Delete it and run \`${FIX}\``);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw unusable('not valid JSON');
  }
  const o = raw as Partial<AppCoreRecord> | null;
  if (o === null || typeof o !== 'object' || o.v !== 1) {
    throw unusable('unknown version field "v"');
  }
  if (typeof o.outcome !== 'string' || !OUTCOMES.includes(o.outcome)) {
    throw unusable('field "outcome" must be ok, failed or skipped');
  }
  if (typeof o.stamp !== 'string') {
    throw unusable('field "stamp" must be a string');
  }
  if (typeof o.at !== 'number' || !Number.isFinite(o.at)) {
    throw unusable('field "at" must be a number');
  }
  if (o.detail !== undefined && typeof o.detail !== 'string') {
    throw unusable('field "detail" must be a string');
  }
  return { v: 1, outcome: o.outcome as AppCoreOutcome, stamp: o.stamp, ...(o.detail === undefined ? {} : { detail: o.detail }), at: o.at };
}

export type AppCoreState = 'ok' | 'failed' | 'skipped' | 'never' | 'not-installed' | 'unreadable';

export interface AppCoreView {
  state: AppCoreState;
  /** True when the person has something to do. */
  warn: boolean;
  /** `ok` only: registered with another stamp than the installed version (the daemon registers again at its next start). */
  stale: boolean;
  stamp?: string;
  at?: number;
  detail?: string;
  /** One line, `[warn]`-free: the caller adds its own prefix. */
  line: string;
}

export interface AppCoreViewInput {
  configDir: string;
  /** The installed version. */
  version: string;
  /** app-core's config dir: only its existence is looked at. */
  appCoreConfigDir: string;
}

export function appCoreStatusView(i: AppCoreViewInput): AppCoreView {
  if (!existsSync(i.appCoreConfigDir)) {
    return { state: 'not-installed', warn: true, stale: false, line: `app-core module: app-core is not installed (${i.appCoreConfigDir} does not exist), so the admin page is not offered. Install app-core, then run \`${FIX}\`` };
  }
  let r: AppCoreRecord | undefined;
  try {
    r = readAppCoreStatus(i.configDir);
  } catch (e) {
    return { state: 'unreadable', warn: true, stale: false, line: `app-core module: registration state unknown. ${(e as Error).message}` };
  }
  if (r === undefined) {
    return { state: 'never', warn: true, stale: false, line: `app-core module: registration never attempted (the daemon registers at each start). Run \`${FIX}\`` };
  }
  const when = new Date(r.at).toISOString();
  const base = { stamp: r.stamp, at: r.at, ...(r.detail === undefined ? {} : { detail: r.detail }) };
  if (r.outcome === 'ok') {
    const stale = r.stamp !== i.version;
    return {
      state: 'ok',
      warn: stale,
      stale,
      ...base,
      line: stale
        ? `app-core module: registered as v${r.stamp} (${when}) but this install is v${i.version}. Run \`${FIX}\` or restart the daemon`
        : `app-core module: registered, v${r.stamp} (${when})`,
    };
  }
  if (r.outcome === 'skipped') {
    return { state: 'skipped', warn: true, stale: false, ...base, line: `app-core module: not registered (${r.detail ?? 'skipped'}). Run \`${FIX} --force-register\`` };
  }
  return { state: 'failed', warn: true, stale: false, ...base, line: `app-core module: registration failed at ${when} (${r.detail ?? 'no cause recorded'}). Run \`${FIX}\` after fixing the cause` };
}
