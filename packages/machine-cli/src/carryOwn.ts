import { buildCarryAck, carryAckOutcomeOf, type CarryAck, type CarryStore, type SignedDocument } from '@wadeck-app/machine-core';
import type { MachineIdentity } from './identity.js';

// The signed ack of THIS machine for a document it applied (carriers.md D-C14, WP-9): "I hold a verified document, carriers may drop their copy". Used by the
// listener (a document delivered or carried to this machine) and by the round client (a document pulled with `carry-want`). The ack is kept in the store
// (tombstone, offered in `carry-have`), so the carriers that did not hand the document over learn it too.

/** The identity key of a machine for the verification of an ack: this machine's own key, else the registration it holds. */
export const withSelfKey = (self: MachineIdentity, identityKeyOf: (uuid: string) => string | undefined) => (uuid: string): string | undefined => (uuid === self.uuid ? self.identity.publicKey : identityKeyOf(uuid));

/**
 * Signs and stores the ack for an applier status, or returns undefined when that status is never acked (deferred, waiting, refused...). Throws on an unknown
 * status (carryAckOutcomeOf): a new applier status must be classified, never guessed.
 */
export function recordOwnAck(o: { store: CarryStore; self: MachineIdentity; identityKeyOf: (uuid: string) => string | undefined; document: SignedDocument; status: string }): CarryAck | undefined {
  const outcome = carryAckOutcomeOf(o.status);
  if (outcome === undefined) {
    return undefined;
  }
  const { id, expiresAt } = o.document.body;
  const ack = buildCarryAck({ id, to: o.self.uuid, outcome, exp: expiresAt }, o.self.identity.privateKeyPkcs8);
  const r = o.store.applyAck(ack, withSelfKey(o.self, o.identityKeyOf));
  if (r.status === 'ignored' && r.reason !== 'duplicate') {
    throw new Error(`the ack of this machine for document ${id} was not accepted by its own store (${r.message})`);
  }
  return ack;
}
