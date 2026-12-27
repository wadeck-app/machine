import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { assertPolicyBody, signPolicy, SHELLS, verifyPolicySignature, type PolicyBody } from './policy.js';
import { assertPolicyOpBody } from './policyOp.js';
import { buildResetBody, describeOpState, restrictionItems } from './restrictionOp.js';

// What the CLI needs of a restriction that is not a pure operation of the store: the items of an op built WITHOUT a read of the target, the words that say what became of
// an op (state, cause, fix), and the policy that answers a reset token (policy-deltas-candidate.md 2.1, 2.3, 3.1).

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const admin = generateSigningKeyPair();
const KEY = keyId(admin.publicKey);

describe('restrictionItems', () => {
  it('a block is one deny item for the chosen shell, expanded equal to its text', () => {
    const r = restrictionItems({ kind: 'block', command: 'systemctl reboot', shell: 'sh' });
    expect(r).toEqual({ ok: true, items: [{ list: 'deny', shell: 'sh', text: 'systemctl reboot', action: 'put', expanded: 'systemctl reboot' }] });
  });

  it('a removal with a shell is one item of the defaults, scope all (the default), narrowed by that shell', () => {
    const r = restrictionItems({ kind: 'remove', command: 'uptime', shell: 'bash' });
    expect(r).toEqual({ ok: true, items: [{ list: 'defaults', shell: 'bash', text: 'uptime', action: 'remove', expanded: 'uptime' }] });
  });

  it('a removal with no shell is one item per shell: the entry is found under whichever shell it was allowed (nothing is read to know it)', () => {
    const r = restrictionItems({ kind: 'remove', command: 'uptime' });
    expect(r.ok && r.items.map((i) => i.shell)).toEqual([...SHELLS]);
  });

  it('every item is a valid op item', () => {
    for (const request of [{ kind: 'remove', command: 'kill <p:int(1,99)>' }, { kind: 'block', command: 'kill <p:int(1,99)>', shell: 'sh' }] as const) {
      const r = restrictionItems(request);
      if (!r.ok) {
        throw new Error(r.message);
      }
      const body = { v: 1, level: 1, id: 'AAAAAAAAAAAAAAAAAAAAAA', target: TARGET, adminKeyId: KEY, signer: TARGET, issuedAt: NOW, notBefore: NOW, notAfter: NOW + 10, items: r.items };
      expect(() => assertPolicyOpBody(body)).not.toThrow();
    }
  });

  it('a text with an alias cannot be expanded without the aliases of the target: it goes as a whole policy (needs-read), with the cause', () => {
    const r = restrictionItems({ kind: 'remove', command: '<@flow> show x' });
    expect(r).toMatchObject({ ok: false, reason: 'needs-read' });
    expect(!r.ok && r.message).toMatch(/alias/);
    expect(!r.ok && r.message).toMatch(/whole policy/);
  });

  it('a text that is wrong whatever the target says is refused (invalid), naming the problem', () => {
    const r = restrictionItems({ kind: 'block', command: 'echo \u00e9', shell: 'sh' });
    expect(r).toMatchObject({ ok: false, reason: 'invalid' });
    expect(!r.ok && r.message).toMatch(/printable ASCII/);
    expect(restrictionItems({ kind: 'remove', command: '' })).toMatchObject({ ok: false, reason: 'invalid' });
  });
});

