import { describe, expect, it } from 'vitest';
import { SIGNER_DOMAINS, POLICY_READ_DOMAIN, POLICY_OP_DOMAIN, DOMAINS_BEFORE_THE_LIST, type StatusReply } from '@wadeck-app/machine-webcrypto';
import { checkExtensionCoverage, domainWords } from './extensionCoverage.js';

// What the page learns from `status` BEFORE a click: does this build sign every document the page can ask for. Pure.

const BUILD = '2026.12.22-66-aaaaaaaa';
const NEED = '2026.12.24-80-bbbbbbbb';
const status = (extra: Partial<StatusReply> = {}): StatusReply => ({ v: 1, paired: true, signOnlyWithExtension: true, unlocked: true, keep: '5', keyId: null, extVersion: BUILD, protocols: [1, 2], domains: [...SIGNER_DOMAINS], clockBound: true, ...extra });

describe('checkExtensionCoverage', () => {
  it('a build that lists every domain of the page is ok', () => {
    expect(checkExtensionCoverage(status(), NEED)).toEqual({ kind: 'ok' });
  });

  it('a build whose list lacks a domain is outdated and names the missing ones in plain words, with both builds', () => {
    const c = checkExtensionCoverage(status({ domains: SIGNER_DOMAINS.filter((d) => d !== POLICY_READ_DOMAIN) }), NEED);
    expect(c).toMatchObject({ kind: 'outdated', actual: BUILD, needed: NEED, missing: [POLICY_READ_DOMAIN] });
    expect(c.kind === 'outdated' && c.detail).toMatch(/reading the policy of a machine/);
    expect(c.kind === 'outdated' && c.detail).not.toMatch(/machine\/policy-read/);
  });

  it('a build with no list (older than the field) is read as the seven old domains: policy-read and policy-op are missing', () => {
    const c = checkExtensionCoverage(status({ domains: undefined }), undefined);
    expect(c).toMatchObject({ kind: 'outdated', missing: [POLICY_READ_DOMAIN, POLICY_OP_DOMAIN] });
    expect(DOMAINS_BEFORE_THE_LIST).toHaveLength(7);
  });

  it('with no expected version the needed build is said as "a newer one", never invented', () => {
    const c = checkExtensionCoverage(status({ domains: undefined }), undefined);
    expect(c).toMatchObject({ kind: 'outdated', needed: undefined });
  });

  it('narrowing the needs: an old build is fine for an action that needs only an old domain', () => {
    expect(checkExtensionCoverage(status({ domains: undefined }), NEED, [SIGNER_DOMAINS[0] as string])).toEqual({ kind: 'ok' });
  });

  it('a build with no sign-many (protocol 2) is outdated even when its list is complete', () => {
    expect(checkExtensionCoverage(status({ protocols: [1] }), NEED)).toMatchObject({ kind: 'outdated', missing: [] });
  });

  it('a domain the extension refused as unknown is missing whatever status said', () => {
    expect(checkExtensionCoverage(status(), NEED, SIGNER_DOMAINS, [POLICY_OP_DOMAIN])).toMatchObject({ kind: 'outdated', missing: [POLICY_OP_DOMAIN] });
  });

  it('every domain has plain words', () => {
    for (const d of SIGNER_DOMAINS) expect(domainWords(d)).not.toMatch(/machine\/|\/v\d/);
  });
});
