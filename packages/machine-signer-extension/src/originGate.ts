// Who may talk to the signer. Pure: the glue hands over what Chrome says about the sender (never what the message says about itself).
// The manifest `externally_connectable` list is a filter, not the gate (spec browser-signer-extension.md section 5): every message is checked here,
// and `sender.origin` is no authenticator on localhost (review H8): it only decides WHICH origin is shown and remembered; the click is the gate.

export interface SenderLike {
  id?: string;
  origin?: string;
  url?: string;
  frameId?: number;
}

export type SenderCheck = { ok: true; origin: string } | { ok: false; code: 'origin-not-allowed'; message: string };

const WEB_ORIGIN = /^https?:\/\/[^/?#\s]+$/;

export function checkSender(sender: SenderLike): SenderCheck {
  const origin = sender.origin;
  if (typeof origin !== 'string' || !WEB_ORIGIN.test(origin)) {
    return { ok: false, code: 'origin-not-allowed', message: 'the browser did not give a web origin (http or https) for this message: only a page of a web address can ask this extension to sign' };
  }
  if (sender.frameId !== 0) {
    return { ok: false, code: 'origin-not-allowed', message: 'the message did not come from the top frame of the page (an embedded frame, or a sender the browser did not describe): open the machine page itself, not inside another page' };
  }
  return { ok: true, origin };
}

/** The origins this extension was paired with: an exact match, scheme and port included. */
export function isOriginPaired(origin: string, pairedOrigins: readonly string[]): boolean {
  return pairedOrigins.includes(origin);
}

/** A page of THIS extension (popup, offscreen document), the only senders of the internal operations. A web page never has an extension id. */
export function isOwnExtensionPage(sender: SenderLike, extensionId: string): boolean {
  return sender.id === extensionId && typeof sender.url === 'string' && sender.url.startsWith(`chrome-extension://${extensionId}/`);
}
