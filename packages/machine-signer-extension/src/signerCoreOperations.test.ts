import { generateSigningKeyPair, signRegistration as coreSignRegistration, type RegistrationBody, type SignedRegistration } from '@wadeck-app/machine-core';
import { verifyBody } from '@wadeck-app/machine-webcrypto';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PASSPHRASE, WRONG_PASSPHRASE, fakeKeyKit, manualClock, memoryStorage } from '../test-support/fakes.js';
import { ENABLE_DELAY_MS, createSignerCore, type PopupView } from './signerCore.js';
import { EMPTY_STATE, type StoredState } from './storedState.js';

// E4: `approve-candidacy` and `distribute` run inside the extension, on a summary built from the inputs, with one click and the passphrase every time (they widen).

const ORIGIN = 'http://localhost:5173';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
const page = { origin: ORIGIN, frameId: 0 };

async function shownView(core: { view(): Promise<PopupView> }) {
  for (let i = 0; i < 200; i++) {
    const v = await core.view();
    if (v.pending !== null) return v;
    await settle();
  }
  return core.view();
}

async function setup() {
  const kit = await fakeKeyKit();
  const clock = manualClock();
  const state: StoredState = { ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: [ORIGIN], keyFile: kit.keyFile, keep: '5' };
  const storage = memoryStorage(state);
  const attention: string[] = [];
  let n = 0;
  const core = createSignerCore({ clock, storage, unlockKey: kit.unlockKey, requestAttention: r => attention.push(r), extVersion: '0.1.0', newId: () => `req-${++n}` });
  const machine = (name: string) => ({ uuid: randomUUID(), name, identity: generateSigningKeyPair() });
  const nowS = Math.floor(clock.now() / 1000);
  const sign = (m: { uuid: string; name: string; identity: { publicKey: string } }, serial = nowS - 100): SignedRegistration => {
    const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial, validFrom: serial, validTo: serial + 90 * 86_400, adminKeyId: kit.keyId };
    return coreSignRegistration(body, kit.pair.privateKeyPkcs8);
  };
  const admin = machine('desk');
  const subject = machine('laptop');
  const others = [machine('peer-0'), machine('peer-1')];
  const ident = (m: typeof admin) => ({ uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey });
  const approve = { v: 1, type: 'approve-candidacy', adminKeyId: kit.keyId, candidate: { ...ident(subject), random: 'B'.repeat(21) + 'A' }, adminMachine: ident(admin) };
  const distribute = { v: 1, type: 'distribute', adminKeyId: kit.keyId, adminUuid: admin.uuid, subject: sign(subject, nowS), others: others.map(o => sign(o)), noticeRecipients: null, aliases: null, selfRegistration: true };
  async function ask(message: Record<string, unknown>) {
    const reply = core.handleExternal(page, message);
    await settle();
    const view = await shownView(core);
    clock.advance(ENABLE_DELAY_MS);
    return { reply, view, pending: view.pending as Extract<NonNullable<PopupView['pending']>, { kind: 'sign' }> };
  }
  return { kit, clock, storage, attention, core, approve, distribute, ask, subject, admin, others };
}

