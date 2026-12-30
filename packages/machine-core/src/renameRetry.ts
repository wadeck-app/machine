// Windows refuses a rename while another process holds the file (a scanner, an editor, a reader): these answers can pass.
const TRANSIENT_RENAME_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EBUSY']);
// 10 attempts, pauses of 20 ms doubling up to 200 ms: about 1.3 s in total.
const RENAME_ATTEMPTS = 10;

const sleep = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * `rename` (given by the caller: this package does no file I/O) that waits out a file held for a moment. After the last attempt the error names the file and the fix;
 * it has no `code`, so that a caller with its own retry does not repeat this one.
 */
export function retryRename(rename: (from: string, to: string) => void, from: string, to: string): void {
  let delay = 20;
  for (let attempt = 1; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      const { code, message } = e as { code?: string; message: string };
      if (code === undefined || !TRANSIENT_RENAME_CODES.has(code)) {
        throw e;
      }
      if (attempt >= RENAME_ATTEMPTS) {
        throw new Error(`cannot replace ${to}: rename still failing with ${code} after ${attempt} attempts (${message}): check the permissions of the file and its folder, close any program that holds it (editor, virus scanner, backup tool), then run the command again`, { cause: e });
      }
      sleep(delay);
      delay = Math.min(200, delay * 2);
    }
  }
}
