import { CORE_TARGET, dispatchInternal, parseInternalCall } from './internalCalls.js';
import { isOwnExtensionPage, type SenderLike } from './originGate.js';
import type { SignerCore } from './signerCore.js';
import { StoredStateError } from './storedState.js';

// The two doors, free of any chrome API (the glue passes what it has): the service worker for pages (`onMessageExternal`), the offscreen document for the
// extension's own pages (`onMessage`).

export interface WorkerDeps {
  ensureOffscreen: () => Promise<void>;
  /** Sends one internal call to the offscreen document and returns its reply. */
  forward: (call: unknown) => Promise<unknown>;
}

const unreachable = (e: unknown) => ({
  ok: false as const,
  code: 'internal' as const,
  message: `Key holder not running (${(e as Error).message}). Reload the extension at chrome://extensions.`,
});

/** Only the fields the BROWSER gave: nothing the page wrote about itself is a sender field (the message travels apart, untouched). */
export function describeSender(sender: SenderLike): SenderLike {
  const out: SenderLike = {};
  if (sender.id !== undefined) {
    out.id = sender.id;
  }
  if (sender.origin !== undefined) {
    out.origin = sender.origin;
  }
  if (sender.url !== undefined) {
    out.url = sender.url;
  }
  if (sender.frameId !== undefined) {
    out.frameId = sender.frameId;
  }
  return out;
}

export async function handleExternalAtWorker(sender: SenderLike, message: unknown, deps: WorkerDeps): Promise<unknown> {
  try {
    await deps.ensureOffscreen();
    return await deps.forward({ target: CORE_TARGET, op: 'external', sender: describeSender(sender), message });
  } catch (e) {
    return unreachable(e);
  }
}

/**
 * The popup's call: when nobody listens (the offscreen document does not exist yet: browser just started, or never asked by a page), asks the worker to create
 * it and sends the same call once more. Any other failure, and a second failure, reach the caller as they are.
 */
export async function callWithEnsure<T>(send: () => Promise<T>, ensure: () => Promise<void>): Promise<T> {
  let first: T;
  try {
    first = await send();
  } catch (e) {
    if (!/Receiving end does not exist/i.test((e as Error).message)) {
      throw e;
    }
    await ensure();
    return send();
  }
  // The worker itself listens (for the offscreen document and for pages), so with no offscreen document the send RESOLVES undefined instead of throwing
  // (proven in Chrome 158): same cure.
  if (first !== undefined) {
    return first;
  }
  await ensure();
  return send();
}

export type OffscreenAnswer = { handled: false } | { handled: true; reply: unknown };

export async function handleInternalAtOffscreen(core: SignerCore, sender: SenderLike, extensionId: string, raw: unknown): Promise<OffscreenAnswer> {
  if (typeof raw !== 'object' || raw === null || (raw as { target?: unknown }).target !== CORE_TARGET) {
    return { handled: false };
  }
  if (!isOwnExtensionPage(sender, extensionId)) {
    return { handled: true, reply: { ok: false, code: 'origin-not-allowed', message: 'only the pages of this extension may call the key holder' } };
  }
  const parsed = parseInternalCall(raw);
  if (!parsed.ok) {
    return { handled: true, reply: { ok: false, code: 'bad-request', message: parsed.message } };
  }
  try {
    return { handled: true, reply: await dispatchInternal(core, parsed.call) };
  } catch (e) {
    // An answer, never a closed channel: the popup would otherwise say that the key holder "did not answer" and hide the cause (damaged stored data, a bug).
    const damaged = e instanceof StoredStateError;
    return { handled: true, reply: { ok: false, code: damaged ? 'damaged-state' : 'internal', message: (e as Error).message } };
  }
}
