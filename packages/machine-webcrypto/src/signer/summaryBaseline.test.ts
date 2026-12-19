import type { PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { NOW, U1, U2, U3, policyBody } from '../../test-support/signerBodies.js';
import { POLICY_DOMAIN } from '../documents.js';
import { summarize } from './summary.js';

// policy/v1 against a baseline: the last policy this extension signed itself (spec browser-signer-extension.md section 18). The summary says what changed.

const base = (): PolicyBody => policyBody() as unknown as PolicyBody;
const next = (edit: (b: PolicyBody) => void): PolicyBody => {
  const b = structuredClone(base());
  b.version = 9;
  b.baseVersion = 8;
  edit(b);
  return b;
};
const sum = (body: PolicyBody, extra: { baseline?: PolicyBody; noBaselineReason?: string } = { baseline: base() }) => summarize(POLICY_DOMAIN, body, { now: NOW, ...extra });
const widening = (s: ReturnType<typeof sum>) => s.lines.filter(l => l.widens);

describe('summary of a policy against a baseline', () => {
  it('adding 3 commands: only these 3 lines widen, the rest is "unchanged since version 8"', () => {
    const s = sum(next(b => b.defaults.push({ shell: 'sh', command: 'a1' }, { shell: 'sh', command: 'a2' }, { shell: 'sh', command: 'a3' })));
    expect(s.baseline).toEqual({ version: 8, added: 3, removed: 0, unchanged: 4, otherWidened: 0 });
    expect(s.widens).toBe(true);
    expect(s.widenCount).toBe(3);
    expect(widening(s).map(l => l.text)).toEqual(['sh exact "a1" | permanent', 'sh exact "a2" | permanent', 'sh exact "a3" | permanent']);
    expect(s.text).toContain('bash exact "orch status" | permanent (unchanged since version 8)');
    expect(s.text).not.toMatch(/No previous version|No baseline/);
  });

  it('removing a command only: nothing widens and the removed command is listed', () => {
    const s = sum(next(b => b.defaults.splice(0, 1)));
    expect(s.baseline).toMatchObject({ added: 0, removed: 1 });
    expect(s.widens).toBe(false);
    expect(s.text).toContain('bash exact "orch status" | permanent (removed since version 8)');
  });

  it('the same policy again: nothing added, nothing removed, no widening', () => {
    const s = sum(next(() => {}));
    expect(s.baseline).toMatchObject({ added: 0, removed: 0, unchanged: 4 });
    expect(s.widens).toBe(false);
  });

  it('a longer lifetime or a changed input is a NEW entry (added) and the old one is removed', () => {
    const s = sum(next(b => { b.defaults[1] = { ...b.defaults[1], limits: { maxCalls: 5, expiresAt: NOW + 90 * 86_400, renewals: 2 } } as never; }));
    expect(s.baseline).toMatchObject({ added: 1, removed: 1 });
    expect(s.widens).toBe(true);
  });

  it('an entry moved from the default list to a peer list is added for that peer', () => {
    const s = sum(next(b => { b.peers[U2]!.push(b.defaults[0]!); }));
    expect(s.baseline).toMatchObject({ added: 1, removed: 0 });
    expect(s.widens).toBe(true);
  });

  it('dropping the own list of a peer widens (the peer falls back to the default list) and is said', () => {
    const s = sum(next(b => { delete b.peers[U2]; }));
    expect(s.baseline).toMatchObject({ added: 0, otherWidened: 1 });
    expect(s.widens).toBe(true);
    expect(s.text).toMatch(new RegExp(`Own list of peer ${U2} removed since version 8: this peer now gets the list for every peer`));
    expect(widening(s)).toHaveLength(1);
  });

  it('removing a blocked command widens (it can run again) and is said; adding one does not', () => {
    const removed = sum(next(b => { delete b.deny; b.v = 3; }));
    expect(removed.baseline).toMatchObject({ otherWidened: 1 });
    expect(removed.widens).toBe(true);
    expect(removed.text).toMatch(/bash exact "rm -rf \/" \| Unblocked since version 8/);
    const added = sum(next(b => { b.deny!.push({ shell: 'sh', command: 'halt' }); }));
    expect(added.widens).toBe(false);
  });

  it('beyond the budget only ADDED commands are widening and force the full view', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ shell: 'sh' as const, command: `c${i}` }));
    const s = summarize(POLICY_DOMAIN, next(b => b.defaults.push(...many)), { now: NOW, baseline: base() });
    expect(s.omittedWidening).toBe(10);
    expect(s.complete).toBe(false);
  });

  it('without a baseline everything is shown as granted and the note says why', () => {
    const s = sum(base(), { noBaselineReason: 'this extension never signed a policy for this machine' });
    expect(s.baseline).toBeNull();
    expect(s.text).toContain('No baseline, showing everything: this extension never signed a policy for this machine; every allowed command below is shown as granted');
    expect(s.widenCount).toBe(4);
  });

  it('a baseline for another machine or the same version as the body is refused loudly', () => {
    expect(() => sum(next(() => {}), { baseline: { ...base(), target: U3 } })).toThrow(/baseline.*target/);
    expect(() => sum(next(() => {}), { baseline: { ...base(), version: 5 } })).toThrow(/baseline.*version/);
    expect(U1).toBeTruthy();
  });
});
