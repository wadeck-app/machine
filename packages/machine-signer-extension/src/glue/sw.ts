import { isOwnExtensionPage } from '../originGate.js';
import { handleExternalAtWorker } from '../routers.js';
import { parseStoredState, type StoredState } from '../storedState.js';
import { chromeApi } from './chromeTypes.js';

// Service worker: a stateless router. It can be stopped by Chrome at any time without losing the key (the key and every pending request live in the
// offscreen document). It holds NO secret and decides nothing about signing.

const api = chromeApi();
const STORAGE_KEY = 'machine-signer-state';
import { ATTENTION_TARGET, CORE_TARGET, ENSURE_TARGET, LOCK_STATE_TARGET, STORAGE_TARGET } from '../internalCalls.js';
import { lockAppearance } from '../lockIcon.js';

// The toolbar icon and tooltip follow the lock state (grey = locked or not paired). A failure is loud: the console names the cause, and the sender is told.
let lockStateSeen = false;
async function showLock(unlocked: boolean): Promise<void> {
  try {
    const manifest = api.runtime.getManifest();
    const look = lockAppearance(unlocked, manifest.version_name ?? manifest.version);
    await api.action.setIcon({ path: look.path });
    await api.action.setTitle({ title: look.title });
  } catch (e) {
    const message = `cannot show the lock state on the toolbar icon (${(e as Error).message}): reload the extension at chrome://extensions; if it persists, check that icons/locked-*.png exist in the extension folder (rebuild with scripts/build.mjs)`;
    console.error(`machine signer: ${message}`);
    throw new Error(message);
  }
}

// A request from a page must reach the human by itself. In order: the popup window is already open (it reads the new request within a second: open nothing), the
// toolbar popup, a small window with the same page (when Chrome refuses the popup: no focused browser window, no toolbar room), and only then the badge "1" with the
// reason on the console. The badge is cleared as soon as the request is answered (offscreen -> 'clear').
async function showSigningWindow(): Promise<void> {
  const url = api.runtime.getURL('popup.html');
  const open = (await api.runtime.getContexts({ contextTypes: ['POPUP', 'TAB'] })).filter(c => c.documentUrl?.startsWith(url) === true);
  if (open.length > 0) {
    const windowId = open[0]?.windowId;
    // Bring a window that sits behind the browser to the front; a failure here changes nothing (the window is open).
    if (typeof windowId === 'number') {
      await api.windows.update(windowId, { focused: true }).catch(() => {});
    }
    await api.action.setBadgeText({ text: '' });
    return;
  }
  let popupError: Error;
  try {
    await api.action.openPopup();
    await api.action.setBadgeText({ text: '' });
    return;
  } catch (e) {
    popupError = e as Error;
  }
  try {
    await api.windows.create({ url, type: 'popup', width: 420, height: 640, focused: true });
    await api.action.setBadgeText({ text: '' });
  } catch (e) {
    console.error(`machine signer: cannot open the signing window (toolbar popup: ${popupError.message}; window: ${(e as Error).message}). A request waits: click the Machine signer icon in the toolbar (the badge 1 says so), or reload the extension at chrome://extensions`);
    await api.action.setBadgeText({ text: '1' });
  }
}

// Worker start (browser start, or Chrome restarted the idle worker): the key holder knows the truth, ask it. A lock state message that arrives meanwhile wins.
async function showLockAtStart(): Promise<void> {
  let unlocked = false;
  try {
    await ensureOffscreen();
    const view = (await api.runtime.sendMessage({ target: CORE_TARGET, op: 'view' })) as { unlocked?: unknown } | undefined;
    if (typeof view?.unlocked !== 'boolean') {
      throw new Error(`the key holder answered ${JSON.stringify(view)?.slice(0, 80)} instead of a view`);
    }
    unlocked = view.unlocked;
  } catch (e) {
    console.error(`machine signer: cannot read the lock state at start (${(e as Error).message}): showing "locked". Reload the extension at chrome://extensions`);
  }
  if (lockStateSeen) {
    return;
  }
  await showLock(unlocked).catch(() => {});
}

let creating: Promise<void> | null = null;
async function ensureOffscreen(): Promise<void> {
  const existing = await api.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length > 0) {
    return;
  }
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
  if (typeof message !== 'object' || message === null) {
    return;
  }
  const m = message as { target?: unknown; op?: unknown; state?: unknown; reason?: unknown; unlocked?: unknown };
  if (m.target !== STORAGE_TARGET && m.target !== ATTENTION_TARGET && m.target !== ENSURE_TARGET && m.target !== LOCK_STATE_TARGET) {
    return;
  }
  if (!isOwnExtensionPage(sender, api.runtime.id)) {
    sendResponse({ ok: false, message: 'only the pages of this extension may use the worker' });
    return;
  }
  void (async () => {
    try {
      if (m.target === LOCK_STATE_TARGET) {
        if (typeof m.unlocked !== 'boolean') {
          throw new Error('lock state: "unlocked" must be a boolean');
        }
        lockStateSeen = true;
        await showLock(m.unlocked);
        sendResponse({ ok: true });
      } else if (m.target === ENSURE_TARGET) {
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
        if (m.op === 'clear') {
          await api.action.setBadgeText({ text: '' });
        } else {
          await showSigningWindow();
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


void showLockAtStart();
