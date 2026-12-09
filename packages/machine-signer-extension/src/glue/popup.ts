import { CORE_TARGET } from '../internalCalls.js';
import { createPopup, type PopupActions } from '../popupView.js';
import type { CallResult, PopupView } from '../signerCore.js';
import { chromeApi } from './chromeTypes.js';

// The popup: draws the view of the core and sends what the human did. It is the ONLY place where a passphrase is typed.

const api = chromeApi();

async function call<T>(op: string, fields: Record<string, unknown> = {}): Promise<T> {
  const reply = (await api.runtime.sendMessage({ target: CORE_TARGET, op, ...fields })) as T | undefined;
  if (reply === undefined) throw new Error('the key holder did not answer: reload the extension from chrome://extensions');
  return reply;
}

const actions: PopupActions = {
  unlock: passphrase => call<CallResult>('unlock', { passphrase }),
  lockNow: () => call<CallResult>('lockNow'),
  extend: () => call<CallResult>('extend'),
  setKeep: choice => call<CallResult>('setKeep', { choice }),
  addCustomMinutes: text => call<CallResult>('addCustomMinutes', { text }),
  removeCustomMinutes: minutes => call<CallResult>('removeCustomMinutes', { minutes }),
  setSignOnly: (value, passphrase) => call<CallResult>('setSignOnly', { value, ...(passphrase !== undefined && passphrase !== '' ? { passphrase } : {}) }),
  approve: args => call<CallResult>('approve', args),
  approvePair: args => call<CallResult>('approvePair', args),
  refuse: id => call<CallResult>('refuse', { id }),
  showFull: id => call<CallResult>('showFull', { id }),
};

const root = document.getElementById('app');
if (root === null) throw new Error('popup.html has no #app element: rebuild the extension');
const popup = createPopup(document, root, actions);

async function refresh(): Promise<void> {
  try {
    popup.update(await call<PopupView>('view'));
  } catch (e) {
    popup.fail(`The key holder is not reachable (${(e as Error).message}). Reload the extension from chrome://extensions, then reopen this window.`);
  }
}
popup.onRefresh(refresh);
void refresh();
setInterval(() => void refresh(), 1000);
