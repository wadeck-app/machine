import { randomBytes } from 'node:crypto';
import { checkCommandOrigin, generateSigningKeyPair, keyId, signCommand, signRegistration, type RegistrationBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { buildDirectory } from '../directory.js';

const NOW = 1_800_000_000;
const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const X = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const admin = generateSigningKeyPair();

function registeredX() {
  const identity = generateSigningKeyPair();
  const body: RegistrationBody = { v: 1, uuid: X, name: 'x', identityPublicKey: identity.publicKey, serial: 1, validFrom: NOW - 100, validTo: NOW + 100_000, adminKeyId: keyId(admin.publicKey) };
  return { identity, entry: { registration: signRegistration(body, admin.privateKeyPkcs8), pairSecret: randomBytes(32) } };
}

// Composition: resolveKey built as in logWiring.ts, over a real directory.
function check(revoked: boolean) {
  const x = registeredX();
  const directory = buildDirectory([x.entry], { adminPublicKey: admin.publicKey, now: NOW, revocations: revoked ? [{ uuid: X, serial: 1 }] : [], selfUuid: SELF });
  const resolveKey = (uuid: string) => (uuid === SELF ? 'self-key' : directory.find(uuid)?.identityPublicKey);
  const command = signCommand({ proposalId: `${X}:1`, origin: X, topic: 'cmd', args: { text: 'echo hi' } }, x.identity.privateKeyPkcs8);
  return checkCommandOrigin(command, resolveKey);
}

describe('command origin over a real directory', () => {
  it('accepts a validly signed command of a registered machine', () => {
    expect(check(false)).toEqual({ ok: true });
  });

  it('refuses a validly signed command of a machine whose registration is revoked', () => {
    const r = check(true);
    expect(r.ok).toBe(false);
  });
});
