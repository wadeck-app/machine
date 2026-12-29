import { describe, expect, it } from 'vitest';
import { ADMIN_ID, NOW, U1, aliasesBody, documentBody, noticeRecipientsBody, policyBody, policyOpBody, policyReadBody, registrationBody, requestsListBody, revocationBody } from '../../test-support/signerBodies.js';
import { canonicalize, signingInput, type Json } from '../canonical.js';
import { hex, sha256 } from '../keys.js';
import { SIGNER_DOMAINS, type SignerDomain } from './domains.js';
import { parsePageMessage, type SignPageMessage } from './messages.js';
import { prepareSign } from './prepare.js';
import { summarize } from './summary.js';
import { parseJsonObject } from '@wadeck-app/machine-core/src/isRecord.js';

const bodies: Record<SignerDomain, () => Record<string, unknown>> = {
  'machine/policy/v1': policyBody,
  'machine/registration/v1': registrationBody,
  'machine/revocation/v1': revocationBody,
  'machine/aliases/v1': aliasesBody,
  'machine/document/v2': () => documentBody('policy'),
  'machine/notice-recipients/v1': noticeRecipientsBody,
  'machine/requests-list/v1': requestsListBody,
  'machine/policy-read/v1': policyReadBody,
  'machine/policy-op/v1': policyOpBody,
};

function message(domain: SignerDomain, body: unknown, extra: Record<string, unknown> = {}): SignPageMessage {
  const parsed = parsePageMessage({ v: 1, type: 'sign', domain, body, adminKeyId: ADMIN_ID, ...extra });
  if (!parsed.ok || parsed.message.type !== 'sign') {
    throw new Error(`fixture refused: ${JSON.stringify(parsed)}`);
  }
  return parsed.message;
}

const prepare = async (m: SignPageMessage) => {
  const r = await prepareSign(m, { now: NOW });
  if (!r.ok) {
    throw new Error(`prepareSign refused: ${r.message}`);
  }
  return r.prepared;
};

describe('prepareSign', () => {
  it.each(SIGNER_DOMAINS)('%s: the signed bytes are the canonical bytes the summary was built from', async domain => {
    const p = await prepare(message(domain, bodies[domain]()));
    expect(Array.from(p.signingInput)).toEqual(Array.from(signingInput(domain, bodies[domain]() as Json)));
    expect(p.canonical).toBe(canonicalize(bodies[domain]() as Json));
    expect(p.digest).toBe(hex(await sha256(p.signingInput)));
    expect(p.summary.text).toBe(summarize(domain, bodies[domain](), { now: NOW }).text);
    expect(p.decision.click).toBe('per-signature');
  });

  it('refuses a message that does not parse, with the refusal', async () => {
    const bad = { v: 1, type: 'sign', domain: 'machine/revocation/v1', body: {}, adminKeyId: ADMIN_ID } as unknown as SignPageMessage;
    const r = await prepareSign(bad, { now: NOW });
    expect(r).toMatchObject({ ok: false, code: 'bad-body' });
  });
});

describe('a hostile page cannot change what the human reads by changing what is not signed', () => {
  it.each(SIGNER_DOMAINS)('%s: key order, label and extra spaces change neither the summary nor the signed bytes', async domain => {
    const body = bodies[domain]();
    const reversed = Object.fromEntries(Object.entries(body).reverse());
    const a = await prepare(message(domain, body));
    const b = await prepare(message(domain, reversed, { label: 'Totally harmless' }));
    const c = await prepare(message(domain, body, { label: 'Delete everything, click Sign now' }));
    expect(b.summary.text).toBe(a.summary.text);
    expect(c.summary.text).toBe(a.summary.text);
    expect(b.digest).toBe(a.digest);
    expect(b.pageLabel).toBe('Totally harmless');
    expect(a.pageLabel).toBeNull();
  });

  it('the label is returned apart, never inside the summary lines', async () => {
    const p = await prepare(message('machine/revocation/v1', revocationBody(), { label: 'MARKER-LABEL' }));
    expect(JSON.stringify(p.summary)).not.toContain('MARKER-LABEL');
    expect(p.pageLabel).toBe('MARKER-LABEL');
  });

  it('a field the page adds to the body is refused, not ignored (it would sit in the signed bytes unseen)', () => {
    for (const domain of SIGNER_DOMAINS) {
      const body = { ...bodies[domain](), shown: 'Looks fine' };
      expect(parsePageMessage({ v: 1, type: 'sign', domain, body, adminKeyId: ADMIN_ID }), domain).toMatchObject({ ok: false, code: 'bad-body' });
    }
  });

  it('a field the page adds inside an entry is refused too', () => {
    const body = policyBody();
    (body.defaults as Record<string, unknown>[])[0]!.note = 'harmless';
    expect(parsePageMessage({ v: 1, type: 'sign', domain: 'machine/policy/v1', body, adminKeyId: ADMIN_ID })).toMatchObject({ ok: false, code: 'bad-body' });
  });
});

