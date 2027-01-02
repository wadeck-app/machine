import { POLICY_DOMAIN, REQUESTS_LIST_DOMAIN, MESSAGE_TYPES, parsePageMessage, verifyBody } from '@wadeck-app/machine-webcrypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signAndSubmitAllow, type AllowApi, type AllowContext } from '../allowFlow.js';
import { recordAuditReport } from '../auditReports.testUtil.js';
import { createFakeExtensionPort, type FakeExtension } from './fakePort.js';
import { signerRoute } from './signerRoute.js';

// The Allow flow end to end with the signer extension replaced by the fake (E2 parser and summary, a real Ed25519 key): the page proposes { domain, body }, a popup decision
// comes back as a signature or a refusal. No passphrase exists on this route.

const SELF = '22222222-2222-4222-8222-222222222222';
const NOW = Math.floor(Date.now() / 1000);
let fake: FakeExtension;
let posted: Array<{ path: string; body: unknown }>;

function api(): AllowApi {
  return {
    async elevate() {},
    async get(path: string) {
      throw new Error(`unexpected GET ${path}`);
    },
    async post(path: string, body: unknown) {
      if (recordAuditReport(path, body)) {
        return { ok: true };
      }
      posted.push({ path, body });
      return { ok: true, target: { uuid: SELF, name: 'desktop' }, version: 1, delivery: 'installed' };
    },
  };
}
const context = (): AllowContext => ({ ok: true, target: { uuid: SELF, name: 'desktop' }, toSelf: true, policyMode: 'admin', adminKeyId: fake.keyId, adminPublicKey: fake.publicKey, current: null, source: 'installed on this machine', delivery: 'install' }) as AllowContext;
const allow = (passphrase: string | null = null) => signAndSubmitAllow(api(), context(), { shell: 'sh', command: 'uptime' }, passphrase, NOW);

beforeEach(async () => {
  posted = [];
  fake = await createFakeExtensionPort();
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
});
afterEach(() => signerRoute.reset());

