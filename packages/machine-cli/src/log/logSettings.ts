import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, LOG_MESSAGE_MAX_PAYLOAD_BYTES } from '@wadeck-app/machine-core';

// <configDir>/log-settings.json: the LOCAL settings of the ordered log (ordered-log.md section 14). Owner-written, unsigned, strict fields, every field optional
// (absent = the default below), a damaged file is an error and never a silent default. Nothing a peer sends can change it. Same pattern as wake-settings.json.

export interface LogSettings {
  /** Fresh reachability probe of one machine when a proposal fixes its reached set (`log.probeTimeoutMs`). */
  probeTimeoutMs: number;
  /** How long a proposer waits for the answers of one phase (prepare, accept, fetch). */
  replyTimeoutMs: number;
  /** Randomized wait before a proposer retries after a nack (core ballot.ts `randomizedBackoffMs`): `log.backoffMinMs`, `log.backoffMaxMs`. */
  backoffMinMs: number;
  backoffMaxMs: number;
  /** Largest gap between this machine's clock and the `at` of a command it accepts (`log.skewBoundSeconds`). */
  skewBoundSeconds: number;
  /** Rounds one command may take before `result` says failed (a conflict or a missing answer costs one round). */
  maxAttempts: number;
  /** Lifetime of the log messages (prepare, promise, accept, accepted, decide, fetch, entries); none is kept after a failed send. */
  requestLifetimeSeconds: number;
  /** Minimum time between two catch-up requests to the same peer on contact. */
  catchUpMinIntervalMs: number;
  /**
   * A page of `log-entries` stays under this many bytes; an entry larger than that travels alone (0 to 224 KiB). Raise it only when every machine reads large log
   * messages: a build that predates them refuses a page above 16 KiB.
   */
  pageBytes: number;
  /** Largest serialized command `{ text, stdin?, actor? }` accepted by `submit`, in JSON bytes (0 to 224 KiB). */
  maxCommandBytes: number;
  /** How many outcomes (`result(id)`) and failed proposals this machine remembers across restarts: the oldest are forgotten first (`log.resultHistory`). */
  resultHistory: number;
  /**
   * True: a replicated alias command (topic `cmd`) found `started` after a crash is run AGAIN (the tool dedupes on MACHINE_LOG_PROPOSAL_ID); false: it is recorded failed (in doubt)
   * and never re-run. A stand-in for a per-entry declaration of the plugin (tool-applier-contract.md section 3): one flag for every alias command of this machine.
   */
  cmdIdempotent: boolean;
  /** Time one replicated alias command may run before it is killed and recorded as failed (1 to 24 h). */
  cmdTimeoutMs: number;
  /** Period of the wall-clock check that finds a suspend of this machine during a command (1 to cmdTimeoutMs); also the granularity of the timeout. */
  cmdSuspendTickMs: number;
  /** A check later than expected by more than this is a suspend: that time is not counted in the timeout nor in the duration (1 to 1 h). */
  cmdSuspendGapMs: number;
  /** A command that succeeds but took more than this percent of cmdTimeoutMs is recorded with a "slow" note, before a longer one is killed (1 to 100). */
  cmdSlowPercent: number;
  /** Largest body (stdin) given to a replicated alias command (1 to 1 MiB). */
  cmdMaxInputBytes: number;
  /** Largest stdout and stderr read from a replicated alias command; more fails it (1 to 1 MiB). */
  cmdMaxOutputBytes: number;
  /**
   * Names of machines this one leaves aside: never probed, never counted in the reached set, never checked by the pre-check of `machine distribute`. They are not asked for
   * a vote; the commands they miss are fetched by them on contact and applied on their own rules (a command they cannot run is recorded failed there).
   */
  leftAside: string[];
  /** Awaited call, origin side (awaited-call.md section 2.5): period of the liveness probe of a silent machine after the decision (`log.awaitProbeIntervalMs`, 1 to 1 h). */
  awaitProbeIntervalMs: number;
  /** Consecutive missed probes before a silent machine is unreachable `no-answer` (`log.awaitProbeMisses`, 1 to 1000). */
  awaitProbeMisses: number;
  /** From the submit, every awake machine still silent is unreachable `no-outcome-in-time`, an undecided command is not-decided (`log.awaitCeilingSeconds`, at least 1). */
  awaitCeilingSeconds: number;
  /** Bound of the reason and fix text kept from a reported outcome (the refused first stderr line: 200), 1 to 4096. */
  awaitMaxReasonChars: number;
  /** Node side (awaited-call.md section 2.3): an applied outcome is reported to the origin only while the command is younger than this, and the report lives that long in the outbox (`log.outcomeLifetimeSeconds`, 1 s to 30 days). */
  outcomeLifetimeSeconds: number;
  /** Origin side: outcomes refused as `unknown-await` that are listed in the audit per sender and run; past it one `log.outcome.flood` line (`log.awaitMaxRejectsPerSender`, 1 to 1000000). */
  awaitMaxRejectsPerSender: number;
  /** Concurrent held `distributeWatch` requests; the next one is refused `too-many-watchers` (`log.awaitMaxWatchers`, 1 to 10000). */
  awaitMaxWatchers: number;
  /** Attachments (attachments.md section 7): a file a machine still waits for is kept at most this many days (1 to 3650). */
  attachmentKeepDays: number;
  /** Size cap of the attachment store <configDir>/blobs, in bytes (0 to 100 GiB). */
  attachmentStoreMaxBytes: number;
}

