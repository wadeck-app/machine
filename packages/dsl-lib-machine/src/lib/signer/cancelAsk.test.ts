import { POLICY_DOMAIN } from '@wadeck-app/machine-webcrypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createExtensionBodySigner, cancelPendingExtensionAsks, hasPendingExtensionAsks, SignerError } from './bodySigner.js';
import { createFakeExtensionPort } from './fakePort.js';
import { PortError, type ExtensionPort } from './port.js';

// Cancel while the page waits for the extension window (MACH-137): the ask is rejected at once, a late reply is dropped, an extension too old for sign-many is refused BEFORE waiting.

const BODY = { n: 1 } as never;
const IDENTITY = { adminKeyId: 'k', adminPublicKey: 'p' };
afterEach(() => cancelPendingExtensionAsks());

/** A port whose single answer is released by the test. */
function manualPort(): { port: ExtensionPort; reply: (v: unknown) => void; fail: (e: unknown) => void; sent: unknown[] } {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const sent: unknown[] = [];
  const port: ExtensionPort = {
    send(m) {
      sent.push(m);
      return new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
    },
    detect: async () => ({ state: 'present', code: 'ok', reason: 'ok', status: { v: 1, unlocked: true, keep: '5', protocols: [1, 2] } as never }),
  };
  return { port, reply: (v) => resolve(v), fail: (e) => reject(e), sent };
}

describe('cancelling the wait for the extension', () => {
  it('rejects the pending sign at once with a SignerError that says nothing was signed and nothing was posted', async () => {
    const m = manualPort();
    const signer = createExtensionBodySigner(m.port, IDENTITY);
    const caught = signer.signBody(POLICY_DOMAIN, BODY).catch((e: unknown) => e);
    await Promise.resolve();
    expect(hasPendingExtensionAsks()).toBe(true);
    cancelPendingExtensionAsks();
    const e = await caught;
    expect(e).toBeInstanceOf(SignerError);
    expect((e as SignerError).code).toBe('cancelled');
    expect((e as SignerError).message).toMatch(/Nothing was signed/);
    expect((e as SignerError).message).toMatch(/nothing was posted/i);
    // The ask may come from a select as well as from a button (MACH-338): the way to retry names neither.
    expect((e as SignerError).message).toMatch(/To retry, start the change again\.$/);
    expect(hasPendingExtensionAsks()).toBe(false);
  });

  it('rejects a pending sign-many too', async () => {
    const m = manualPort();
    const signer = createExtensionBodySigner(m.port, IDENTITY);
    const caught = signer.signMany!([{ kind: 'sign', domain: POLICY_DOMAIN, body: BODY }]).catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 0));
    expect(m.sent).toHaveLength(1);
    expect(hasPendingExtensionAsks()).toBe(true);
    cancelPendingExtensionAsks();
    expect(await caught).toMatchObject({ code: 'cancelled' });
  });

  it('drops a late reply: the caller already got the cancel, the reply goes nowhere', async () => {
    const m = manualPort();
    const signer = createExtensionBodySigner(m.port, IDENTITY);
    const caught = signer.signBody(POLICY_DOMAIN, BODY).then(() => 'signed', (e: unknown) => e);
    await Promise.resolve();
    cancelPendingExtensionAsks();
    expect(await caught).toMatchObject({ code: 'cancelled' });
    m.reply({ ok: true, signed: { body: BODY, signature: 'AAAA' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(hasPendingExtensionAsks()).toBe(false);
  });

  it('a port failure after the cancel is swallowed (no unhandled rejection)', async () => {
    const m = manualPort();
    const signer = createExtensionBodySigner(m.port, IDENTITY);
    const caught = signer.signBody(POLICY_DOMAIN, BODY).catch((e: unknown) => e);
    await Promise.resolve();
    cancelPendingExtensionAsks();
    await caught;
    m.fail(new PortError('timeout', '120 s'));
    await new Promise((r) => setTimeout(r, 0));
  });

  it('does nothing when no ask is pending, and a later ask works normally', async () => {
    cancelPendingExtensionAsks();
    const fake = await createFakeExtensionPort();
    const signer = createExtensionBodySigner(fake, { adminKeyId: fake.keyId, adminPublicKey: fake.publicKey });
    const result = await signer.signBody(POLICY_DOMAIN, BODY).catch((e: unknown) => e);
    expect(result).not.toMatchObject({ code: 'cancelled' });
    expect(hasPendingExtensionAsks()).toBe(false);
  });
});

describe('an extension too old for sign-many', () => {
  it('is refused BEFORE sending, with the rebuild fix, instead of waiting for a window that never opens', async () => {
    const fake = await createFakeExtensionPort();
    fake.behavior.protocols = undefined;
    fake.behavior.extVersion = '2026.11.1-1';
    const signer = createExtensionBodySigner(fake, { adminKeyId: fake.keyId, adminPublicKey: fake.publicKey });
    const e = await signer.signMany!([{ kind: 'sign', domain: POLICY_DOMAIN, body: BODY }]).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'rejected' });
    expect((e as SignerError).message).toMatch(/older than this page.*rebuild/i);
    expect((e as SignerError).message).toMatch(/Nothing was signed/);
    expect(fake.received.some((m) => (m as { type?: string }).type === 'sign-many')).toBe(false);
  });
});
