import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { TOPIC_PATTERN } from '@wadeck-app/machine-core';
import type { AppliedCommand, LogApplier, LogService } from '../distributeTypes.js';
import { CMD_TOPIC, LOG_TOPICS } from './logService.js';

// EXTERNAL APPLIERS: a tool that lives in another program (task, flow, queue) handles a topic of the ordered log through a LOCAL executable. The mapping is
// <configDir>/log-appliers.json, written by the machine owner and never carried by the network (hard rules 3 and 4): a message never creates or changes an
// applier. For each decided command of the topic the daemon runs the executable ONCE (no shell, fixed argv, the command only on stdin), in log order (the log
// applies one command at a time), and reads one JSON line on stdout. Contract: .claude/specs/2026-12-25_ordered-log/tool-applier-contract.md.
//
//   { "v": 1, "defaultTimeoutMs": 30000, "maxInputBytes": 32768, "maxOutputBytes": 4096,
//     "appliers": { "<topic>": { "command": "<absolute path>", "args": ["fixed", "argv"], "timeoutMs": 30000 } } }

export interface ExternalApplierSettings {
  /** Time one run of a tool may take before it is killed and the command is recorded as failed (per tool: `timeoutMs`). */
  defaultTimeoutMs: number;
  /** Largest JSON given to the tool on stdin. */
  maxInputBytes: number;
  /** Largest stdout read from the tool; more is a malformed answer. */
  maxOutputBytes: number;
}

export const DEFAULT_EXTERNAL_APPLIER_SETTINGS: ExternalApplierSettings = { defaultTimeoutMs: 30_000, maxInputBytes: 32_768, maxOutputBytes: 4096 };

export interface ExternalApplierEntry {
  topic: string;
  command: string;
  args: string[];
  timeoutMs: number;
  maxInputBytes: number;
  maxOutputBytes: number;
}

export class ExternalAppliersError extends Error {
  /** The bare problem (no file name, no fix text), for the one-line report of `machine distribute applier check`. */
  readonly why: string;
  constructor(message: string, why: string = message) {
    super(message);
    this.why = why;
  }
}

export const externalAppliersFile = (configDir: string): string => join(configDir, 'log-appliers.json');

// Topics that already have an in-process applier or belong to the log itself.
const RESERVED = new Set<string>([...LOG_TOPICS, 'note', 'tally']);
const MAX_MS = 24 * 3600 * 1000;
const MAX_BYTES = 1024 * 1024;
const STDERR_CHARS = 200;
const ANSWER_TEXT_CHARS = 300;

const unusable = (file: string, why: string): ExternalAppliersError =>
  new ExternalAppliersError(
    `${file} cannot be used (${why}). Fix: edit the file named here, owner-written and never sent by the network: {"v": 1, "appliers": {"<topic>": {"command": "<absolute path of the executable>", "args": ["<fixed argv>"], "timeoutMs": <1..${MAX_MS}>}}}, optional top-level "defaultTimeoutMs", "maxInputBytes", "maxOutputBytes"; or delete the file to run no external applier`,
    why,
  );

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function whole(file: string, name: string, value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) throw unusable(file, `field "${name}" must be a whole number from 1 to ${max}`);
  return value;
}

/** The file as a JSON value; undefined when it does not exist; throws an `ExternalAppliersError` naming the file when it cannot be read or parsed. */
export function readApplierJson(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw unusable(file, e instanceof SyntaxError ? 'not valid JSON' : `cannot be read: ${(e as Error).message}`);
  }
}

/** The top level of the file (shape, version, settings) and the raw `appliers` object: the part every use of the file shares. */
export function validateApplierDocument(file: string, raw: unknown): { settings: ExternalApplierSettings; appliers: Record<string, unknown> } {
  if (!isObject(raw)) throw unusable(file, 'not an object');
  for (const key of Object.keys(raw)) if (!['v', 'defaultTimeoutMs', 'maxInputBytes', 'maxOutputBytes', 'appliers'].includes(key)) throw unusable(file, `unknown field "${key}"`);
  if (raw['v'] !== 1) throw unusable(file, 'field "v" must be 1');
  const d = DEFAULT_EXTERNAL_APPLIER_SETTINGS;
  const settings = {
    defaultTimeoutMs: raw['defaultTimeoutMs'] === undefined ? d.defaultTimeoutMs : whole(file, 'defaultTimeoutMs', raw['defaultTimeoutMs'], MAX_MS),
    maxInputBytes: raw['maxInputBytes'] === undefined ? d.maxInputBytes : whole(file, 'maxInputBytes', raw['maxInputBytes'], MAX_BYTES),
    maxOutputBytes: raw['maxOutputBytes'] === undefined ? d.maxOutputBytes : whole(file, 'maxOutputBytes', raw['maxOutputBytes'], MAX_BYTES),
  };
  const appliers = raw['appliers'];
  if (!isObject(appliers)) throw unusable(file, 'field "appliers" must be an object of topic to tool');
  return { settings, appliers };
}