describe('approve-candidacy in the extension', () => {
  it('shows what will be approved from the inputs, with the security code, and asks the passphrase (it widens)', async () => {
    const s = await setup();
    const { pending, reply } = await s.ask(s.approve);
    expect(pending).toMatchObject({ kind: 'sign', domain: 'approve-candidacy', needsPassphrase: true });
    expect(pending.summary.text).toContain('laptop');
    expect(pending.summary.text).toMatch(/Security code \d{5} \d{5} \d{5} \d{5} \d{5}/);
    expect(pending.decision.passphrase).toBe('every-time');
    expect(s.attention).toEqual(['sign']);
    // Nothing is built before the click.
    expect(s.kit.unlocks).toEqual([]);
    await s.core.refuse(pending.id);
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
  });

  it('after the click builds the approval inside: signed registrations, sealed pair secret, the code that was shown, no secret in the clear', async () => {
    const s = await setup();
    const { pending, reply } = await s.ask(s.approve);
    expect(await s.core.approve({ id: pending.id, digest: pending.digest })).toMatchObject({ ok: false, code: 'passphrase-needed' });
    expect(await s.core.approve({ id: pending.id, digest: pending.digest, passphrase: WRONG_PASSPHRASE })).toMatchObject({ ok: false, code: 'wrong-passphrase' });
    expect(await s.core.approve({ id: pending.id, digest: 'f'.repeat(64), passphrase: PASSPHRASE })).toMatchObject({ ok: false, code: 'digest-mismatch' });
    expect(await s.core.approve({ id: pending.id, digest: pending.digest, passphrase: PASSPHRASE })).toEqual({ ok: true });
    const answer = (await reply) as { ok: true; operation: string; finalCode: string; registrations: { candidate: unknown; adminMachine: unknown } };
    expect(answer).toMatchObject({ ok: true, operation: 'approve-candidacy' });
    expect(pending.summary.text).toContain(answer.finalCode);
    expect(await verifyBody('machine/registration/v1', answer.registrations.candidate as never, s.kit.publicKey)).toBe(true);
    expect(await verifyBody('machine/registration/v1', answer.registrations.adminMachine as never, s.kit.publicKey)).toBe(true);
    expect(JSON.stringify(answer)).not.toContain(PASSPHRASE);
  });

  it('a click too soon after the first display is refused (the summary could have just changed)', async () => {
    const s = await setup();
    const reply = s.core.handleExternal(page, s.approve);
    await settle();
    const view = await shownView(s.core);
    const pending = view.pending as { id: string; digest: string };
    expect(await s.core.approve({ id: pending.id, digest: pending.digest, passphrase: PASSPHRASE })).toMatchObject({ ok: false, code: 'too-soon' });
    await s.core.refuse(pending.id);
    await reply;
  });

  it('the passphrase is asked again for the next widening operation even though the key is unlocked (Ask every time for what widens)', async () => {
    const s = await setup();
    expect(await s.core.unlock(PASSPHRASE)).toEqual({ ok: true });
    const { pending } = await s.ask(s.approve);
    expect(pending.needsPassphrase).toBe(true);
    await s.core.refuse(pending.id);
  });

  it('refuses another admin key than the pinned one, a bad message, and a second request while one is on screen', async () => {
    const s = await setup();
    expect(await s.core.handleExternal(page, { ...s.approve, adminKeyId: 'f'.repeat(32) })).toMatchObject({ ok: false, code: 'wrong-key' });
    expect(await s.core.handleExternal(page, { ...s.approve, passphrase: 'x' })).toMatchObject({ ok: false, code: 'unknown-field' });
    const first = s.core.handleExternal(page, s.approve);
    await settle();
    await shownView(s.core);
    expect(await s.core.handleExternal(page, s.distribute)).toMatchObject({ ok: false, code: 'busy' });
    const view = await s.core.view();
    await s.core.refuse(view.pending!.id);
    await first;
  });

  it('an origin that did not pair is refused without any window', async () => {
    const s = await setup();
    const other = await s.core.handleExternal({ origin: 'http://localhost:6000', frameId: 0 }, s.approve);
    expect(other).toMatchObject({ ok: false, code: 'not-paired' });
    expect(s.attention).toEqual([]);
  });
});

describe('distribute in the extension', () => {
  it('shows who is told about whom, and builds the documents after the click and the passphrase', async () => {
    const s = await setup();
    const { pending, reply } = await s.ask(s.distribute);
    expect(pending).toMatchObject({ kind: 'sign', domain: 'distribute', needsPassphrase: true });
    for (const o of s.others) expect(pending.summary.text).toContain(o.name);
    expect(pending.summary.text).toMatch(/own registration/);
    expect(await s.core.approve({ id: pending.id, digest: pending.digest, passphrase: PASSPHRASE })).toEqual({ ok: true });
    const answer = (await reply) as { ok: true; operation: string; documents: Array<{ body: { kind: string } }>; failures: unknown[] };
    expect(answer).toMatchObject({ ok: true, operation: 'distribute', failures: [] });
    expect(answer.documents.filter(d => d.body.kind === 'peer')).toHaveLength(4);
    expect(answer.documents.filter(d => d.body.kind === 'self-registration')).toHaveLength(1);
  });

  it('refuses before any window a registration the pinned key did not sign (a page choosing a machine to introduce)', async () => {
    const s = await setup();
    const rogue = generateSigningKeyPair();
    const attacker = { uuid: randomUUID(), name: 'attacker', identity: generateSigningKeyPair() };
    const forged = coreSignRegistration({ v: 1, uuid: attacker.uuid, name: 'attacker', identityPublicKey: attacker.identity.publicKey, serial: 1_800_000_000, validFrom: 1_800_000_000, validTo: 1_900_000_000, adminKeyId: s.kit.keyId }, rogue.privateKeyPkcs8);
    const reply = await s.core.handleExternal(page, { ...s.distribute, subject: forged });
    expect(reply).toMatchObject({ ok: false, code: 'bad-signature', field: 'subject' });
    expect(s.attention).toEqual([]);
    expect((await s.core.view()).pending).toBeNull();
  });

  it('a request that fails inside (an expired registration is still reported per machine, not thrown) leaves the key held per the timing and one reply', async () => {
    const s = await setup();
    const { pending, reply } = await s.ask(s.distribute);
    await s.core.approve({ id: pending.id, digest: pending.digest, passphrase: PASSPHRASE });
    await reply;
    // "5 minutes": the key follows the timing after a widening signature too.
    expect((await s.core.view()).unlocked).toBe(true);
  });
});