describe('describeOpState', () => {
  const at = { name: 'laptop', now: NOW, notAfter: NOW + 3600 };

  it('admitted and lifted are final and say so', () => {
    expect(describeOpState('admitted', at)).toMatchObject({ label: 'applied', final: true });
    expect(describeOpState('lifted', at)).toMatchObject({ label: 'lifted', final: true });
  });

  it('unknown inside the window is waiting; past the window it is expired with the way to sign it again', () => {
    const waiting = describeOpState('unknown', at);
    expect(waiting).toMatchObject({ label: 'waiting', final: false });
    const expired = describeOpState('unknown', { ...at, now: NOW + 7200 });
    expect(expired).toMatchObject({ label: 'expired', final: true });
    expect(expired.fix).toMatch(/sign it again/);
  });

  it('every deferred reason of the closed union has a cause and a fix that is not the generic one', () => {
    const reasons = ['not-yet-valid', 'store-full', 'deny-list-full', 'fold-invalid', 'store-damaged', 'store-missing', 'store-rolled-back', 'store-unsupported', 'base-damaged', 'store-busy', 'store-io'];
    const fixes = new Set<string>();
    for (const reason of reasons) {
      const d = describeOpState(`deferred:${reason}`, at);
      expect(d.label, reason).toBe('held');
      expect(d.cause, reason).toContain(reason);
      expect(d.fix, reason).not.toBe('');
      fixes.add(d.fix);
    }
    expect(fixes.size).toBeGreaterThan(8);
    expect(describeOpState('deferred:store-damaged', at).fix).toMatch(/machine admin policy reset laptop/);
    expect(describeOpState('deferred:not-yet-valid', at).fix).toMatch(/clock/);
  });

  it('a deferred op past its window is expired and keeps the last reason', () => {
    const d = describeOpState('deferred:store-full', { ...at, now: NOW + 7200 });
    expect(d).toMatchObject({ label: 'expired', final: true });
    expect(d.cause).toContain('store-full');
  });

  it('refused reasons say what to do; a reason of a newer target is shown, never hidden, with the update advice', () => {
    expect(describeOpState('refused:expired', at).fix).toMatch(/sign it again/);
    expect(describeOpState('refused:wrong-admin-key', at).fix).toMatch(/machine admin key status/);
    const unknown = describeOpState('refused:from-the-future', at);
    expect(unknown).toMatchObject({ label: 'refused', final: true });
    expect(unknown.cause).toContain('from-the-future');
    expect(unknown.fix).toMatch(/machine cli update/);
    expect(describeOpState('deferred:from-the-future', at).fix).toMatch(/machine cli update/);
  });
});

describe('buildResetBody', () => {
  const current: PolicyBody = {
    v: 4,
    target: TARGET,
    version: 7,
    baseVersion: 6,
    adminKeyId: KEY,
    issuedAt: NOW - 100,
    notBefore: NOW - 100,
    notAfter: NOW + 1000,
    defaults: [{ shell: 'sh', command: 'uptime' }],
    peers: {},
    deny: [{ shell: 'sh', command: 'reboot' }],
  };
  const reset = { token: 'AAAAAAAAAAAAAAAAAAAAAA', fileDigest: 'a'.repeat(64), resetBase: 12 };
  const ctx = { target: TARGET, adminKeyId: KEY, now: NOW };

  it('keeps the lists of the copy, is a version 6 body on the reset base and carries the token', () => {
    const body = buildResetBody(current, ctx, reset);
    expect(body).toMatchObject({ v: 6, target: TARGET, version: 13, baseVersion: 12, resets: reset.token, defaults: current.defaults, deny: current.deny, issuedAt: NOW, notBefore: NOW });
    expect(body.reads).toBeUndefined();
    expect(() => assertPolicyBody(body)).not.toThrow();
    const signed = signPolicy(body, admin.privateKeyPkcs8);
    expect(verifyPolicySignature(signed, admin.publicKey, 'admin')).toBe(true);
  });

  it('with no copy it is an empty policy: nothing is allowed after the reset, and it is a valid body', () => {
    const body = buildResetBody(undefined, ctx, reset);
    expect(body).toMatchObject({ v: 6, version: 13, baseVersion: 12, defaults: [], peers: {} });
    expect(() => assertPolicyBody(body)).not.toThrow();
  });

  it('refuses a copy written for another machine, naming both', () => {
    expect(() => buildResetBody({ ...current, target: '22222222-2222-4222-8222-222222222222' }, ctx, reset)).toThrow(/another machine/);
  });
});
