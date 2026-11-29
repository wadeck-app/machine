import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { buildRenamedSelfRegistration, SELF_RENAME_VALIDITY_DAYS, type RenameSelfInput } from './renameRegistration.js';
import { registrationReplaces, buildRenamedRegistration } from './renameRegistration.js';
import { signRegistration, verifyRegistration, type RegistrationBody } from './registration.js';

// Rename of THE ADMIN MACHINE (decision 120): no single registration of it is held here (each peer holds the one issued at its own approval), so the plan starts from the identity.

const NOW = 1_800_000_000;
const SELF = '14695579-c70a-44ea-9831-5284c05ea5a2';
const LAPTOP = '22222222-2222-4222-8222-222222222222';
const SERVER = '33333333-3333-4333-8333-333333333333';

function setup() {
  const admin = generateSigningKeyPair();
  const me = generateSigningKeyPair();
  const input = (over: Partial<RenameSelfInput> = {}): RenameSelfInput => ({
    self: { uuid: SELF, name: 'midgard2', identityPublicKey: me.publicKey },
    adminKeyId: keyId(admin.publicKey),
    heldSerial: 0,
    newName: 'desktop',
    machines: [
      { uuid: SELF, name: 'midgard2' },
      { uuid: LAPTOP, name: 'laptop' },
      { uuid: SERVER, name: 'server' },
    ],
    revokedUpTo: undefined,
    now: NOW,
    ...over,
  });
  return { admin, me, input };
}

describe('buildRenamedSelfRegistration', () => {
  it('re-issues the registration of this machine: same uuid and key, new name, serial = now, valid 365 days from now', () => {
    const { admin, me, input } = setup();
    const r = buildRenamedSelfRegistration(input());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.body).toEqual({ v: 1, uuid: SELF, name: 'desktop', identityPublicKey: me.publicKey, serial: NOW, validFrom: NOW, validTo: NOW + SELF_RENAME_VALIDITY_DAYS * 86_400, adminKeyId: keyId(admin.publicKey) });
    expect(SELF_RENAME_VALIDITY_DAYS).toBe(365);
    const signed = signRegistration(r.body, admin.privateKeyPkcs8);
    expect(verifyRegistration(signed, { adminPublicKey: admin.publicKey, now: NOW }).ok).toBe(true);
  });

  it('a peer that holds an older registration of this machine (same uuid, same key, serial from its own approval) accepts it', () => {
    const { admin, me, input } = setup();
    const r = buildRenamedSelfRegistration(input({ heldSerial: NOW - 5_000_000 }));
    if (!r.ok) throw new Error(r.message);
    const stored: Pick<RegistrationBody, 'uuid' | 'identityPublicKey' | 'serial'> = { uuid: SELF, identityPublicKey: me.publicKey, serial: NOW - 5_000_000 };
    expect(registrationReplaces(stored, r.body)).toEqual({ ok: true, action: 'replace' });
    expect(admin.publicKey).toBeTruthy();
  });

  it('the serial is above the one recorded here even when the clock is not (a second rename in the same second, or a clock set back)', () => {
    const { input } = setup();
    const r = buildRenamedSelfRegistration(input({ heldSerial: NOW + 10 }));
    expect(r.ok && r.body.serial).toBe(NOW + 11);
  });

  it('refuses the same name', () => {
    const { input } = setup();
    expect(buildRenamedSelfRegistration(input({ newName: 'midgard2' }))).toMatchObject({ ok: false, reason: 'same-name' });
  });

  it('refuses an invalid name, a name used by another machine, a lookalike and an alias of another machine, with the words of the rename of another machine', () => {
    const { input } = setup();
    expect(buildRenamedSelfRegistration(input({ newName: 'Bad Name' }))).toMatchObject({ ok: false, reason: 'invalid-name' });
    expect(buildRenamedSelfRegistration(input({ newName: 'laptop' }))).toMatchObject({ ok: false, reason: 'name-taken' });
    expect(buildRenamedSelfRegistration(input({ newName: 'lap-top' }))).toMatchObject({ ok: false, reason: 'lookalike' });
    expect(buildRenamedSelfRegistration(input({ newName: 'box', networkAliases: { box: SERVER } }))).toMatchObject({ ok: false, reason: 'alias-conflict' });
    const { input: i2 } = setup();
    const same = buildRenamedRegistration({ uuid: SELF, current: { v: 1, uuid: SELF, name: 'midgard2', identityPublicKey: 'k'.repeat(43), serial: 1, validFrom: 1, validTo: NOW + 10, adminKeyId: 'a'.repeat(32) }, newName: 'laptop', machines: i2().machines, revokedUpTo: undefined, now: NOW });
    const mine = buildRenamedSelfRegistration(i2({ newName: 'laptop' }));
    expect(!same.ok && !mine.ok && mine.message).toBe(!same.ok && same.message);
  });

  it('an alias of this very machine is fine', () => {
    const { input } = setup();
    expect(buildRenamedSelfRegistration(input({ newName: 'box', networkAliases: { box: SELF.toUpperCase() } })).ok).toBe(true);
  });

  it('refuses when the registration of this machine in force is revoked (a revoked machine is enrolled again, not renamed)', () => {
    const { input } = setup();
    expect(buildRenamedSelfRegistration(input({ heldSerial: 100, revokedUpTo: 100 }))).toMatchObject({ ok: false, reason: 'revoked' });
    expect(buildRenamedSelfRegistration(input({ heldSerial: 101, revokedUpTo: 100 })).ok).toBe(true);
  });
});
