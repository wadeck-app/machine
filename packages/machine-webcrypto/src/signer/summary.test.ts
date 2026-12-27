import { describe, expect, it } from 'vitest';
import { ADMIN_ID, NONCE, NOW, PUBLIC_KEY, U1, U2, U3, aliasesBody, documentBody, noticeRecipientsBody, OP_ID, policyBody, policyOpBody, policyReadBody, policyReadsBody, policyResetsBody, registrationBody, requestsListBody, revocationBody } from '../../test-support/signerBodies.js';
import { describePlaceholder, splitTypedText } from '@wadeck-app/machine-core/src/placeholderText.js';
import { REGISTRATION_DOMAIN, POLICY_DOMAIN, REVOCATION_DOMAIN } from '../documents.js';
import { ALIASES_DOMAIN } from '../aliases.js';
import { NOTICE_RECIPIENTS_DOMAIN } from '../noticeRecipients.js';
import { POLICY_READ_DOMAIN } from '../policyRead.js';
import { POLICY_OP_DOMAIN } from '../policyOp.js';
import { REQUESTS_LIST_DOMAIN } from '../requestsList.js';
import { DOCUMENT_DOMAIN_V2 } from '../documents.js';
import { summarize } from './summary.js';

const opts = { now: NOW };

/** What the shared placeholder helpers say about a typed text: the renderer must show exactly this. */
function placeholderLines(text: string): string[] {
  return splitTypedText(text).flatMap(s => {
    if (s.kind !== 'placeholder') {
      return [];
    }
    const d = describePlaceholder(s.spec, 'windows');
    return [`    placeholder ${s.text}: ${d.accepts} (example: ${d.example})`];
  });
}

describe('summary of policy/v1 (golden)', () => {
  it('shows every field, marks every allow entry, shows the typed placeholders and the stdin declaration', () => {
    const s = summarize(POLICY_DOMAIN, policyBody(), opts);
    const typed = 'orch logs <j:name> --tail=<n:int(1,500)>';
    expect(s.text).toBe(
      [
        `Policy for machine ${U1}: list version 8, edited from version 7`,
        `Signed by admin key ${ADMIN_ID}`,
        'Issued 2027-01-15T08:00:00Z; can be applied from 2027-01-15T08:00:00Z until 2027-02-14T08:00:00Z',
        'Policy format version 4',
        'No previous version is known to the signer: every allowed command below is shown as granted',
        'Allowed for every peer without its own list (3 commands)',
        '  [WIDENS] bash exact "orch status" | permanent',
        `  [WIDENS] bash typed "${typed}" | 5 calls, until 2027-02-14T08:00:00Z, renewed 2 times`,
        ...placeholderLines(typed),
        '  [WIDENS] ps exact "Get-Date" | permanent | stdin: text, letters+digits+space, up to 64 KiB',
        `Own list for peer ${U2} (1 command): this peer gets ONLY this list`,
        '  [WIDENS] sh exact "uptime" | 3 calls',
        `Own list for peer ${U3} (0 commands): this peer gets ONLY this list`,
        '  (empty: this peer is allowed no command)',
        'Blocked on this machine (1 command), refused before any allow list is read',
        '  bash exact "rm -rf /" | reason "never"',
      ].join('\n'),
    );
    expect(s.widens).toBe(true);
    expect(s.widenCount).toBe(4);
    expect(s.complete).toBe(true);
    expect(s.blind).toBe(false);
    expect(s.omitted).toBe(0);
    expect(s.notShown).toEqual([]);
  });

  it('segments a typed entry into text and placeholders for the UI', () => {
    const s = summarize(POLICY_DOMAIN, policyBody(), opts);
    const line = s.lines.find(l => l.text.startsWith('bash typed'));
    expect(line?.segments?.map(g => g.kind)).toEqual(['text', 'placeholder', 'text', 'placeholder']);
  });

  it('does not widen when the policy allows nothing (a block list alone)', () => {
    const body = { ...policyBody(), defaults: [], peers: {} };
    const s = summarize(POLICY_DOMAIN, body, opts);
    expect(s.widens).toBe(false);
    expect(s.widenCount).toBe(0);
    expect(s.text).toContain('Allowed for every peer without its own list (0 commands)');
    expect(s.text).not.toContain('[WIDENS]');
  });

  it('says it is the first version', () => {
    const body = { ...policyBody(), v: 1, version: 1, baseVersion: 0, deny: undefined, peers: {}, defaults: [{ shell: 'bash', command: 'orch status' }] };
    delete (body as { deny?: unknown }).deny;
    expect(summarize(POLICY_DOMAIN, body, opts).lines[0]?.text).toBe(`Policy for machine ${U1}: list version 1, the first version`);
  });

  it('shows an expired lifetime as expired', () => {
    const body = policyBody();
    (body.defaults as { limits?: unknown }[])[0] = { shell: 'bash', command: 'orch status', limits: { expiresAt: NOW - 10 } } as never;
    expect(summarize(POLICY_DOMAIN, body, opts).text).toContain('bash exact "orch status" | expired (was until 2027-01-15T07:59:50Z)');
  });

  it('escapes what could mislead: quotes and non-ASCII characters in a deny reason cannot be refused here but stay escaped if present', () => {
    const body = policyBody();
    (body.deny as { reason: string }[])[0]!.reason = 'say "no"';
    expect(summarize(POLICY_DOMAIN, body, opts).text).toContain('| reason "say \\"no\\""');
  });
});

