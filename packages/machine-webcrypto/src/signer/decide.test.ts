import { describe, expect, it } from 'vitest';
import { NOW, aliasesBody, documentBody, noticeRecipientsBody, policyBody, registrationBody, requestsListBody, revocationBody } from '../../test-support/signerBodies.js';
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
};

describe('decide: the rule data', () => {
  it('has a rule for every domain and every E4 operation, and only for them', () => {
    expect(Object.keys(DOMAIN_RULES).sort()).toEqual([...SIGNER_DOMAINS, ...OPERATION_KINDS].sort());
  });

  it('both E4 operations widen whatever their content: the passphrase is asked every time', () => {
    for (const kind of OPERATION_KINDS) expect(decide({ domain: kind, widens: true, omittedWidening: 0, blind: false }).passphrase).toBe('every-time');
    for (const kind of OPERATION_KINDS) expect(decide({ domain: kind, widens: false, omittedWidening: 0, blind: false }).passphrase).toBe('every-time');
  });

  it('every signature needs a click in the extension window, whatever the domain (spec 4.4, user requirement)', () => {
    for (const domain of SIGNER_DOMAINS) {
      const d = decide(summarize(domain, sample[domain], { now: NOW }));
      expect(d.click).toBe('per-signature');
    }
  });

  it.each([
    ['machine/policy/v1', 'every-time'],
    ['machine/registration/v1', 'every-time'],
    ['machine/document/v2', 'every-time'],
    ['machine/revocation/v1', 'unlock-window'],
    ['machine/aliases/v1', 'unlock-window'],
    ['machine/notice-recipients/v1', 'unlock-window'],
    ['machine/requests-list/v1', 'unlock-window'],
  ] as const)('%s: passphrase %s', (domain, passphrase) => {
    expect(decide(summarize(domain, sample[domain], { now: NOW })).passphrase).toBe(passphrase);
  });

  it('the rule table agrees with what the renderer marks (a widening domain always marks)', () => {
    for (const domain of SIGNER_DOMAINS) {
      const rule = DOMAIN_RULES[domain].widening;
      const s = summarize(domain, sample[domain], { now: NOW });
      if (rule === 'always') expect(s.widens, domain).toBe(true);
      if (rule === 'never') expect(s.widens, domain).toBe(false);
    }
  });

  it('a document of a non-widening kind rides the window, a widening kind never does', () => {
    expect(decide(summarize('machine/document/v2', documentBody('revocation'), { now: NOW })).passphrase).toBe('unlock-window');
    for (const kind of ['policy', 'peer', 'self-registration']) {
      expect(decide(summarize('machine/document/v2', documentBody(kind), { now: NOW })).passphrase).toBe('every-time');
    }
  });

  it('a policy that allows nothing rides the window, and an empty block list is not a widening', () => {
    const body = { ...policyBody(), defaults: [], peers: {} };
    expect(decide(summarize('machine/policy/v1', body, { now: NOW })).passphrase).toBe('unlock-window');
  });

  it('asks to see the whole list when a widening item is hidden', () => {
    const body = { ...policyBody(), defaults: Array.from({ length: 5 }, (_v, i) => ({ shell: 'bash', command: `c${i}` })), peers: {} };
    const s = summarize('machine/policy/v1', body, { now: NOW, maxItemsPerSection: 2 });
    const d = decide(s);
    expect(d.requireFullView).toBe(true);
    expect(d.reasons.join(' ')).toMatch(/3 .*granted.*not shown/);
    expect(decide(summarize('machine/policy/v1', body, { now: NOW })).requireFullView).toBe(false);
  });

  it('says in the reasons why the passphrase is asked, and that a sealed content is blind', () => {
    const d = decide(summarize('machine/document/v2', documentBody('policy'), { now: NOW }));
    expect(d.reasons.join(' ')).toMatch(/widens rights/);
    expect(d.reasons.join(' ')).toMatch(/sealed/);
  });

  it('the schema has no batch: the timer pull is not offered to the extension route (open question 12)', () => {
    expect(DOMAIN_RULES['machine/requests-list/v1'].timerPull).toBe(false);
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