/** One topic of the file: the single validation of an applier, used by the daemon at start, by `machine distribute applier add` and by `check`. The executable must exist and be a file. */
export function validateApplierTool(file: string, topic: string, tool: unknown, settings: ExternalApplierSettings): ExternalApplierEntry {
  if (!TOPIC_PATTERN.test(topic)) throw unusable(file, `topic "${topic}" must match ${String(TOPIC_PATTERN)}`);
  if (topic === CMD_TOPIC) throw unusable(file, `topic "${topic}" is reserved: it carries the replicated alias commands (D-LOG-12), applied by the daemon itself from its signed aliases and allow list. Fix: submit such a command with machine distribute -- <command>, and give a tool of your own another topic name`);
  if (RESERVED.has(topic)) throw unusable(file, `topic "${topic}" is reserved (the log itself or an in-process tool)`);
  if (!isObject(tool)) throw unusable(file, `"${topic}" must be an object`);
  for (const key of Object.keys(tool)) if (!['command', 'args', 'timeoutMs'].includes(key)) throw unusable(file, `unknown field "${key}" in "${topic}"`);
  const command = tool['command'];
  if (typeof command !== 'string' || !isAbsolute(command)) throw unusable(file, `"${topic}": "command" must be an absolute path (no search in PATH, no shell)`);
  if (!existsSync(command) || !statSync(command).isFile()) throw unusable(file, `"${topic}": the command ${command} does not exist or is not a file`);
  const args = tool['args'] ?? [];
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) throw unusable(file, `"${topic}": "args" must be a list of strings`);
  const timeoutMs = tool['timeoutMs'] === undefined ? settings.defaultTimeoutMs : whole(file, `${topic}.timeoutMs`, tool['timeoutMs'], MAX_MS);
  return { topic, command, args: args as string[], timeoutMs, maxInputBytes: settings.maxInputBytes, maxOutputBytes: settings.maxOutputBytes };
}

/** The whole document, every topic validated. */
export function validateExternalAppliers(file: string, raw: unknown): ExternalApplierEntry[] {
  const { settings, appliers } = validateApplierDocument(file, raw);
  return Object.entries(appliers).map(([topic, tool]) => validateApplierTool(file, topic, tool, settings));
}

/** The settings of log-appliers.json (timeout, input and output limits); the defaults when the file does not exist. Throws an `ExternalAppliersError` naming the file when it is not valid. Read at each use: no restart needed for these. */
export function readApplierSettings(configDir: string): ExternalApplierSettings {
  const file = externalAppliersFile(configDir);
  const raw = readApplierJson(file);
  return raw === undefined ? { ...DEFAULT_EXTERNAL_APPLIER_SETTINGS } : validateApplierDocument(file, raw).settings;
}

/** An empty list when the file does not exist; throws an `ExternalAppliersError` naming the file and the fix otherwise. The executables are checked here, at load. */
export function readExternalAppliers(configDir: string): ExternalApplierEntry[] {
  const file = externalAppliersFile(configDir);
  const raw = readApplierJson(file);
  return raw === undefined ? [] : validateExternalAppliers(file, raw);
}

// What the child sees: what a program needs to start, never the variables of the daemon (no secret, no passphrase, no token).
const ENV_KEYS = ['PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG'];
function minimalEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ENV_KEYS) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  return env;
}

/** The context of a command for the child, set by the daemon (never a secret): the same MACHINE_LOG_* variables as an alias command (cmdApplier.ts). */
export const logContext = (cmd: AppliedCommand): Record<string, string> => ({
  MACHINE_LOG_INDEX: String(cmd.index),
  MACHINE_LOG_PROPOSAL_ID: cmd.proposalId,
  MACHINE_LOG_AT: String(cmd.at),
  MACHINE_LOG_ORIGIN: cmd.origin,
  MACHINE_LOG_PROPOSER: cmd.proposer,
  MACHINE_LOG_SELF: cmd.self,
  MACHINE_LOG_CATCHUP: cmd.catchup ? '1' : '0',
});

// Child text is shown in a result: one line, no control character, bounded. It is never executed.
export const oneLine = (text: string, max: number): string => {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = first.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
};

interface ChildRun {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  overflow: boolean;
  spawnError?: string;
}

