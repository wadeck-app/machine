import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { ATTENTION_TARGET, CORE_TARGET, LOCK_STATE_TARGET, STORAGE_TARGET } from '../internalCalls.js';
import { handleInternalAtOffscreen } from '../routers.js';
import { isOwnExtensionPage } from '../originGate.js';
import { createSignerCore, type SignerCore } from '../signerCore.js';
import { chromeApi } from './chromeTypes.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// The offscreen document: the core with the real clock, the real unlock and the storage of the worker. The unlocked key lives in this document's memory only.

const api = chromeApi();
// Injected by scripts/build.mjs (esbuild define): an offscreen document has NO chrome.runtime.getManifest (proven in Chrome 158), only messaging.
declare const __EXTENSION_VERSION__: unknown;

async function viaWorker(target: string, payload: Record<string, unknown>): Promise<{ ok: boolean; value?: unknown; message?: string }> {
  const reply = (await api.runtime.sendMessage({ target, ...payload })) as { ok?: boolean; value?: unknown; message?: string } | undefined;
  if (reply === undefined || reply.ok !== true) {
    throw new Error(reply?.message ?? 'the extension worker did not answer');
  }
  return reply as { ok: boolean; value?: unknown };
}

function startCore(): SignerCore {
  if (typeof __EXTENSION_VERSION__ !== 'string') {
    throw new Error('the build did not give the extension version: rebuild with scripts/build.mjs');
  }
  return createSignerCore({
    clock: { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) },
    storage: {
      load: async () => (await viaWorker(STORAGE_TARGET, { op: 'load' })).value,
      save: async state => {
        await viaWorker(STORAGE_TARGET, { op: 'save', state });
      },
    },
    unlockKey: (file, passphrase) => unlockAdminKey(file, passphrase, { extractable: false }),
    requestAttention: () => {
      void viaWorker(ATTENTION_TARGET, { op: 'open' }).catch(() => {});
    },
    clearAttention: () => {
      void viaWorker(ATTENTION_TARGET, { op: 'clear' }).catch(() => {});
    },
    // The worker shows it on the toolbar icon. A failure is loud: the lock itself already happened, only its display is wrong.
    onLockState: unlocked => {
      void viaWorker(LOCK_STATE_TARGET, { unlocked }).catch((e: Error) => console.error(`machine signer: the toolbar icon was not updated (${getErrorMessage(e)}). Reload the extension at chrome://extensions`));
    },
    extVersion: __EXTENSION_VERSION__,
    newId: () => crypto.randomUUID(),
  });
}

// The listener is ALWAYS registered, even when the core failed to start: a missing listener reads as "Receiving end does not exist" and hides the cause.
let core: SignerCore | undefined;
let startError: Error | undefined;
try {
  core = startCore();
} catch (e) {
  startError = e as Error;
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (core === undefined) {
    if (typeof message !== 'object' || message === null || (message as { target?: unknown }).target !== CORE_TARGET) {
      return;
    }
    sendResponse(
      isOwnExtensionPage(sender, api.runtime.id)
        ? { ok: false, code: 'internal', message: `Key holder failed to start (${startError?.message}). Fix it, then reload the extension at chrome://extensions.` }
        : { ok: false, code: 'origin-not-allowed', message: 'only the pages of this extension may call the key holder' },
    );
    return;
  }
  void handleInternalAtOffscreen(core, sender, api.runtime.id, message).then(answer => {
    if (answer.handled) {
      sendResponse(answer.reply);
    }
  });
  // Answered asynchronously only for what is ours: a message for another target is left to the other listeners.
  return typeof message === 'object' && message !== null && (message as { target?: unknown }).target === CORE_TARGET;
});