/** A format 1 policy (no block list) holding the given lists. */
function plainPolicy(defaults: unknown[], peers: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = { ...policyBody(), v: 1, defaults, peers };
  delete body.deny;
  return body;
}

describe('truncation is never silent', () => {
  const manyDefaults = (n: number) => Array.from({ length: n }, (_v, i) => ({ shell: 'bash', command: `cmd${String(i).padStart(2, '0')}` }));

  it('shows +N more with the count that widens, and flags the summary incomplete', () => {
    const body = plainPolicy(manyDefaults(5), {});
    const s = summarize(POLICY_DOMAIN, body, { now: NOW, maxItemsPerSection: 2 });
    expect(s.text).toContain('bash exact "cmd00"');
    expect(s.text).toContain('bash exact "cmd01"');
    expect(s.text).not.toContain('cmd02');
    expect(s.text).toContain('  [WIDENS] +3 more commands not shown (3 of them are granted): show the full list before signing');
    expect(s.omitted).toBe(3);
    expect(s.omittedWidening).toBe(3);
    expect(s.complete).toBe(false);
    expect(s.widenCount).toBe(5);
    expect(s.notShown).toEqual(['3 more allowed commands in the list for every peer']);
  });

  it('counts hidden peer lists and their commands', () => {
    const peers: Record<string, unknown> = {};
    for (const [i, id] of [U1, U2, U3].entries()) peers[id] = [{ shell: 'sh', command: `p${i}a` }, { shell: 'sh', command: `p${i}b` }];
    const body = plainPolicy([], peers);
    const s = summarize(POLICY_DOMAIN, body, { now: NOW, maxItemsPerSection: 1 });
    expect(s.text).toContain('+2 more peer lists not shown (4 commands in them, all granted): show the full list before signing');
    expect(s.text).toContain('+1 more command not shown (1 of them is granted)');
    expect(s.omitted).toBe(5);
    expect(s.omittedWidening).toBe(5);
    expect(s.complete).toBe(false);
  });

  it('the default budget shows 30 commands per list and says what is left', () => {
    const body = plainPolicy(manyDefaults(31), {});
    const s = summarize(POLICY_DOMAIN, body, opts);
    expect(s.omitted).toBe(1);
    expect(s.text).toContain('+1 more command not shown (1 of them is granted)');
    expect(summarize(POLICY_DOMAIN, body, { now: NOW, maxItemsPerSection: Infinity }).complete).toBe(true);
  });
});

