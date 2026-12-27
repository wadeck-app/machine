import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripControl } from './cliLog.js';

// The diagnostic log of `machine join` and `machine join --via`: one timestamped line per step (scan, connect, fingerprint, PIN length, proof, answer, close, Ctrl-C), so that a failure
// is diagnosed from the file and never from an error somebody copied. Never a PIN (only its length), never a key, a passphrase or a pairing code. It sits in the config directory, not in the
// folder of the secrets: it holds nothing secret.

export const JOIN_LOG_FILE = 'join.log';
/** Past this size the oldest lines are dropped. */
export const JOIN_LOG_MAX_BYTES = 256 * 1024;
const JOIN_LOG_KEEP_BYTES = 128 * 1024;

export interface JoinLogFs {
  append: (path: string, text: string) => void;
  read: (path: string) => string;
  write: (path: string, text: string) => void;
}
const realFs: JoinLogFs = { append: (p, t) => appendFileSync(p, t, 'utf8'), read: (p) => readFileSync(p, 'utf8'), write: (p, t) => writeFileSync(p, t, 'utf8') };

export interface JoinLog {
  /** Where the lines go (printed after "Details:" in the failure messages). */
  path: string;
  line: (text: string) => void;
}

export function createJoinLog(o: { configDir: string; now: () => Date; fs?: JoinLogFs; /** Called once, with the cause and the fix, when the file cannot be written. */ onError?: (message: string) => void }): JoinLog {
  const fs = o.fs ?? realFs;
  const path = join(o.configDir, JOIN_LOG_FILE);
  let reported = false;
  return {
    path,
    line: (text) => {
      try {
        fs.append(path, `${o.now().toISOString()} ${stripControl(text)}\n`);
        const current = fs.read(path);
        if (current.length > JOIN_LOG_MAX_BYTES) {
          const tail = current.slice(-JOIN_LOG_KEEP_BYTES);
          fs.write(path, tail.slice(tail.indexOf('\n') + 1));
        }
      } catch (e) {
        if (reported) {
          return;
        }
        reported = true;
        o.onError?.(`${JOIN_LOG_FILE} could not be written (${(e as Error).message}): the join goes on without it. Check the permissions of ${o.configDir}`);
      }
    },
  };
}

export type JoinLogTail = { ok: true; path: string; text: string } | { ok: false; message: string };

/** The last `lines` lines of the log, oldest first. */
export function readJoinLogTail(configDir: string, lines: number, fs: JoinLogFs = realFs): JoinLogTail {
  const path = join(configDir, JOIN_LOG_FILE);
  let content: string;
  try {
    content = fs.read(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: false, message: `no join log yet: ${path} is written by \`machine join\` and \`machine join --via\`, one line per step. Run one of them first` };
    }
    return { ok: false, message: `${path} could not be read (${(e as Error).message}): check its permissions` };
  }
  const all = content.split('\n').filter((l) => l !== '');
  return { ok: true, path, text: `${all.slice(-lines).join('\n')}\n` };
}
