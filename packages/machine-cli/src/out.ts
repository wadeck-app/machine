// The central output API of the CLI: what a command says (stdout), warns and fails (stderr), and keeps for diagnosis
// (detail: the daily log only, mirrored on stderr with --verbose). Pure: every sink is injected.

import { nextBlock, type NextStep } from './nextBlock.js';

export interface OutDeps {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Writes one line in logs/<day>.ndjson (redacted there). */
  detail: (text: string) => void;
  /** The log file `[fail]` points to; undefined when no log is open (help, version): the Details line is then omitted. */
  logPath: string | undefined;
  /** --verbose: detail() is also shown on stderr. */
  verbose: boolean;
  /** --json: result() prints the document instead of the text. */
  json: boolean;
}

export interface Out {
  /** One line on stdout. */
  say: (line: string) => void;
  /** The outcome of the command: the JSON document with --json, else `text` (printed as is). */
  result: (value: unknown, text: string) => void;
  /** The `Next:` block (nextBlock.ts format). */
  next: (steps: readonly NextStep[], title?: string) => void;
  /** `[warn] <cause>` and `Fix: <fix>` on stderr. */
  warn: (cause: string, fix?: string) => void;
  /** A wait has started or goes on: one `[info]` line on stderr (stdout stays the result). */
  progress: (line: string) => void;
  /** Log only; also `[detail] <text>` on stderr with --verbose. */
  detail: (text: string) => void;
  /** `[fail] <cause>`, `Fix: <fix>`, `Details: <log path>` on stderr; returns `exit` so a caller can `return out.fail(...)`. */
  fail: (cause: string, fix: string, exit: number) => number;
}

export function createOut(d: OutDeps): Out {
  return {
    say: (line) => d.stdout(`${line}\n`),
    result: (value, text) => d.stdout(d.json ? `${JSON.stringify(value, null, 2)}\n` : text),
    next: (steps, title) => d.stdout(nextBlock(steps, title)),
    warn: (cause, fix) => d.stderr(`[warn] ${cause}\n${fix === undefined ? '' : `Fix: ${fix}\n`}`),
    progress: (line) => d.stderr(`[info] ${line}\n`),
    detail: (text) => {
      d.detail(text);
      if (d.verbose) {
        d.stderr(`[detail] ${text}\n`);
      }
    },
    fail: (cause, fix, exit) => {
      d.stderr(`[fail] ${cause}\nFix: ${fix}\n${d.logPath === undefined ? '' : `Details: ${d.logPath}\n`}`);
      return exit;
    },
  };
}