describe('summary of the other domains (golden)', () => {
  it('registration/v1', () => {
    const s = summarize(REGISTRATION_DOMAIN, registrationBody(), opts);
    expect(s.text).toBe(
      [
        '[WIDENS] Register machine "laptop": the network will trust this machine',
        `Machine uuid ${U2}`,
        `Identity public key ${PUBLIC_KEY}`,
        'Registration serial 3',
        'Valid from 2027-01-15T08:00:00Z until 2028-01-15T08:00:00Z (365 days)',
        `Signed by admin key ${ADMIN_ID}`,
      ].join('\n'),
    );
    expect(s.widens).toBe(true);
  });

  it('registration/v1 with no expiry', () => {
    const body = { ...registrationBody(), validTo: NOW + 100 * 365 * 86_400 };
    expect(summarize(REGISTRATION_DOMAIN, body, opts).text).toContain('Valid from 2027-01-15T08:00:00Z, no expiry');
  });

  it('revocation/v1', () => {
    const s = summarize(REVOCATION_DOMAIN, revocationBody(), opts);
    expect(s.text).toBe(
      [
        'Revoke 2 machines (list issued 2027-01-15T08:00:00Z)',
        `Signed by admin key ${ADMIN_ID}`,
        `  machine ${U1}, serial 2`,
        `  machine ${U3}, serial 1`,
        'Revoking removes trust: it grants nothing',
      ].join('\n'),
    );
    expect(s.widens).toBe(false);
  });

  it('aliases/v1', () => {
    const s = summarize(ALIASES_DOMAIN, aliasesBody(), opts);
    expect(s.text).toBe(
      [
        'Set the network aliases: list serial 4, issued 2027-01-15T08:00:00Z, 2 aliases',
        `Signed by admin key ${ADMIN_ID}`,
        `  alias "build" -> machine ${U2}`,
        `  alias "nas" -> machine ${U3}`,
        'An alias is a name, not a right',
      ].join('\n'),
    );
    expect(s.widens).toBe(false);
  });

  it('notice-recipients/v1', () => {
    const s = summarize(NOTICE_RECIPIENTS_DOMAIN, noticeRecipientsBody(), opts);
    expect(s.text).toBe(
      [
        'Set who receives request notices: list serial 5, issued 2027-01-15T08:00:00Z, 2 machines',
        `Signed by admin key ${ADMIN_ID}`,
        `  machine ${U1}`,
        `  machine ${U3}`,
        'Notices are information, not a right',
      ].join('\n'),
    );
    expect(s.widens).toBe(false);
  });

  it('requests-list/v1', () => {
    const s = summarize(REQUESTS_LIST_DOMAIN, requestsListBody(), opts);
    expect(s.text).toBe(
      [
        `Ask machine ${U3} for its held and refused requests (read-only)`,
        `Asked from machine ${U2}, at most 50 groups`,
        'Valid for 30 seconds: from 2027-01-15T08:00:00Z until 2027-01-15T08:00:30Z',
        `Request id ${U1}, nonce ${NONCE}`,
      ].join('\n'),
    );
    expect(s.widens).toBe(false);
  });

  it('policy-read/v1', () => {
    const s = summarize(POLICY_READ_DOMAIN, policyReadBody(), opts);
    expect(s.text).toBe(
      [
        `Read the policy that machine ${U3} enforces now (read-only, nothing is changed)`,
        `Asked from machine ${U2}`,
        'Valid for 30 seconds: from 2027-01-15T08:00:00Z until 2027-01-15T08:00:30Z',
        `Request id ${U1}, nonce ${NONCE}`,
      ].join('\n'),
    );
    expect(s.widens).toBe(false);
  });

  it.each([
    ['policy', true, 'This kind installs an allow list on the addressee'],
    ['peer', true, 'This kind introduces a machine registration and its pair secret to the addressee'],
    ['self-registration', true, 'This kind gives the addressee its own registration'],
    ['revocation', false, 'This kind removes trust'],
    ['aliases', false, 'This kind carries names, not rights'],
    ['notice-recipients', false, 'This kind carries information, not a right'],
  ])('document/v2 kind %s', (kind, widens, note) => {
    const s = summarize(DOCUMENT_DOMAIN_V2, documentBody(kind), opts);
    expect(s.text).toBe(
      [
        `${widens ? '[WIDENS] ' : ''}Send a sealed "${kind}" document to machine ${U2}`,
        note,
        `Document id ${'A'.repeat(22)}, issued 2027-01-15T08:00:00Z, expires 2027-01-16T08:00:00Z`,
        'NOT SHOWN: the content is sealed to the addressee; only the kind, the addressee, the id and the dates are signed in the clear. Check them against what you asked for',
      ].join('\n'),
    );
    expect(s.widens).toBe(widens);
    expect(s.blind).toBe(true);
    expect(s.notShown).toEqual(['the sealed content of the document']);
    expect(s.complete).toBe(false);
  });
});

