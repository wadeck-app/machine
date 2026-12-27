import { randomBytes } from 'node:crypto';
import { checkCommandOrigin, generateSigningKeyPair, keyId, signCommand, signRegistration, type RegistrationBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { buildDirectory } from '../directory.js';
import { originKeyResolver } from './logWiring.js';

const NOW = 1_800_000_000;
const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const X = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const admin = generateSigningKeyPair();

function registration(identity: { publicKey: string }, o: { serial?: number; validTo?: number } = {}) {
  const body: RegistrationBody = { v: 1, uuid: X, name: 'x', identityPublicKey: identity.publicKey, serial: o.serial ?? 1, validFrom: NOW - 100_000, validTo: o.validTo ?? NOW + 100_000, adminKeyId: keyId(admin.publicKey) };
  return { registration: signRegistration(body, admin.privateKeyPkcs8), pairSecret: randomBytes(32) };
}

// Composition: the REAL resolveKey of logWiring.ts over a real directory.
function resolverOver(entries: ReturnType<typeof registration>[], revoked = false) {
  const directory = buildDirectory(entries, { adminPublicKey: admin.publicKey, now: NOW, revocations: revoked ? [{ uuid: X, serial: 1 }] : [], selfUuid: SELF });
  return originKeyResolver({ uuid: SELF, identity: { publicKey: 'self-key' } }, () => ({ directory }));
}
const commandBy = (identity: { privateKeyPkcs8: Uint8Array }) => signCommand({ proposalId: `${X}:1`, origin: X, topic: 'cmd', args: { text: 'echo hi' } }, identity.privateKeyPkcs8);

describe('command origin over a real directory (the real resolveKey of logWiring)', () => {
  it('accepts a validly signed command of a registered machine', () => {
    const x = generateSigningKeyPair();
    expect(checkCommandOrigin(commandBy(x), resolverOver([registration(x)]))).toEqual({ ok: true });
  });

  it('refuses a validly signed command of a machine whose registration is revoked', () => {
    const x = generateSigningKeyPair();
    const r = checkCommandOrigin(commandBy(x), resolverOver([registration(x)], true));
    expect(r).toMatchObject({ ok: false, cause: expect.stringContaining('not a machine registered here') });
  });

  it('refuses a command whose registration expired', () => {
    const x = generateSigningKeyPair();
    const r = checkCommandOrigin(commandBy(x), resolverOver([registration(x, { validTo: NOW - 1 })]));
    expect(r).toMatchObject({ ok: false, cause: expect.stringContaining('not a machine registered here') });
  });

  it('refuses an OLD signature once the machine is re-registered under a new key, and accepts the new one', () => {
    const oldKey = generateSigningKeyPair();
    const newKey = generateSigningKeyPair();
    const resolve = resolverOver([registration(newKey, { serial: 2 })]);
    expect(checkCommandOrigin(commandBy(oldKey), resolve)).toMatchObject({ ok: false, cause: expect.stringContaining('does not verify') });
    expect(checkCommandOrigin(commandBy(newKey), resolve)).toEqual({ ok: true });
  });
});
