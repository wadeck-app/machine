import type { SenderLike } from './originGate.js';
import type { SignerCore } from './signerCore.js';

// The operations the popup (and the service worker, for pages) ask of the core. Strict: an exact set of fields per operation. The messages travel between
// pages of THIS extension only (the glue checks `sender` with isOwnExtensionPage); a passphrase rides only in `unlock`, `approve`, `approvePair` and
// `setSignOnly`, typed in the popup, and a refusal never repeats a value it was given.

export const CORE_TARGET = 'machine-signer-core';
/** Offscreen document to worker: storage (the document has no chrome.storage) and "show the popup". */
export const STORAGE_TARGET = 'machine-signer-storage';
export const ATTENTION_TARGET = 'machine-signer-attention';
/** Offscreen document to worker: the lock state changed (`unlocked: boolean`), the worker shows it on the toolbar icon. */
export const LOCK_STATE_TARGET = 'machine-signer-lock-state';
/** Popup to worker: "make sure the offscreen document exists" (it is gone after a browser restart, and only a page message created it before). */
export const ENSURE_TARGET = 'machine-signer-ensure';

export type InternalCall =
  | { op: 'view' }
  | { op: 'lockNow' }
  | { op: 'extend'; minutes?: number }
  | { op: 'unlock'; passphrase: string }
  | { op: 'setKeep'; choice: string }
  | { op: 'addCustomMinutes'; text: string }
  | { op: 'removeCustomMinutes'; minutes: number }
  | { op: 'setSignOnly'; value: boolean; passphrase?: string }
  | { op: 'approve'; id: string; digest: string; passphrase?: string }
  | { op: 'approvePair'; id: string; keyFile?: string; passphrase: string; typedKeyId: string; enableSignOnly: boolean }
  | { op: 'refuse'; id: string }
  | { op: 'showFull'; id: string }
  | { op: 'reset'; scope: string; confirmed: boolean }
  | { op: 'external'; sender: SenderLike; message: unknown };

type Kind = 'string' | 'number' | 'boolean';
const SPEC: Record<InternalCall['op'], { required: Record<string, Kind>; optional: Record<string, Kind> }> = {
  view: { required: {}, optional: {} },
  lockNow: { required: {}, optional: {} },
  extend: { required: {}, optional: { minutes: 'number' } },
  unlock: { required: { passphrase: 'string' }, optional: {} },
  setKeep: { required: { choice: 'string' }, optional: {} },
  addCustomMinutes: { required: { text: 'string' }, optional: {} },
  removeCustomMinutes: { required: { minutes: 'number' }, optional: {} },
  setSignOnly: { required: { value: 'boolean' }, optional: { passphrase: 'string' } },
  approve: { required: { id: 'string', digest: 'string' }, optional: { passphrase: 'string' } },
  approvePair: { required: { id: 'string', passphrase: 'string', typedKeyId: 'string', enableSignOnly: 'boolean' }, optional: { keyFile: 'string' } },
  refuse: { required: { id: 'string' }, optional: {} },
  showFull: { required: { id: 'string' }, optional: {} },
  reset: { required: { scope: 'string', confirmed: 'boolean' }, optional: {} },
  external: { required: {}, optional: {} },
};

export type ParsedCall = { ok: true; call: InternalCall } | { ok: false; message: string };

const no = (message: string): ParsedCall => ({ ok: false, message });

export function parseInternalCall(raw: unknown): ParsedCall {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return no('internal call: not an object');
  }
  const m = raw as Record<string, unknown>;
  if (m.target !== CORE_TARGET) {
    return no(`internal call: "target" must be "${CORE_TARGET}"`);
  }
  const op = m.op;
  if (typeof op !== 'string' || !Object.hasOwn(SPEC, op)) {
    return no('internal call: unknown operation: update the extension (popup and worker are from different versions)');
  }
  const spec = SPEC[op as InternalCall['op']];
  if (op === 'external') {
    const sender = m.sender;
    if (typeof sender !== 'object' || sender === null || Array.isArray(sender)) {
      return no('internal call external: "sender" must be an object');
    }
    for (const key of Object.keys(m)) if (!['target', 'op', 'sender', 'message'].includes(key)) {
      return no(`internal call external: unexpected field "${key.slice(0, 30)}"`);
    }
    return { ok: true, call: { op: 'external', sender: sender as SenderLike, message: m.message } };
  }
  const allowed = new Set(['target', 'op', ...Object.keys(spec.required), ...Object.keys(spec.optional)]);
  for (const key of Object.keys(m)) if (!allowed.has(key)) {
    return no(`internal call ${op}: unexpected field "${key.slice(0, 30)}"`);
  }
  const out: Record<string, unknown> = { op };
  for (const [field, kind] of Object.entries(spec.required)) {
    if (typeof m[field] !== kind) {
      return no(`internal call ${op}: "${field}" must be a ${kind}`);
    }
    out[field] = m[field];
  }
  for (const [field, kind] of Object.entries(spec.optional)) {
    if (m[field] === undefined) {
      continue;
    }
    if (typeof m[field] !== kind) {
      return no(`internal call ${op}: "${field}" must be a ${kind}`);
    }
    out[field] = m[field];
  }
  return { ok: true, call: out as InternalCall };
}

export async function dispatchInternal(core: SignerCore, call: InternalCall): Promise<unknown> {
  switch (call.op) {
    case 'view':
      return core.view();
    case 'lockNow':
      return core.lockNow();
    case 'extend':
      return call.minutes === undefined ? core.extend() : core.extend(call.minutes);
    case 'unlock':
      return core.unlock(call.passphrase);
    case 'setKeep':
      return core.setKeep(call.choice);
    case 'addCustomMinutes':
      return core.addCustomMinutes(call.text);
    case 'removeCustomMinutes':
      return core.removeCustomMinutes(call.minutes);
    case 'setSignOnly':
      return core.setSignOnly(call.value, call.passphrase);
    case 'approve':
      return core.approve({ id: call.id, digest: call.digest, ...(call.passphrase !== undefined ? { passphrase: call.passphrase } : {}) });
    case 'approvePair':
      return core.approvePair({ id: call.id, passphrase: call.passphrase, typedKeyId: call.typedKeyId, enableSignOnly: call.enableSignOnly, ...(call.keyFile !== undefined ? { keyFile: call.keyFile } : {}) });
    case 'refuse':
      return core.refuse(call.id);
    case 'reset':
      return core.reset(call.scope as 'unpair' | 'erase', call.confirmed);
    case 'showFull':
      return core.showFull(call.id);
    case 'external':
      return core.handleExternal(call.sender, call.message);
  }
}