export const DEFAULT_LOG_SETTINGS: LogSettings = {
  probeTimeoutMs: 1500,
  replyTimeoutMs: 5000,
  backoffMinMs: 50,
  backoffMaxMs: 1000,
  skewBoundSeconds: 120,
  maxAttempts: 30,
  requestLifetimeSeconds: 120,
  // no timer: minimum delay between two catch-ups started by the contacts of one peer. Decisions are pushed and a gap is fetched at once, this only covers a lost last message
  catchUpMinIntervalMs: 5 * 60_000,
  pageBytes: 12_000,
  // 64 KiB of stdin with every byte escaped in JSON, plus the text and the actor
  maxCommandBytes: 136 * 1024,
  resultHistory: 1000,
  cmdIdempotent: true,
  cmdTimeoutMs: 30_000,
  cmdSuspendTickMs: 1000,
  cmdSuspendGapMs: 5000,
  cmdSlowPercent: 25,
  cmdMaxInputBytes: 64 * 1024,
  cmdMaxOutputBytes: 4096,
  leftAside: [],
  awaitProbeIntervalMs: 5000,
  awaitProbeMisses: 3,
  awaitCeilingSeconds: 600,
  awaitMaxReasonChars: 200,
  outcomeLifetimeSeconds: 86_400,
  awaitMaxRejectsPerSender: 100,
  awaitMaxWatchers: 64,
  attachmentKeepDays: 30,
  attachmentStoreMaxBytes: 200 * 1024 * 1024,
};

const MAX = 30 * 24 * 3600 * 1000;

export const logSettingsFile = (configDir: string): string => join(configDir, 'log-settings.json');

export class LogSettingsError extends Error {}

const unusable = (file: string, why: string): LogSettingsError =>
  new LogSettingsError(`${file} cannot be used (${why}): it holds the local settings of the ordered log, nothing secret. Fix the field named above (every field is optional: ${Object.keys(DEFAULT_LOG_SETTINGS).join(', ')}; whole numbers, "v": 1) or delete the file to go back to the defaults`);

