import { describe, expect, it } from 'vitest';
import { dispatchInternal, parseInternalCall } from './internalCalls.js';
import type { SignerCore } from './signerCore.js';

describe('parseInternalCall: the messages between the popup, the worker and the offscreen document', () => {
  it('accepts each operation with its exact fields', () => {
    expect(parseInternalCall({ target: 'machine-signer-core', op: 'view' })).toEqual({ ok: true, call: { op: 'view' } });
    expect(parseInternalCall({ target: 'machine-signer-core', op: 'unlock', passphrase: 'x' })).toEqual({ ok: true, call: { op: 'unlock', passphrase: 'x' } });
    expect(parseInternalCall({ target: 'machine-signer-core', op: 'approve', id: 'a', digest: 'b' })).toEqual({ ok: true, call: { op: 'approve', id: 'a', digest: 'b' } });
    expect(parseInternalCall({ target: 'machine-signer-core', op: 'removeCustomMinutes', minutes: 45 })).toEqual({ ok: true, call: { op: 'removeCustomMinutes', minutes: 45 } });
    expect(parseInternalCall({ target: 'machine-signer-core', op: 'external', sender: { origin: 'http://localhost:1', frameId: 0 }, message: { v: 1 } })).toMatchObject({ ok: true });
  });

  it.each([
    [null],
    [{ op: 'view' }],
    [{ target: 'other', op: 'view' }],
    [{ target: 'machine-signer-core', op: 'rm-rf' }],
    [{ target: 'machine-signer-core', op: 'unlock' }],
    [{ target: 'machine-signer-core', op: 'unlock', passphrase: 5 }],
    [{ target: 'machine-signer-core', op: 'view', extra: 1 }],
    [{ target: 'machine-signer-core', op: 'removeCustomMinutes', minutes: '45' }],
    [{ target: 'machine-signer-core', op: 'setSignOnly', value: 'no' }],
  ])('refuses %j and names the cause', raw => {
    const r = parseInternalCall(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message.length).toBeGreaterThan(10);
  });

  it('a refusal never echoes the passphrase', () => {
    const r = parseInternalCall({ target: 'machine-signer-core', op: 'unlock', passphrase: 'secret-value', extra: 1 });
    expect(JSON.stringify(r)).not.toContain('secret-value');
  });
});

describe('dispatchInternal', () => {
  it('calls the core operation and returns its result', async () => {
    const seen: unknown[] = [];
    const core = { lockNow: async () => (seen.push('lock'), { ok: true }), unlock: async (p: string) => (seen.push(p), { ok: true }) } as unknown as SignerCore;
    expect(await dispatchInternal(core, { op: 'lockNow' })).toEqual({ ok: true });
    expect(await dispatchInternal(core, { op: 'unlock', passphrase: 'pp' })).toEqual({ ok: true });
    expect(seen).toEqual(['lock', 'pp']);
  });
});