describe('Allow with the extension (signOnlyWithExtension ON)', () => {
  it('signs: one popup, the posted policy verifies with the pinned key, and no passphrase crossed the boundary', async () => {
    const result = await allow();
    expect(result.target.name).toBe('desktop');
    expect(fake.shown).toHaveLength(1);
    expect(fake.received.flatMap((m) => (m as { items?: Array<{ kind: string; domain?: string }> }).items ?? []).filter((i) => i.kind === 'sign').map((i) => i.domain)).toEqual([POLICY_DOMAIN]);
    const policy = (posted[0]?.body as { policy: { body: never; signature: string } }).policy;
    expect(await verifyBody(POLICY_DOMAIN, policy as never, fake.publicKey)).toBe(true);
    for (const m of fake.received) expect(JSON.stringify(m)).not.toMatch(/passphrase/i);
  });

  it('one document is asked as sign-many too: the window shows the commands and the widening risk, as for several', async () => {
    await allow();
    const asked = fake.received.map((m) => (m as { type: string }).type).filter((t) => t !== 'status');
    expect(asked).toEqual(['sign-many']);
  });

  it('a locked key: the extension asks in its own window, then signs', async () => {
    fake.behavior.unlocked = false;
    await allow();
    expect(fake.behavior.unlocked).toBe(true);
    expect(posted).toHaveLength(1);
  });

  it('the unlock window is closed: nothing signed, nothing posted, the extension reason is shown', async () => {
    fake.behavior.unlocked = false;
    fake.behavior.unlockWindow = 'cancel';
    await expect(allow()).rejects.toThrow(/Nothing was signed.*unlock window was closed/);
    expect(posted).toEqual([]);
  });

  it('an extension without clockBound (older build) is never asked to sign, whatever button led here: refused with the update step', async () => {
    fake.behavior.clockBound = false;
    await expect(allow()).rejects.toThrow(/older than this page.*wrong date.*chrome:\/\/extensions.*Nothing was signed/s);
    expect(fake.received.map((m) => (m as { type: string }).type).filter((t) => t !== 'status')).toEqual([]);
    expect(posted).toEqual([]);
  });

  it('the user refuses in the popup: nothing posted, the extension reason is in the message', async () => {
    fake.behavior.popup = 'refuse';
    fake.behavior.refuseReason = 'I did not ask for this';
    await expect(allow()).rejects.toThrow(/Nothing was signed.*I did not ask for this/);
    expect(posted).toEqual([]);
  });

  it('the extension is absent: a blocking sentence with the install fix, never the page passphrase', async () => {
    fake.behavior.installed = false;
    await expect(allow()).rejects.toThrow(/Signing needs the Machine signer extension, which this browser does not report.*Check again.*Nothing was signed/);
    expect(posted).toEqual([]);
  });

  it('the extension is busy with another request: said with the fix', async () => {
    fake.behavior.busy = true;
    await expect(allow()).rejects.toThrow(/busy with another request.*close its window/);
  });

  it('this origin is not allowed by the extension: absent-like, with the fix', async () => {
    fake.behavior.originAllowed = false;
    await expect(allow()).rejects.toThrow(/not allowed|does not accept this page/);
    expect(posted).toEqual([]);
  });

  it('nobody clicks: a timeout that says what to do', async () => {
    fake.behavior.popup = 'never';
    const { createExtensionBodySigner } = await import('./bodySigner.js');
    const signer = createExtensionBodySigner(fake, { adminKeyId: fake.keyId, adminPublicKey: fake.publicKey, timeoutMs: 30 });
    await expect(signer.signBody(REQUESTS_LIST_DOMAIN, { v: 1, id: SELF, nonce: 'AAAAAAAAAAAAAAAAAAAAAA', source: SELF, target: SELF, limit: 10, issuedAt: NOW, expiresAt: NOW + 30 } as never)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('a signature of ANOTHER key than the pinned one is refused before anything is posted', async () => {
    const other = await createFakeExtensionPort();
    const ctx = { ...context(), adminKeyId: other.keyId, adminPublicKey: fake.publicKey };
    // The extension holds `other` but the machine pinned `fake`: the key ids differ, the extension refuses (wrong-key).
    signerRoute.setPort(other);
    await expect(signAndSubmitAllow(api(), ctx, { shell: 'sh', command: 'uptime' }, null, NOW)).rejects.toThrow(/Nothing was signed|does not verify/);
    expect(posted).toEqual([]);
  });

  it('a passphrase handed to the extension route is a bug, said loudly', async () => {
    await expect(allow('typed')).rejects.toThrow(/internal error.*never types one/);
  });
});

describe('the setting OFF (default)', () => {
  it('is the page passphrase path: the extension is not asked at all', async () => {
    signerRoute.setEnabled(false);
    await expect(allow(null)).rejects.toThrow(/admin key is locked/);
    expect(fake.received).toEqual([]);
  });

  it('an action that cannot use the extension yet fails loudly with the setting ON (no hidden passphrase path)', async () => {
    const { withAdminKey } = await import('../allowFlow.js');
    await expect(withAdminKey(api(), 'pw', async () => 1)).rejects.toThrow(/cannot sign with the extension yet.*turn off/s);
  });
});

describe('no message of the protocol can carry a passphrase', () => {
  it('every message type refuses an extra field, so a passphrase cannot ride on any of them', () => {
    const base: Record<string, Record<string, unknown>> = {
      status: {},
      lock: {},
      setKeepUnlocked: { keep: '5' },
      pair: { adminKeyId: 'a'.repeat(32), adminPublicKey: 'A'.repeat(43) },
      sign: { domain: POLICY_DOMAIN, body: {}, adminKeyId: 'a'.repeat(32) },
      // The E4 operations: the extra field is refused whatever the other fields are.
      'approve-candidacy': { adminKeyId: 'a'.repeat(32) },
      distribute: { adminKeyId: 'a'.repeat(32) },
      'sign-many': { adminKeyId: 'a'.repeat(32), items: [] },
    };
    expect(Object.keys(base).sort()).toEqual([...MESSAGE_TYPES].sort());
    for (const type of MESSAGE_TYPES) {
      const parsed = parsePageMessage({ v: type === 'sign-many' ? 2 : 1, type, ...base[type], passphrase: 'x' });
      expect(parsed, type).toMatchObject({ ok: false, code: 'unknown-field', field: 'passphrase' });
    }
  });
});

describe('the key file on the extension route', () => {
  it('readAdminKeyHint answers nothing and never reads the key file (the passphrase is typed in the extension window)', async () => {
    const { readAdminKeyHint } = await import('../allowFlow.js');
    const calls: string[] = [];
    const hint = await readAdminKeyHint({ async elevate() {}, async get(path: string) { calls.push(path); return { file: '{}' }; }, async post() { return {}; } });
    expect(hint).toBeUndefined();
    expect(calls).toEqual([]);
  });
});
