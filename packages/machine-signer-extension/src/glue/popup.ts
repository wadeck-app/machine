import { CORE_TARGET, ENSURE_TARGET } from '../internalCalls.js';
import { callWithEnsure } from '../routers.js';
import { createPopup, type PopupActions } from '../popupView.js';
import type { CallResult, PopupView } from '../signerCore.js';
import { chromeApi } from './chromeTypes.js';

// The popup: draws the view of the core and sends what the human did. It is the ONLY place where a passphrase is typed.

const api = chromeApi();
// The readable CalVer the build put in the manifest (version_name); the numeric manifest version is the fallback of a build that has none.
const manifest = api.runtime.getManifest();
const version = manifest.version_name ?? manifest.version;

async function call<T>(op: string, fields: Record<string, unknown> = {}): Promise<T> {
  const reply = (await callWithEnsure(
    () => api.runtime.sendMessage({ target: CORE_TARGET, op, ...fields }),
    async () => {
      const answer = (await api.runtime.sendMessage({ target: ENSURE_TARGET })) as { ok?: boolean; message?: string } | undefined;
      if (answer?.ok !== true) {
        throw new Error(answer?.message ?? 'the extension worker did not answer');
      }
    },
  )) as T | undefined;
  if (reply === undefined) {
    throw new Error('the key holder did not answer');
  }
  return reply;
}

const actions: PopupActions = {
  unlock: passphrase => call<CallResult>('unlock', { passphrase }),
  lockNow: () => call<CallResult>('lockNow'),
  extend: minutes => call<CallResult>('extend', { minutes }),
  setKeep: choice => call<CallResult>('setKeep', { choice }),
  addCustomMinutes: text => call<CallResult>('addCustomMinutes', { text }),
  removeCustomMinutes: minutes => call<CallResult>('removeCustomMinutes', { minutes }),
  setSignOnly: (value, passphrase) => call<CallResult>('setSignOnly', { value, ...(passphrase !== undefined && passphrase !== '' ? { passphrase } : {}) }),
  approve: args => call<CallResult>('approve', args),
  approvePair: args => call<CallResult>('approvePair', args),
  refuse: id => call<CallResult>('refuse', { id }),
  showFull: id => call<CallResult>('showFull', { id }),
  reset: (scope, confirmed) => call<CallResult>('reset', { scope, confirmed }),
};

const root = document.getElementById('app');
if (root === null) {
  throw new Error('popup.html has no #app element: rebuild the extension');
}
const popup = createPopup(document, root, actions, { version });

async function refresh(): Promise<void> {
  try {
    const reply = await call<PopupView | { ok: false; code: string; message: string }>('view');
    if ('ok' in reply && reply.ok === false) {
      // The core answered with a refusal (damaged stored data, a fault): said as it is, with the way out when there is one.
      popup.fail(reply.message, { erase: reply.code === 'damaged-state' });
      return;
    }
    popup.update(reply as PopupView);
  } catch (e) {
    popup.fail(`The key holder is not reachable (${(e as Error).message}). Reload the extension at chrome://extensions (this window is version ${version}), then reopen this window.`);
  }
}
popup.onRefresh(refresh);
void refresh();
setInterval(() => void refresh(), 250);