describe('summarize refuses what it cannot render faithfully', () => {
  it('an unknown domain', () => {
    expect(() => summarize('machine/pair-secret/v2' as never, {}, opts)).toThrow(/machine\/pair-secret\/v2/);
  });

  it('an invalid body (it never renders a body no machine would accept)', () => {
    expect(() => summarize(REVOCATION_DOMAIN, { v: 1 }, opts)).toThrow(/revocation/);
  });
});

describe('summary of policy-op/v1 (golden)', () => {
  it('says in plain words what is removed and blocked, on which machine and until when, and that nothing is granted', () => {
    const s = summarize(POLICY_OP_DOMAIN, policyOpBody(), opts);
    expect(s.text).toBe(
      [
        `Restrict machine ${U3}: remove 2 allowed commands and block 1 command (nothing is granted)`,
        `Signed by admin key ${ADMIN_ID}, on machine ${U2}`,
        'Issued 2027-01-15T08:00:00Z; the machine takes it from 2027-01-15T08:00:00Z until 2027-01-18T08:00:00Z (after that it refuses it: sign again)',
        `Restriction id ${OP_ID}, op level 1`,
        '  Remove from the list for every peer, and from the own lists that allow the same command: sh "uptime"',
        `  Remove from the own list of peer ${U1}: bash "<@flow> show" (the alias stands for "/usr/bin/flow show")`,
        '  Block (refused before any allow): bash "rm -rf /"',
        'A restriction only removes or blocks. Lifting it needs a whole policy signed after a read of the machine',
      ].join('\n'),
    );
    expect(s.widens).toBe(false);
    expect(s.widenCount).toBe(0);
    expect(s.complete).toBe(true);
    expect(s.lines.some(l => l.widens)).toBe(false);
  });

  it('a scope of list is said, a singular title is worded, and every leaf changed in turn changes the summary', () => {
    const base = summarize(POLICY_OP_DOMAIN, policyOpBody(), opts).text;
    const scoped = policyOpBody();
    (scoped.items as Array<Record<string, unknown>>)[0]!.scope = 'list';
    expect(summarize(POLICY_OP_DOMAIN, scoped, opts).text).toContain('Remove from the list for every peer only: sh "uptime"');
    const one = { ...policyOpBody(), items: [{ list: 'deny', shell: 'sh', text: 'reboot', action: 'put', expanded: 'reboot' }] };
    expect(summarize(POLICY_OP_DOMAIN, one, opts).text.split('\n')[0]).toBe(`Restrict machine ${U3}: block 1 command (nothing is granted)`);
    const edits: Array<(b: Record<string, unknown>) => void> = [
      b => { b.id = 'P'.repeat(22); },
      b => { b.target = U1; },
      b => { b.signer = U1; },
      b => { b.adminKeyId = 'f'.repeat(32); },
      b => { b.issuedAt = NOW + 1; },
      b => { b.notBefore = NOW + 1; },
      b => { b.notAfter = NOW + 4 * 86_400; },
      b => { (b.items as Array<Record<string, unknown>>)[0]!.text = 'uptime2'; (b.items as Array<Record<string, unknown>>)[0]!.expanded = 'uptime2'; },
      b => { (b.items as Array<Record<string, unknown>>)[0]!.shell = 'bash'; },
      b => { (b.items as Array<Record<string, unknown>>)[1]!.list = `peers.${U2}`; },
      b => { (b.items as Array<Record<string, unknown>>)[1]!.expanded = '/usr/bin/other show'; },
      b => { (b.items as Array<Record<string, unknown>>)[2]!.text = 'rm -rf /home'; (b.items as Array<Record<string, unknown>>)[2]!.expanded = 'rm -rf /home'; },
      b => { (b.items as Array<Record<string, unknown>>).reverse(); },
    ];
    for (const [i, edit] of edits.entries()) {
      const b = policyOpBody();
      edit(b);
      expect(summarize(POLICY_OP_DOMAIN, b, opts).text, `edit ${i}`).not.toBe(base);
    }
  });

  it('refuses a body the target would refuse (an allow, an unblock, an unknown field) with the cause', () => {
    expect(() => summarize(POLICY_OP_DOMAIN, { ...policyOpBody(), items: [{ list: 'defaults', shell: 'sh', text: 'uptime', action: 'put', expanded: 'uptime' }] }, opts)).toThrow(/never an op/);
    expect(() => summarize(POLICY_OP_DOMAIN, { ...policyOpBody(), extra: 1 }, opts)).toThrow(/unknown field "extra"/);
  });
});