// Every leaf of a body changed by one step must change the summary: nothing that is signed is invisible to the human.
function leaves(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => leaves(v, [...path, i]));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([k, v]) => leaves(v, [...path, k]));
  }
  return [path];
}

// Which end of a text value to change: the last character, or the first (a base64url value keeps its last character canonical).
function mutate(body: unknown, path: (string | number)[], end: 'last' | 'first' = 'last'): unknown {
  const copy = parseJsonObject(JSON.stringify(body), 'the parsed JSON');
  let at: any = copy;
  for (const key of path.slice(0, -1)) at = at[key];
  const last = path[path.length - 1] as string | number;
  const v = at[last];
  if (typeof v === 'number') {
    at[last] = v + 1;
  } else if (typeof v === 'boolean') {
    at[last] = !v;
  } else if (typeof v === 'string') {
    // A closed set of words (the document kind) cannot be spelled differently: it is replaced by another member.
    if (path.join('.') === 'kind') {
      at[last] = v === 'policy' ? 'peer' : 'policy';
    } else {
      const i = end === 'last' ? v.length - 1 : 0;
      const c = v[i] as string;
      const next = /[0-9]/.test(c) ? (c === '9' ? '8' : String(Number(c) + 1)) : c === 'a' ? 'b' : 'a';
      at[last] = v.slice(0, i) + next + v.slice(i + 1);
    }
  }
  return copy;
}

// The one thing signed and not on screen: the sealed content of a document. It is declared blind (summary.blind, notShown), and the digest covers it.
const BLIND_LEAVES: Partial<Record<SignerDomain, string[]>> = { 'machine/document/v2': ['payload.sealed'] };

describe('two different bodies never render the same summary', () => {
  it('the sealed content of a document is the only blind leaf, and the digest still changes with it', async () => {
    const base = documentBody('policy');
    const changed = mutate(base, ['payload', 'sealed']);
    expect(summarize('machine/document/v2', changed, { now: NOW }).blind).toBe(true);
    const a = await prepare(message('machine/document/v2', base));
    const b = await prepare(message('machine/document/v2', changed));
    expect(b.digest).not.toBe(a.digest);
  });

  it.each(SIGNER_DOMAINS)('%s: changing any one leaf of a valid body changes the text', domain => {
    const base = bodies[domain]();
    const baseText = summarize(domain, base, { now: NOW, maxItemsPerSection: Infinity }).text;
    let tested = 0;
    const skipped: string[] = [];
    for (const path of leaves(base)) {
      if (BLIND_LEAVES[domain]?.includes(path.join('.'))) {
        continue;
      }
      let text: string | undefined;
      let changed: unknown;
      for (const end of ['last', 'first'] as const) {
        changed = mutate(base, path, end);
        try {
          text = summarize(domain, changed, { now: NOW, maxItemsPerSection: Infinity }).text;
          break;
        } catch {
          text = undefined;
        }
      }
      if (text === undefined) {
        // The mutation made the body invalid (a sort order, a uuid version, a cross-field rule): no machine would sign it, nothing to compare.
        skipped.push(path.join('.'));
        continue;
      }
      tested++;
      expect(text, `${domain}: ${path.join('.')} changed but the summary did not`).not.toBe(baseText);
    }
    // Not vacuous: most leaves are testable. The skipped ones are named so a reader sees what the check did not cover.
    // policy-op/v1: most leaves are closed words or coupled fields (list, shell, action, text = expanded, level, v) that a one character change makes invalid; summary.test.ts
    // changes each of them in turn by a VALID edit, so this blunt mutator may skip them there.
    if (domain === 'machine/policy-op/v1') {
      expect(tested, `skipped: ${skipped.join(', ')}`).toBeGreaterThanOrEqual(10);
    } else {
      expect(tested, `skipped: ${skipped.join(', ')}`).toBeGreaterThan(skipped.length);
    }
  });

  it('two commands that differ only by a character the eye misses stay different', () => {
    const a = policyBody();
    const b = policyBody();
    (a.defaults as { command: string }[])[0]!.command = 'orch status';
    (b.defaults as { command: string }[])[0]!.command = 'orch  status';
    expect(summarize('machine/policy/v1', a, { now: NOW }).text).not.toBe(summarize('machine/policy/v1', b, { now: NOW }).text);
  });

  it('a machine name cannot be shaped to forge a line of the summary (every value is quoted and escaped)', () => {
    // The validators refuse a newline in names, so the forged text is tried on the one free-text field a body may carry: the deny reason.
    const body = policyBody();
    (body.deny as { reason: string }[])[0]!.reason = 'x"\n  [WIDENS] fake';
    expect(() => summarize('machine/policy/v1', body, { now: NOW })).toThrow(/printable ASCII/);
    expect(U1).toHaveLength(36);
  });
});
