import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// `<configDir>/app-message-wake.json`: the ids of the queued app-messages sent with `--wake`, i.e. the ones the daemon may wake their addressee for when it
// delivers them later. WAKE IS OPT-IN: a message absent from the file never wakes anything (every record written before this file existed too). The outbox
// record itself belongs to machine-core and is signed, so this preference lives beside it. Ids are removed once the message left the outbox.
// A damaged file takes the SAFE side (nothing wakes) and says so: waking a machine by mistake is worse than a late delivery.

export const outboxWakeFile = (configDir: string): string => join(configDir, 'app-message-wake.json');

export interface WakeIds {
  ids: ReadonlySet<string>;
  /** Set when the file cannot be used: `ids` is then empty and the cause names the file and the fix. */
  problem: string | undefined;
}

export function readWake(configDir: string): WakeIds {
  const file = outboxWakeFile(configDir);
  if (!existsSync(file)) {
    return { ids: new Set(), problem: undefined };
  }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { v?: unknown; wake?: unknown };
    if (raw.v !== 1 || !Array.isArray(raw.wake) || !raw.wake.every((x) => typeof x === 'string')) {
      throw new Error('unexpected shape');
    }
    return { ids: new Set(raw.wake as string[]), problem: undefined };
  } catch (e) {
    return { ids: new Set(), problem: `${file} is unusable (${(e as Error).message}): no message wakes a machine until it is fixed. Delete it (the messages sent with --wake then no longer wake anything) or restore it` };
  }
}

const write = (configDir: string, ids: Iterable<string>): void => writeFileAtomic(outboxWakeFile(configDir), `${JSON.stringify({ v: 1, wake: [...ids] })}\n`, 0o600);

/** Under the lock: the daemon and the CLI both write this file. Throws, naming the file, when it is damaged (nothing is written over it). */
export function markWake(configDir: string, id: string): void {
  withFileLock(outboxWakeFile(configDir), () => {
    const current = readWake(configDir);
    if (current.problem !== undefined) {
      throw new Error(current.problem);
    }
    if (current.ids.has(id)) {
      return;
    }
    write(configDir, [...current.ids, id]);
  });
}

/** Forgets the ids that are not in `live` (the messages still in the outbox). A damaged or absent file is left alone. */
export function pruneWake(configDir: string, live: ReadonlySet<string>): void {
  if (!existsSync(outboxWakeFile(configDir))) {
    return;
  }
  withFileLock(outboxWakeFile(configDir), () => {
    const current = readWake(configDir);
    if (current.problem !== undefined) {
      return;
    }
    const kept = [...current.ids].filter((id) => live.has(id));
    if (kept.length !== current.ids.size) {
      write(configDir, kept);
    }
  });
}
