import { describe, expect, it } from 'vitest';
import { DELIVERY_FAILURE_KINDS, deliveryFailureOf, deliveryFailureSentence, parseDeliveryFailure, type DeliveryFailureFacts } from './deliveryFailure.js';

// One table: cause -> line -> next step -> action. The page row and the daemon sentence say the same thing, so the sentence the daemon writes is parsed back by the page.

const FILE = '~/.machine/policies/2222.pending.json';
const facts = (over: Partial<DeliveryFailureFacts> & Pick<DeliveryFailureFacts, 'kind'>): DeliveryFailureFacts => ({ machine: 'thinkcentre', version: 6, cause: 'x', ...over });

describe('the table', () => {
  it('has one row per kind, each with a line, a next step and an action that can work', () => {
    for (const kind of DELIVERY_FAILURE_KINDS) {
      const view = deliveryFailureOf(facts({ kind, cause: 'connect ETIMEDOUT', remoteVersion: 7, reason: 'install-refused', command: `machine admin distribute --policy ${FILE}` }));
      expect(view.kind).toBe(kind);
      expect(view.line, kind).not.toMatch(/See Details/i);
      expect(view.line.length, kind).toBeGreaterThan(10);
      expect(view.next, kind).not.toBe('');
      expect(view.action, kind).toBeDefined();
    }
  });

  it('offline and asleep: Retry delivery (the daemon keeps the policy for it)', () => {
    const offline = deliveryFailureOf(facts({ kind: 'offline', cause: 'connect ETIMEDOUT' }));
    expect(offline.line).toBe('thinkcentre is offline: signed, not delivered');
    expect(offline.action).toEqual({ kind: 'retry', label: 'Retry delivery' });
    const asleep = deliveryFailureOf(facts({ kind: 'asleep', cause: 'no answer after 60 s and a wake packet' }));
    expect(asleep.line).toBe('thinkcentre did not wake: signed, not delivered');
    expect(asleep.action.kind).toBe('retry');
    expect(asleep.next).toMatch(/wake/i);
  });

  it('stale-base: the policy moved, the fix is to reload and allow again (never Retry: the same document would be refused again)', () => {
    const view = deliveryFailureOf(facts({ kind: 'stale-base', cause: 'stale-base', remoteVersion: 50 }));
    expect(view.line).toBe('thinkcentre changed after it was read (it is at version 50): nothing is in force');
    expect(view.action).toEqual({ kind: 'allow-again', label: 'Reload and allow again' });
  });

  it('target refused: names the reason and offers the command that reads its real state', () => {
    const view = deliveryFailureOf(facts({ kind: 'refused', reason: 'unverified', cause: 'thinkcentre refused the document (unverified)' }));
    expect(view.line).toContain('thinkcentre refused the policy');
    expect(view.action).toEqual({ kind: 'copy-command', label: 'Copy command', command: 'machine admin policy refresh thinkcentre' });
  });

  it('relay refused and no route: the command that sends the recorded policy again, from the facts', () => {
    const command = `machine admin distribute --policy ${FILE}`;
    for (const kind of ['relay-refused', 'no-route'] as const) {
      const view = deliveryFailureOf(facts({ kind, command, cause: 'HTTP 503' }));
      expect(view.action).toEqual({ kind: 'copy-command', label: 'Copy command', command });
    }
  });

  it('a copy-command kind without its command is a bug: it throws instead of offering a dead button', () => {
    expect(() => deliveryFailureOf(facts({ kind: 'relay-refused' }))).toThrow(/command/);
  });
});

describe('the sentence of the daemon and its parser', () => {
  it.each(DELIVERY_FAILURE_KINDS.filter((k) => k !== 'offline' && k !== 'asleep'))('%s: what the daemon writes is what the page reads back', (kind) => {
    const f = facts({ kind, cause: kind === 'stale-base' ? 'stale-base' : 'HTTP 503', remoteVersion: 50, reason: 'install-refused', command: `machine admin distribute --policy ${FILE}` });
    const sentence = deliveryFailureSentence(f);
    const parsed = parseDeliveryFailure(sentence);
    expect(parsed, sentence).toBeDefined();
    expect(parsed?.kind).toBe(kind);
    expect(parsed?.machine).toBe('thinkcentre');
    expect(parsed?.version).toBe(6);
    expect(parsed?.command).toBe(kind === 'stale-base' ? undefined : f.command);
  });

  it('the stale-base sentence carries both versions and says the pending copy was dropped', () => {
    const sentence = deliveryFailureSentence(facts({ kind: 'stale-base', cause: 'stale-base', remoteVersion: 50, baseVersion: 0 }));
    expect(sentence).toContain('is at version 50');
    expect(sentence).toContain('edited from version 0');
    expect(sentence).toMatch(/pending copy was dropped/);
    expect(parseDeliveryFailure(sentence)?.remoteVersion).toBe(50);
  });

  it('a message that is not a delivery failure is not recognised (the caller keeps its own text)', () => {
    expect(parseDeliveryFailure('the passphrase is wrong')).toBeUndefined();
    expect(parseDeliveryFailure('')).toBeUndefined();
  });

  it('the cause is bounded and printable', () => {
    const sentence = deliveryFailureSentence(facts({ kind: 'refused', reason: 'x', cause: `a${'b'.repeat(900)}\u001b[31m` }));
    expect(sentence.length).toBeLessThan(900);
    expect(sentence).not.toContain('\u001b');
  });
});

describe('the offline causes', () => {
  it('a wake sentence means asleep, anything else means offline', async () => {
    const { offlineKindOf } = await import('./deliveryFailure.js');
    expect(offlineKindOf('no answer from "thinkcentre" after 60 s and 3 magic packets. Wake-on-LAN gives no acknowledgement')).toBe('asleep');
    expect(offlineKindOf('connect ETIMEDOUT')).toBe('offline');
    expect(offlineKindOf(undefined)).toBe('offline');
  });
});
