import { SIGNER_PROTOCOL_VERSION } from '@wadeck-app/machine-webcrypto';
import { SignerError } from './bodySigner.js';
import { PortError, type ExtensionPort } from './port.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// "Pair the extension": the page proposes the admin key id and public key it pinned, with the ENCRYPTED key file of this machine; the extension checks that the file
// gives that id, and the human types the passphrase THERE, the only step. No field of the message can carry a passphrase (parsePageMessage refuses extra fields), and
// nothing here reads one. Without `keyFile` (a caller that has none) the extension window asks the human for the id and the file: the fallback.

/** Pairing waits for a human in a window: long, but not forever. */
export const PAIR_TIMEOUT_MS = 120_000;

const NOTHING_PAIRED = 'Nothing was paired.';

export async function pairExtension(port: ExtensionPort, identity: { adminKeyId: string; adminPublicKey: string; keyFile?: string }): Promise<void> {
  let reply: unknown;
  try {
    reply = await port.send({ v: SIGNER_PROTOCOL_VERSION, type: 'pair', adminKeyId: identity.adminKeyId, adminPublicKey: identity.adminPublicKey, ...(identity.keyFile !== undefined ? { keyFile: identity.keyFile } : {}) }, { timeoutMs: PAIR_TIMEOUT_MS });
  } catch (e) {
    const why = e instanceof PortError ? getErrorMessage(e) : (e as Error).message;
    if (e instanceof PortError && e.code === 'timeout') {
      throw new SignerError('timeout', `The pairing window was not answered in time (${why}). Open the Machine signer window from the Chrome toolbar and finish or refuse the pairing, then press Pair again. ${NOTHING_PAIRED}`);
    }
    throw new SignerError(e instanceof PortError && e.state === 'absent' ? 'absent' : 'unreachable', `The Machine signer extension is not reachable: ${why}. Install it and press Check again. ${NOTHING_PAIRED}`);
  }
  const r = reply as { ok?: unknown; code?: unknown; message?: unknown } | null;
  if (typeof r !== 'object' || r === null || typeof r.ok !== 'boolean') {
    throw new SignerError('bad-reply', `The extension answered with something this page does not understand: update the extension or the machine module. ${NOTHING_PAIRED}`);
  }
  if (r.ok) {
    return;
  }
  const said = String(r.message ?? '').slice(0, 300);
  if (r.code === 'declined') {
    throw new SignerError('declined', `${NOTHING_PAIRED} The extension says: ${said}. Press Pair to try again.`);
  }
  if (r.code === 'busy') {
    throw new SignerError('busy', `The extension is busy with another request: answer or close its window, then press Pair again. ${NOTHING_PAIRED}`);
  }
  if (r.code === 'unknown-field' || r.code === 'missing-field' || r.code === 'unknown-type') {
    throw new SignerError('rejected', `This extension is older than this page (it does not know the pairing message: ${said}). Update it (rebuild and reload it at chrome://extensions), then press Pair again. ${NOTHING_PAIRED}`);
  }
  throw new SignerError('rejected', `The extension refused the pairing (${String(r.code)}): ${said}. ${NOTHING_PAIRED}`);
}

