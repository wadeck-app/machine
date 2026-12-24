import { describe, expect, it } from 'vitest';
import type { Json } from './canonical.js';
import { DOCUMENT_KINDS, buildDocument, documentId, verifyDocument } from './document.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { buildPolicyOp, signPolicyOp } from './policyOp.js';

// P4: a `policy-op` document carries ONE admin-signed restriction op, sealed to the addressee like every other document (policy-deltas-candidate.md 2.1).

const NOW = 1_800_000_000;
const SELF = '14695579-c70a-44ea-9831-5284c05ea5a2';

function setup() {
  const admin = generateSigningKeyPair();
  const machine = generateSigningKeyPair();
  const op = signPolicyOp(
    buildPolicyOp({
      target: SELF,
      adminKeyId: keyId(admin.publicKey),
      signer: SELF,
      now: NOW,
      items: [{ list: 'defaults', shell: 'sh', text: 'echo x', action: 'remove', expanded: 'echo x' }],
    }),
    admin.privateKeyPkcs8,
  );
  const document = (payload: unknown, to = SELF) =>
    buildDocument({ kind: 'policy-op', to, id: documentId(`op:${op.body.id}`), issuedAt: NOW - 10, expiresAt: NOW + 1000, payload: payload as Json, recipientIdentityPublicKey: machine.publicKey }, admin.privateKeyPkcs8);
  const ctx = (over: Record<string, unknown> = {}) => ({ adminPublicKey: admin.publicKey, selfUuid: SELF, now: NOW, identityPrivateKeyPkcs8: machine.privateKeyPkcs8, ...over });
  return { admin, machine, op, document, ctx };
}

describe('policy-op documents', () => {
  it('is a document kind', () => {
    expect(DOCUMENT_KINDS).toContain('policy-op');
  });

  it('the addressee opens one and gets the signed op unchanged (the op signature is judged at admission, with its own reason codes)', () => {
    const { op, document, ctx } = setup();
    expect(verifyDocument(document(op), ctx())).toMatchObject({ ok: true, kind: 'policy-op', op });
  });

  it('travels sealed: the relay reads the type tag, never the restricted command', () => {
    const { op, document } = setup();
    const doc = document(op);
    expect(JSON.stringify(doc)).not.toContain('echo x');
    expect(doc.body.kind).toBe('policy-op');
  });

  it('a payload with another shape is refused before sealing, naming the field', () => {
    const { op, document } = setup();
    expect(() => document({ ...op, extra: 1 })).toThrow(/unknown field "extra"/);
    expect(() => document({ body: 'x', signature: 'x' })).toThrow(/expected a signed policy-op/);
    expect(() => document('x')).toThrow(/the payload of a policy-op document must be an object/);
  });
});