function runChild(e: ExternalApplierEntry, stdin: string, context: Record<string, string>): Promise<ChildRun> {
  return new Promise((resolve) => {
    const done: ChildRun = { code: null, stdout: '', stderr: '', timedOut: false, overflow: false };
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(done);
    };
    // shell: false and a fixed argv: the command text only ever travels on stdin
    const child = spawn(e.command, e.args, { shell: false, windowsHide: true, cwd: dirname(e.command), env: { ...minimalEnv(), ...context }, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      done.timedOut = true;
      child.kill();
      // a tool that ignores the kill must not block the log: the run is recorded as failed now
      setTimeout(finish, 1000).unref();
    }, e.timeoutMs);
    let outBytes = 0;
    child.stdout.on('data', (d: Buffer) => {
      outBytes += d.length;
      if (outBytes > e.maxOutputBytes) {
        if (!done.overflow) child.kill();
        done.overflow = true;
        return;
      }
      done.stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      if (done.stderr.length < 4096) done.stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      done.spawnError = err.message;
      finish();
    });
    child.on('close', (code) => {
      done.code = code;
      finish();
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(stdin);
  });
}

/** Parses the one JSON line a tool answers; a string is the problem, an object is the answer. */
function parseAnswer(stdout: string): { ok: true } | { ok: false; cause: string; fix: string } | string {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length !== 1) return `${lines.length} non-empty lines on stdout (expected exactly one JSON line)`;
  let v: unknown;
  try {
    v = JSON.parse(lines[0] as string);
  } catch {
    return 'the stdout line is not valid JSON';
  }
  if (!isObject(v) || typeof v['ok'] !== 'boolean') return 'the JSON line has no boolean "ok"';
  if (v['ok']) return { ok: true };
  if (typeof v['cause'] !== 'string' || typeof v['fix'] !== 'string') return '{"ok": false} needs string fields "cause" and "fix"';
  return { ok: false, cause: oneLine(v['cause'], ANSWER_TEXT_CHARS), fix: oneLine(v['fix'], ANSWER_TEXT_CHARS) };
}

export function externalApplier(e: ExternalApplierEntry): LogApplier {
  const fail = (why: string, fix: string): Error => new Error(`${why}. Fix: ${fix}`);
  return {
    // The contract (tool-applier-contract.md) requires a tool to be idempotent on proposalId: an index in flight at a crash is called again.
    idempotent: true,
    async apply(cmd: AppliedCommand): Promise<void> {
      if (cmd.topic !== e.topic) return;
      // `origin` is forgeable (tool-applier-contract.md section 8); `proposer` is authenticated by the ballot
      const input = JSON.stringify({ index: cmd.index, proposalId: cmd.proposalId, origin: cmd.origin, proposer: cmd.proposer, self: cmd.self, at: cmd.at, catchup: cmd.catchup, topic: cmd.topic, args: cmd.args });
      if (Buffer.byteLength(input) > e.maxInputBytes) {
        throw fail(`the command is ${Buffer.byteLength(input)} bytes, above maxInputBytes ${e.maxInputBytes} of log-appliers.json: the tool was not run`, 'raise maxInputBytes, or submit a smaller command (a reference instead of the data)');
      }
      const r = await runChild(e, input, logContext(cmd));
      const name = `external applier of "${e.topic}" (${e.command})`;
      if (r.spawnError !== undefined) throw fail(`${name} cannot be started: ${oneLine(r.spawnError, STDERR_CHARS)}`, 'check the "command" path and its permissions in log-appliers.json, then restart the daemon');
      if (r.timedOut) throw fail(`${name} timed out after ${e.timeoutMs} ms and was stopped`, 'make the tool answer faster, or raise "timeoutMs" for this topic in log-appliers.json');
      if (r.overflow) throw fail(`${name} wrote more than ${e.maxOutputBytes} bytes on stdout (malformed answer)`, 'the tool must print one short JSON line on stdout (logs go to stderr), or raise maxOutputBytes');
      if (r.code !== 0) {
        const first = oneLine(r.stderr, STDERR_CHARS);
        throw fail(`${name} failed with exit code ${String(r.code)}${first === '' ? ' (nothing on stderr)' : `: ${first}`}`, 'read the log of the tool on this machine; the command stays recorded as failed here and the log goes on');
      }
      const answer = parseAnswer(r.stdout);
      if (typeof answer === 'string') throw fail(`${name} gave a malformed answer (${answer})`, 'the tool must print {"ok": true} or {"ok": false, "cause": "...", "fix": "..."} as ONE line on stdout');
      if (!answer.ok) throw new Error(`${name} refused the command: ${answer.cause}. Fix: ${answer.fix}`);
    },
  };
}

/** The one line the daemon wiring calls once the log service exists. Throws (daemon start fails, naming the file) when log-appliers.json is not valid. */
export function registerExternalAppliers(service: LogService, configDir: string): ExternalApplierEntry[] {
  const entries = readExternalAppliers(configDir);
  for (const e of entries) {
    try {
      service.registerApplier(e.topic, externalApplier(e));
    } catch (err) {
      throw new ExternalAppliersError(`${externalAppliersFile(configDir)}: ${(err as Error).message}. Fix: remove the topic "${e.topic}" from log-appliers.json or from the code that registers it`);
    }
  }
  return entries;
}
