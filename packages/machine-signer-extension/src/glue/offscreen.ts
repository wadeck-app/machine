import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { ATTENTION_TARGET, CORE_TARGET, STORAGE_TARGET } from '../internalCalls.js';
import { handleInternalAtOffscreen } from '../routers.js';
import { createSignerCore } from '../signerCore.js';
import { chromeApi } from './chromeTypes.js';

// The offscreen document: the core with the real clock, the real unlock and the storage of the worker. The unlocked key lives in this document's memory only.

const api = chromeApi();

async function viaWorker(target: string, payload: Record<string, unknown>): Promise<{ ok: boolean; value?: unknown; message?: string }> {
  const reply = (await api.runtime.sendMessage({ target, ...payload })) as { ok?: boolean; value?: unknown; message?: string } | undefined;
  if (reply === undefined || reply.ok !== true) throw new Error(reply?.message ?? 'the extension worker did not answer');
  return reply as { ok: boolean; value?: unknown };
}

const core = createSignerCore({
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
  extVersion: api.runtime.getManifest().version,
  newId: () => crypto.randomUUID(),
});

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  void handleInternalAtOffscreen(core, sender, api.runtime.id, message).then(answer => {
    if (answer.handled) sendResponse(answer.reply);
  });
  // Answered asynchronously only for what is ours: a message for another target is left to the other listeners.
  return typeof message === 'object' && message !== null && (message as { target?: unknown }).target === CORE_TARGET;
});
