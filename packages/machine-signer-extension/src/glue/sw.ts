import { isOwnExtensionPage } from '../originGate.js';
import { handleExternalAtWorker } from '../routers.js';
import { parseStoredState, type StoredState } from '../storedState.js';
import { chromeApi } from './chromeTypes.js';

// Service worker: a stateless router. It can be stopped by Chrome at any time without losing the key (the key and every pending request live in the
// offscreen document). It holds NO secret and decides nothing about signing.

const api = chromeApi();
const STORAGE_KEY = 'machine-signer-state';
import { ATTENTION_TARGET, ENSURE_TARGET, STORAGE_TARGET } from '../internalCalls.js';

let creating: Promise<void> | null = null;
async function ensureOffscreen(): Promise<void> {
  const existing = await api.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length > 0) return;
  creating ??= api.offscreen
    .createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'Holds the unlocked, non-extractable signing key in memory between the pages of the browser.' })
    .finally(() => {
      creating = null;
    });
  await creating;
}

api.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  // While a human reads the popup, the worker must stay alive: an extension API call restarts its idle timer (Chrome 110+, UNVERIFIED here).
  const keepAlive = setInterval(() => void api.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }), 20_000);
  void handleExternalAtWorker(sender, message, { ensureOffscreen, forward: call => api.runtime.sendMessage(call) })
    .then(sendResponse)
    .finally(() => clearInterval(keepAlive));
  return true;
});

// The offscreen document has no `chrome.storage`: it asks the worker, which accepts only its own extension's pages and only a state that parses.
api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (typeof message !== 'object' || message === null) return;
  const m = message as { target?: unknown; op?: unknown; state?: unknown; reason?: unknown };
  if (m.target !== STORAGE_TARGET && m.target !== ATTENTION_TARGET && m.target !== ENSURE_TARGET) return;
  if (!isOwnExtensionPage(sender, api.runtime.id)) {
    sendResponse({ ok: false, message: 'only the pages of this extension may use the worker' });
    return;
  }
  void (async () => {
    try {
      if (m.target === ENSURE_TARGET) {
        await ensureOffscreen();
        sendResponse({ ok: true });
      } else if (m.target === STORAGE_TARGET && m.op === 'load') {
        const stored = await api.storage.local.get(STORAGE_KEY);
        sendResponse({ ok: true, value: stored[STORAGE_KEY] });
      } else if (m.target === STORAGE_TARGET && m.op === 'save') {
        const state: StoredState = parseStoredState(m.state);
        await api.storage.local.set({ [STORAGE_KEY]: state });
        sendResponse({ ok: true });
      } else if (m.target === ATTENTION_TARGET) {
        // Opening the popup may be refused (it may need a user gesture: UNVERIFIED). Then the badge says a request waits: never silent.
        try {
          await api.action.openPopup();
          await api.action.setBadgeText({ text: '' });
        } catch {
          await api.action.setBadgeText({ text: '1' });
        }
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, message: 'unknown worker operation' });
      }
    } catch (e) {
      sendResponse({ ok: false, message: (e as Error).message });
    }
  })();
  return true;
});

