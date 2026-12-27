import { describe, expect, it } from 'vitest';
import { NOW, aliasesBody, documentBody, noticeRecipientsBody, policyBody, policyOpBody, policyReadBody, registrationBody, requestsListBody, revocationBody } from '../../test-support/signerBodies.js';
import { OPERATION_KINDS, SIGNER_DOMAINS, type SignerDomain } from './domains.js';
import { DOMAIN_RULES, decide, decideKeepChange } from './decide.js';
import { summarize } from './summary.js';

const sample: Record<SignerDomain, Record<string, unknown>> = {
  'machine/policy/v1': policyBody(),
  'machine/registration/v1': registrationBody(),
  'machine/revocation/v1': revocationBody(),
  'machine/aliases/v1': aliasesBody(),
  'machine/document/v2': documentBody('policy'),
  'machine/notice-recipients/v1': noticeRecipientsBody(),
  'machine/requests-list/v1': requestsListBody(),
  'machine/policy-read/v1': policyReadBody(),
  'machine/policy-op/v1': policyOpBody(),
};

describe('decide: the rule data', () => {
  it('has a rule for every domain and every E4 operation, and only for them', () => {
    expect(Object.keys(DOMAIN_RULES).sort()).toEqual([...SIGNER_DOMAINS, ...OPERATION_KINDS].sort());
  });

  it('the decision never asks for a passphrase, widening or not: only a locked key does (user order 2026-12-19)', () => {
    for (const kind of OPERATION_KINDS) {
      for (const widens of [true, false]) {
        const d = decide({ domain: kind, widens, omittedWidening: 0, blind: false });
        expect(d).not.toHaveProperty('passphrase');
        expect(d.reasons.join(' ')).not.toMatch(/passphrase/i);
      }
    }
    for (const domain of SIGNER_DOMAINS) {
      const d = decide(summarize(domain, sample[domain], { now: NOW }));
      expect(d).not.toHaveProperty('passphrase');
      expect(d.reasons.join(' ')).not.toMatch(/passphrase/i);
    }
  });

  it('every signature needs a click in the extension window, whatever the domain (spec 4.4, user requirement)', () => {
    for (const domain of SIGNER_DOMAINS) {
      const d = decide(summarize(domain, sample[domain], { now: NOW }));
      expect(d.click).toBe('per-signature');
    }
  });

  it('the rule table agrees with what the renderer marks (a widening domain always marks)', () => {
    for (const domain of SIGNER_DOMAINS) {
      const rule = DOMAIN_RULES[domain].widening;
      const s = summarize(domain, sample[domain], { now: NOW });
      if (rule === 'always') {
        expect(s.widens, domain).toBe(true);
      }
      if (rule === 'never') {
        expect(s.widens, domain).toBe(false);
      }
    }
  });

  it('a policy that allows nothing is not marked as widening', () => {
    const body = { ...policyBody(), defaults: [], peers: {} };
    expect(summarize('machine/policy/v1', body, { now: NOW }).widens).toBe(false);
  });

  it('asks to see the whole list when a widening item is hidden', () => {
    const body = { ...policyBody(), defaults: Array.from({ length: 5 }, (_v, i) => ({ shell: 'bash', command: `c${i}` })), peers: {} };
    const s = summarize('machine/policy/v1', body, { now: NOW, maxItemsPerSection: 2 });
    const d = decide(s);
    expect(d.requireFullView).toBe(true);
    expect(d.reasons.join(' ')).toMatch(/3 .*granted.*not shown/);
    expect(decide(summarize('machine/policy/v1', body, { now: NOW })).requireFullView).toBe(false);
  });

  it('says in the reasons that it widens rights (no passphrase mentioned), and that a sealed content is blind', () => {
    const d = decide(summarize('machine/document/v2', documentBody('policy'), { now: NOW }));
    expect(d.reasons.join(' ')).toMatch(/widens rights/);
    expect(d.reasons.join(' ')).toMatch(/sealed/);
  });

  it('the FIRST reason is always the widening line (the popup does not draw it again: the headline and the [WIDENS] marks say it; it draws the next ones)', () => {
    expect(decide(summarize('machine/document/v2', documentBody('policy'), { now: NOW })).reasons[0]).toMatch(/^This signature (widens rights|grants no right)/);
    expect(decide(summarize('machine/revocation/v1', revocationBody(), { now: NOW })).reasons[0]).toMatch(/^This signature (widens rights|grants no right)/);
  });

  it('the schema has no batch: the timer pull is not offered to the extension route (open question 12)', () => {
    expect(DOMAIN_RULES['machine/requests-list/v1'].timerPull).toBe(false);
    // The read of a policy is a read: it widens nothing and is never pulled on a timer (it is asked once per edit).
    expect(DOMAIN_RULES['machine/policy-read/v1']).toEqual({ widening: 'never', timerPull: false });
  });
});

describe('decideKeepChange (open question 18): shortening is free, lengthening needs a click', () => {
  it.each([
    ['15', '5', 'free'],
    ['15', '15', 'free'],
    ['60', 'ask', 'free'],
    ['5', '15', 'needs-click'],
    ['ask', '1', 'needs-click'],
    ['30', '60', 'needs-click'],
  ] as const)('%s -> %s: %s', (current, requested, expected) => {
    expect(decideKeepChange(current, requested).decision).toBe(expected);
  });

  it('a lengthening names why', () => {
    expect(decideKeepChange('5', '60').reason).toMatch(/click in the extension window/);
  });
});

describe('decide: policy-op/v1 is a restriction', () => {
  it('never widens, is never pulled on a timer, and its decision says it grants no right', () => {
    expect(DOMAIN_RULES['machine/policy-op/v1']).toEqual({ widening: 'never', timerPull: false });
    const d = decide(summarize('machine/policy-op/v1', policyOpBody(), { now: NOW }));
    expect(d.reasons[0]).toBe('This signature grants no right');
    expect(d.requireFullView).toBe(false);
  });
});