describe('summary of a version 6 policy (reads and resets)', () => {
  it('names the restrictions it folded, the digest, and says the machine drops them', () => {
    const s = summarize(POLICY_DOMAIN, policyReadsBody(), opts);
    expect(s.text).toContain('Policy format version 6');
    expect(s.text).toContain('Folds 2 restrictions the machine retained (read from it before signing; the machine drops them once it installs this list)');
    expect(s.text).toContain(`restriction ${'A'.repeat(22)}`);
    expect(s.text).toContain(`restriction ${'B'.repeat(22)}`);
    expect(s.text).toContain(`Digest of what was read ${'ab'.repeat(32)}`);
  });

  it('a reset names its token and says the machine drops every restriction it retained', () => {
    const s = summarize(POLICY_DOMAIN, policyResetsBody(), opts);
    expect(s.text).toContain(`Answers a reset of a damaged restriction store (token ${'R'.repeat(22)}): the machine drops every restriction it retained`);
  });

  it('a policy without reads or resets shows neither line, and every id and the digest changed in turn change the summary', () => {
    expect(summarize(POLICY_DOMAIN, policyBody(), opts).text).not.toMatch(/Folds|reset/);
    const base = summarize(POLICY_DOMAIN, policyReadsBody(), opts).text;
    const a = policyReadsBody();
    (a.reads as { digest: string }).digest = 'cd'.repeat(32);
    expect(summarize(POLICY_DOMAIN, a, opts).text).not.toBe(base);
    const b = policyReadsBody();
    (b.reads as { ids: string[] }).ids = ['A'.repeat(22), 'C'.repeat(22)];
    expect(summarize(POLICY_DOMAIN, b, opts).text).not.toBe(base);
  });

  it('shows at most the budget of ids and says how many more (never silent), with the complete flag false', () => {
    const many = { ...policyReadsBody(), reads: { ids: Array.from({ length: 40 }, (_, i) => `${String(i).padStart(4, '0')}${'a'.repeat(18)}`), digest: 'ab'.repeat(32) } };
    const s = summarize(POLICY_DOMAIN, many, opts);
    expect(s.text).toContain('+10 more restrictions not shown');
    expect(s.omitted).toBe(10);
    expect(s.omittedWidening).toBe(0);
    expect(s.complete).toBe(false);
  });
});
