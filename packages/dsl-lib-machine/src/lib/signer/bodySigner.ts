import { SIGNER_PROTOCOL_VERSION, canonicalize, isSignerDomain, verifyBody, type BodySigner, type Json, type SignReply, type SignedBody } from '@wadeck-app/machine-webcrypto';
import { PortError, type ExtensionPort } from './port.js';

// The page side of ONE signature: the page proposes `{ domain, body }`, the extension shows it, a human clicks in its popup, the signature comes back and is
// checked here against the admin key this machine pinned. The page never holds a key or a passphrase on this route.

/** A signature waits for a human in a popup: long, but not forever. */
export const SIGN_TIMEOUT_MS = 120_000;

export type SignerErrorCode = 'unknown-domain' | 'absent' | 'unreachable' | 'timeout' | 'declined' | 'busy' | 'rejected' | 'bad-reply' | 'bad-signature' | 'body-changed';

/** Every failure of the route says what happened and what to do; `nothingSigned` is always true here (the documents are posted after, never before). */
export class SignerError extends Error {
  constructor(
    readonly code: SignerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SignerError';
  }
}

export const NOTHING_SIGNED = 'Nothing was signed.';

export interface SignerIdentity {
  /** The admin key this machine pinned: the signature must verify with it. */
  adminKeyId: string;
  adminPublicKey: string;
  /** Text shown by the extension apart, as "from the page, untrusted". */
  label?: string;
  timeoutMs?: number;
}

function portFailure(e: unknown): SignerError {
  if (e instanceof PortError) {
    if (e.code === 'timeout') {
      return new SignerError('timeout', `The extension did not answer in time (nobody clicked Sign or Refuse in its window, or the window is hidden behind another one). Open the extension window, or ask again. ${NOTHING_SIGNED}`);
    }
    if (e.state === 'absent') return new SignerError('absent', `Signing needs the Machine signer extension, which this browser does not report: ${e.message}. ${NOTHING_SIGNED}`);
    return new SignerError('unreachable', `The Machine signer extension is not reachable: ${e.message}. Check it with Check again, or reload the page. ${NOTHING_SIGNED}`);
  }
  return new SignerError('unreachable', `The Machine signer extension is not reachable: ${(e as Error).message}. ${NOTHING_SIGNED}`);
}

function refusal(reply: Extract<SignReply, { ok: false }>): SignerError {
  const said = String(reply.message ?? '').slice(0, 300);
  switch (reply.code) {
    case 'declined':
      return new SignerError('declined', `${NOTHING_SIGNED} The extension says: ${said}`);
    case 'busy':
      return new SignerError('busy', `The extension is busy with another request: answer or close its window, then try again. ${NOTHING_SIGNED}`);
    case 'origin-not-allowed':
      return new SignerError('rejected', `The extension does not accept this page (${said}). Add this address to the allowed pages of the extension, or reload the extension. ${NOTHING_SIGNED}`);
    default:
      return new SignerError('rejected', `The extension refused the request (${String(reply.code)}): ${said}. ${NOTHING_SIGNED}`);
  }
}

/** A `BodySigner` whose signatures come from the extension, each one decided by a click in its popup. */
export function createExtensionBodySigner(port: ExtensionPort, identity: SignerIdentity): BodySigner {
  return {
    kind: 'body-signer',
    async signBody<T extends Json>(domain: string, body: T): Promise<SignedBody<T>> {
      if (!isSignerDomain(domain)) {
        throw new SignerError('unknown-domain', `The extension does not sign "${domain}": only its seven document types. ${NOTHING_SIGNED} This is a bug of the page: report it.`);
      }
      let reply: unknown;
      try {
        reply = await port.send(
          { v: SIGNER_PROTOCOL_VERSION, type: 'sign', domain, body: body as Record<string, Json>, adminKeyId: identity.adminKeyId, ...(identity.label !== undefined ? { label: identity.label } : {}) },
          { timeoutMs: identity.timeoutMs ?? SIGN_TIMEOUT_MS },
        );
      } catch (e) {
        throw portFailure(e);
      }
      if (typeof reply !== 'object' || reply === null || typeof (reply as { ok?: unknown }).ok !== 'boolean') {
        throw new SignerError('bad-reply', `The extension answered with something this page does not understand: update the extension or the machine module. ${NOTHING_SIGNED}`);
      }
      const r = reply as SignReply;
      if (!r.ok) throw refusal(r);
      const signature = r.signed?.signature;
      if (typeof signature !== 'string') {
        throw new SignerError('bad-reply', `The extension said it signed but sent no signature: update the extension. ${NOTHING_SIGNED}`);
      }
      // The extension signs what it parsed: it must be what this page proposed, byte for byte once canonical.
      if (canonicalize(r.signed.body as Json) !== canonicalize(body)) {
        throw new SignerError('body-changed', `The extension signed a different document than the one proposed: nothing is posted. Update the extension; if it keeps happening, treat it as a fault. ${NOTHING_SIGNED}`);
      }
      const signed: SignedBody<T> = { body, signature };
      if (!(await verifyBody(domain, signed as SignedBody<Json>, identity.adminPublicKey))) {
        throw new SignerError('bad-signature', `The signature does not verify with the admin key pinned on this machine (${identity.adminKeyId}): the extension holds another key. Nothing is posted. Unlock the key of this network in the extension (machine status prints the key id).`);
      }
      return signed;
    },
  };
}

/** Runs `use` with the signer of the extension. The adapter the flows call (spec 5: `withSigner`). */
export function withSigner<T>(port: ExtensionPort, identity: SignerIdentity, use: (signer: BodySigner) => Promise<T>): Promise<T> {
  const signer = createExtensionBodySigner(port, identity);
  return use(signer);
}
