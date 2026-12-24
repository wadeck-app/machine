import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildDocument,
  buildPolicyOp,
  documentId,
  type Json,
  type SignedDocument,
  generateSigningKeyPair,
  keyId,
  policyBodyVersion,
  signPolicy,
  signPolicyOp,
  type OpItem,
  type PolicyBody,
  type PolicyEntry,
  type SignedPolicy,
  type SignedPolicyOp,
} from '@wadeck-app/machine-core';
import { adminPinFile } from './admin.js';
import { initMachine } from './identity.js';

// Test fixture (not shipped logic): a machine directory that pins a test admin key, plus builders of signed policies and ops for it.

export const NOW = Math.floor(Date.now() / 1000);

export interface StoreFixture {
  dir: string;
  uuid: string;
  adminPublicKey: string;
  adminKeyId: string;
  /** The test admin private key (PKCS8): signs the reads and requests of a test admin machine. */
  adminPrivateKeyPkcs8: Uint8Array;
  policy(version: number, defaults: PolicyEntry[], over?: Partial<PolicyBody>): SignedPolicy;
  op(items: OpItem[], over?: { id?: string; now?: number }): SignedPolicyOp;
  /** The sealed, admin-signed document envelope of a payload for THIS machine (what the relay inbox or `deliver-document` carries). */
  document(kind: 'policy' | 'policy-op', payload: SignedPolicy | SignedPolicyOp, over?: { id?: string; now?: number; signer?: Uint8Array }): SignedDocument;
}

export function makeStoreFixture(prefix = 'machine-store-'): StoreFixture {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const machine = initMachine(dir, 'target');
  const admin = generateSigningKeyPair();
  const adminKeyId = keyId(admin.publicKey);
  writeFileSync(adminPinFile(dir), `${JSON.stringify({ v: 1, adminPublicKey: admin.publicKey, adminKeyId })}\n`);
  let counter = 0;
  return {
    dir,
    uuid: machine.uuid,
    adminPublicKey: admin.publicKey,
    adminKeyId,
    adminPrivateKeyPkcs8: admin.privateKeyPkcs8,
    policy(version, defaults, over = {}) {
      const b = { target: machine.uuid, version, baseVersion: version - 1, adminKeyId, issuedAt: NOW, notBefore: NOW - 60, notAfter: NOW + 3600, defaults, peers: {}, ...over } as PolicyBody;
      return signPolicy({ ...b, v: policyBodyVersion([b.defaults, ...Object.values(b.peers)], b.deny, b.aliases, { reads: b.reads, resets: b.resets }) }, admin.privateKeyPkcs8);
    },
    op(items, over = {}) {
      return signPolicyOp(
        buildPolicyOp({ target: machine.uuid, adminKeyId, signer: machine.uuid, now: over.now ?? NOW, items, id: over.id ?? `${String(++counter).padStart(22, '0')}` }),
        admin.privateKeyPkcs8,
        // A format 1 op is signed exactly as before; a format 2 op (allow writes, MACH-239) needs the flag.
        { allowWrites: true },
      );
    },
    document(kind, payload, over = {}) {
      const at = over.now ?? NOW;
      const id = over.id ?? documentId(`fixture:${kind}:${String(++counter)}:${JSON.stringify(payload.signature)}`);
      return buildDocument(
        { kind, to: machine.uuid, id, issuedAt: at, expiresAt: at + 3600, payload: payload as unknown as Json, recipientIdentityPublicKey: machine.identity.publicKey },
        over.signer ?? admin.privateKeyPkcs8,
      );
    },
  };
}

export const entry = (command: string): PolicyEntry => ({ shell: 'sh', command });
export const rm = (text: string): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'remove', expanded: text });
export const block = (text: string): OpItem => ({ list: 'deny', shell: 'sh', text, action: 'put', expanded: text });