/** Throws a `LogSettingsError` naming the file and the fix when the file exists and is not valid. */
export function readLogSettings(configDir: string): LogSettings {
  const file = logSettingsFile(configDir);
  if (!existsSync(file)) {
    return { ...DEFAULT_LOG_SETTINGS };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw unusable(file, e instanceof SyntaxError ? 'not valid JSON' : `cannot be read: ${(e as Error).message}`);
  }
  if (!isRecord(raw)) {
    throw unusable(file, 'not an object');
  }
  const o = raw;
  const known = new Set<string>(['v', ...Object.keys(DEFAULT_LOG_SETTINGS)]);
  for (const key of Object.keys(o)) if (!known.has(key)) {
    throw unusable(file, `unknown field "${key}"`);
  }
  if (o['v'] !== 1) {
    throw unusable(file, 'field "v" must be 1');
  }
  const out = { ...DEFAULT_LOG_SETTINGS, leftAside: [] as string[] };
  if (o['leftAside'] !== undefined) {
    const names = o['leftAside'];
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string' && n !== '')) {
      throw unusable(file, 'field "leftAside" must be a list of machine names, for example ["laptop"]');
    }
    out.leftAside = names as string[];
  }
  if (o['cmdIdempotent'] !== undefined) {
    if (typeof o['cmdIdempotent'] !== 'boolean') {
      throw unusable(file, 'field "cmdIdempotent" must be true or false');
    }
    out.cmdIdempotent = o['cmdIdempotent'];
  }
  for (const key of Object.keys(DEFAULT_LOG_SETTINGS).filter((k) => k !== 'cmdIdempotent' && k !== 'leftAside') as Exclude<keyof LogSettings, 'cmdIdempotent' | 'leftAside'>[]) {
    const value = o[key];
    if (value === undefined) {
      continue;
    }
    // a size in bytes goes past the bound of the durations
    const max = key === 'attachmentStoreMaxBytes' ? 100 * 1024 * 1024 * 1024 : MAX;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
      throw unusable(file, `field "${key}" must be a whole number from 0 to ${max}`);
    }
    out[key] = value;
  }
  if (out.backoffMaxMs < out.backoffMinMs) {
    throw unusable(file, 'backoffMaxMs must be >= backoffMinMs');
  }
  if (out.maxAttempts < 1) {
    throw unusable(file, 'maxAttempts must be >= 1');
  }
  if (out.resultHistory < 1) {
    throw unusable(file, 'resultHistory must be >= 1');
  }
  if (out.cmdTimeoutMs < 1 || out.cmdTimeoutMs > 24 * 3600 * 1000) {
    throw unusable(file, 'cmdTimeoutMs must be from 1 to 86400000');
  }
  if (out.cmdSuspendTickMs < 1 || out.cmdSuspendTickMs > out.cmdTimeoutMs) {
    throw unusable(file, 'cmdSuspendTickMs must be from 1 to cmdTimeoutMs');
  }
  if (out.cmdSuspendGapMs < 1 || out.cmdSuspendGapMs > 3600 * 1000) {
    throw unusable(file, 'cmdSuspendGapMs must be from 1 to 3600000');
  }
  if (out.cmdSlowPercent < 1 || out.cmdSlowPercent > 100) {
    throw unusable(file, 'cmdSlowPercent must be a whole number from 1 to 100');
  }
  for (const key of ['cmdMaxInputBytes', 'cmdMaxOutputBytes'] as const) {
    if (out[key] < 1 || out[key] > 1024 * 1024) {
      throw unusable(file, `${key} must be from 1 to 1048576`);
    }
  }
  // a command and a page travel in one log message, with room left for its certificate
  const messageRoom = LOG_MESSAGE_MAX_PAYLOAD_BYTES - 32 * 1024;
  const ranges: [keyof LogSettings, number, number][] = [
    ['maxCommandBytes', 0, messageRoom],
    ['pageBytes', 0, messageRoom],
    ['awaitProbeIntervalMs', 1, 3600 * 1000],
    ['awaitProbeMisses', 1, 1000],
    ['awaitCeilingSeconds', 1, MAX / 1000],
    ['awaitMaxReasonChars', 1, 4096],
    ['outcomeLifetimeSeconds', 1, MAX / 1000],
    ['awaitMaxRejectsPerSender', 1, 1_000_000],
    ['awaitMaxWatchers', 1, 10_000],
    ['attachmentKeepDays', 1, 3650],
  ];
  for (const [key, min, max] of ranges) {
    if ((out[key] as number) < min || (out[key] as number) > max) {
      throw unusable(file, `${key} must be a whole number from ${min} to ${max}`);
    }
  }
  return out;
}
