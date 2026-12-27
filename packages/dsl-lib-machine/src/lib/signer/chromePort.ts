import type { PageMessage } from '@wadeck-app/machine-webcrypto';
import { PortError, detectVia, withTimeout, type ExtensionPort, type SendOptions } from './port.js';

// The real port: `chrome.runtime.sendMessage(extensionId, message, callback)` of a page that the extension lists in `externally_connectable` (spec section 11).
//
// UNVERIFIED (spec section 11, spike item): the exact failure signals. What this code assumes, each branch named so a wrong guess is a one-line fix:
//   - a page no extension targets has no `chrome.runtime.sendMessage`            -> `no-chrome-runtime` (absent)
//   - the extension is missing or disabled: `lastError` "Could not establish connection. Receiving end does not exist."   -> `no-extension` (absent)
//   - the extension does not list this origin: a `lastError` that mentions it is not allowed / not externally connectable   -> `origin-not-allowed` (absent)
//   - ANY other `lastError`, a synchronous throw (bad id), no reply at all, a timeout   -> `chrome-error` / `bad-reply` / `timeout` (unknown: said loudly, never taken for absent or present)

/** The part of `chrome` this port uses (so a test passes a plain object). */
export interface ChromeLike {
  runtime?: {
    sendMessage?: (extensionId: string, message: unknown, callback: (reply: unknown) => void) => void;
    lastError?: { message?: string } | undefined;
  };
}

const NOT_THERE = /receiving end does not exist|could not establish connection|extension not found|no such extension/i;
const NOT_ALLOWED = /not allowed|not externally connectable|externally_connectable|not permitted|origin/i;

export function createChromePort(extensionId: string | undefined, chromeLike: ChromeLike | undefined): ExtensionPort {
  const port: ExtensionPort = {
    send(message: PageMessage, options: SendOptions = {}): Promise<unknown> {
      const runtime = chromeLike?.runtime;
      if (runtime === undefined || typeof runtime.sendMessage !== 'function') {
        return Promise.reject(new PortError('no-chrome-runtime'));
      }
      if (extensionId === undefined || extensionId === '') {
        return Promise.reject(new PortError('no-extension-id'));
      }
      const sendMessage = runtime.sendMessage;
      const reached = new Promise<unknown>((resolve, reject) => {
        try {
          sendMessage.call(runtime, extensionId, message, (reply: unknown) => {
            // Read in the callback: an unread lastError is reported by Chrome as an unchecked error.
            const failure = runtime.lastError?.message;
            if (failure !== undefined) {
              if (NOT_THERE.test(failure)) {
                reject(new PortError('no-extension', failure));
              } else if (NOT_ALLOWED.test(failure)) {
                reject(new PortError('origin-not-allowed', failure));
              } else {
                reject(new PortError('chrome-error', failure));
              }
              return;
            }
            if (reply === undefined) {
              reject(new PortError('bad-reply', 'no reply and no error'));
              return;
            }
            resolve(reply);
          });
        } catch (e) {
          reject(new PortError('chrome-error', (e as Error).message));
        }
      });
      return withTimeout(reached, options.timeoutMs);
    },
    detect: () => detectVia(port),
  };
  return port;
}
