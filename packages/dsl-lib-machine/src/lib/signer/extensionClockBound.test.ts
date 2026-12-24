import { describe, expect, it } from 'vitest';
import { CLOCK_BOUND_DOMAINS, DOMAINS_BEFORE_THE_LIST, POLICY_DOMAIN, POLICY_OP_DOMAIN, REGISTRATION_DOMAIN, SIGNER_DOMAINS, type StatusReply } from '@wadeck-app/machine-webcrypto';
import { checkExtensionCoverage } from './extensionCoverage.js';
import { createFakeExtensionPort } from './fakePort.js';
import { UPDATE_FIX } from './bodySigner.js';

// MACH-240 (b): the extension bounds the dates of what it signs against its own clock (clock-ahead / clock-behind). An older extension does not: it says nothing about it, so
// the page reads the missing `clockBound` as "not bounded" (never as "bounded"), says so in plain words and gives the one action. Pure.

const BUILD = '2026.12.24-80-bbbbbbbb';
const status = (extra: Partial<StatusReply> = {}): StatusReply => ({ v: 1, paired: true, signOnlyWithExtension: true, unlocked: true, keep: '5', keyId: null, extVersion: BUILD, protocols: [1, 2], domains: [...SIGNER_DOMAINS], clockBound: true, ...extra });

describe('an extension without the clock bound is detected before a click', () => {
  it('a build that reports the bound is ok', () => {
    expect(checkExtensionCoverage(status(), BUILD)).toEqual({ kind: 'ok' });
  });

  it('a build with the full domain list but no clockBound is outdated, in plain words, naming what it does not check', () => {
    const c = checkExtensionCoverage(status({ clockBound: undefined }), BUILD);
    expect(c).toMatchObject({ kind: 'outdated', actual: BUILD, needed: BUILD, missing: [] });
    const detail = c.kind === 'outdated' ? c.detail : '';
    expect(detail).toMatch(/cannot protect you from a wrong date/);
    expect(detail).toMatch(/will not sign/);
    expect(detail).toMatch(/command line still works/);
    expect(detail).not.toMatch(/clockBound|clock-ahead|clock|issuedAt/i);
  });

  it('clockBound false is the same as absent (only the extension saying true counts)', () => {
    expect(checkExtensionCoverage(status({ clockBound: false }), BUILD)).toMatchObject({ kind: 'outdated' });
  });

  it('an action that signs no dated body is not blocked by it (registration carries no issuedAt)', () => {
    expect(checkExtensionCoverage(status({ clockBound: undefined }), BUILD, [REGISTRATION_DOMAIN])).toEqual({ kind: 'ok' });
  });

  it('allow and policy-op, the writes that win by date, are among the bounded domains', () => {
    expect(CLOCK_BOUND_DOMAINS).toEqual(expect.arrayContaining([POLICY_DOMAIN, POLICY_OP_DOMAIN]));
    expect(CLOCK_BOUND_DOMAINS).not.toContain(REGISTRATION_DOMAIN);
    for (const d of CLOCK_BOUND_DOMAINS) expect(SIGNER_DOMAINS as readonly string[]).toContain(d);
  });

  it('a build that predates the domain list is outdated for its missing domains AND says nothing twice about the clock', () => {
    const c = checkExtensionCoverage(status({ domains: undefined, clockBound: undefined }), BUILD);
    expect(c.kind === 'outdated' && c.missing).toEqual(SIGNER_DOMAINS.filter((d) => !DOMAINS_BEFORE_THE_LIST.includes(d)));
    expect(c.kind === 'outdated' && c.detail.match(/wrong date/g)?.length).toBe(1);
  });

  it('the fake extension reports the bound by default and an old one does not', async () => {
    expect((await createFakeExtensionPort({})).behavior.clockBound).toBe(true);
    const old = await createFakeExtensionPort({ behavior: { clockBound: false } });
    const reply = (await old.send({ v: 1, type: 'status' })) as StatusReply;
    expect(reply.clockBound).toBeUndefined();
    expect(UPDATE_FIX).toMatch(/Update the extension/);
  });
});
