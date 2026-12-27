import { describe, expect, it } from 'vitest';
import { allowSetDigest, manifestToWire } from './allowSet.js';
import { parseManifest, type Manifest } from './manifest.js';
import { MAX_SENT_SETS, dropSentSet, markSentSetDelivered, parseSentSetsData, recordSentSet, sentSetView, type SentSetsData } from './sentSets.js';
import { parseSetView } from './requestsList.js';

// The send-time store (MACH-250): what THIS machine asked a peer to keep, kept here BEFORE any read of the peer, so a sleeping target never hides it.
const SELF = { uuid: '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab', name: 'yoga6' };
const TARGET = { uuid: '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab', name: 'thinkcentre' };
const REQ = '5a4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;

function manifest(text = 'flow status'): Manifest {
  const parsed = parseManifest(JSON.stringify({ v: 1, name: 'sbx ssh', entries: [{ id: 'a', shell: 'sh', text }] }), 'sh');
  if (!parsed.ok) {
    throw new Error('invalid manifest');
  }
  return parsed.manifest;
}
const input = (over: Partial<Parameters<typeof recordSentSet>[1]> = {}) => ({ requestId: REQ, target: TARGET, manifest: manifest(), ttl: 86_400, now: NOW, ...over });
const empty: SentSetsData = { v: 1, sent: [] };

describe('recordSentSet', () => {
  it('stores the full manifest, target, id and time as pending delivery', () => {
    const data = recordSentSet(empty, input({ why: 'agent forwarding off' }));
    expect(data.sent).toHaveLength(1);
    const s = data.sent[0]!;
    expect(s).toMatchObject({ id: REQ, target: TARGET.uuid, targetName: 'thinkcentre', state: 'pending-delivery', sentAt: NOW, expiresAt: NOW + 86_400, name: 'sbx ssh', why: 'agent forwarding off', digest: allowSetDigest(manifest()) });
    expect(s.manifest).toEqual(manifestToWire(manifest()));
  });

  it('asking again for the same manifest on the same target replaces the record (no duplicate)', () => {
    const once = recordSentSet(empty, input());
    const twice = recordSentSet(once, input({ requestId: '6a4e28ba-2fa1-4d3b-a3f4-0123456789ab', now: NOW + 60 }));
    expect(twice.sent).toHaveLength(1);
    expect(twice.sent[0]).toMatchObject({ id: '6a4e28ba-2fa1-4d3b-a3f4-0123456789ab', sentAt: NOW + 60, state: 'pending-delivery' });
  });

  it('a full store of live records refuses loudly with the fix, never drops one silently', () => {
    let data = empty;
    for (let i = 0; i < MAX_SENT_SETS; i += 1) {
      data = recordSentSet(data, input({ requestId: `${(0x10000000 + i).toString(16)}-2fa1-4d3b-a3f4-0123456789ab`, manifest: manifest(`flow status ${i}`) }));
    }
    expect(() => recordSentSet(data, input({ requestId: '7a4e28ba-2fa1-4d3b-a3f4-0123456789ab', manifest: manifest('one more') }))).toThrow(/sent-sets\.json[\s\S]*withdraw|sent-sets\.json[\s\S]*Delete/);
  });

  it('expired records make room first', () => {
    let data = empty;
    for (let i = 0; i < MAX_SENT_SETS; i += 1) {
      data = recordSentSet(data, input({ requestId: `${(0x10000000 + i).toString(16)}-2fa1-4d3b-a3f4-0123456789ab`, manifest: manifest(`flow status ${i}`), ttl: 600 }));
    }
    const later = recordSentSet(data, input({ requestId: '7a4e28ba-2fa1-4d3b-a3f4-0123456789ab', manifest: manifest('one more'), now: NOW + 1000 }));
    expect(later.sent).toHaveLength(1);
  });
});

describe('markSentSetDelivered', () => {
  it('marks the record answered by the peer with the set id it assigned and the time', () => {
    const data = markSentSetDelivered(recordSentSet(empty, input()), { requestId: REQ, setId: '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab', now: NOW + 5 });
    expect(data.sent[0]).toMatchObject({ state: 'delivered', setId: '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab', deliveredAt: NOW + 5 });
  });

  it('a peer that stored nothing (everything already allowed) is delivered without a set id', () => {
    const data = markSentSetDelivered(recordSentSet(empty, input()), { requestId: REQ, now: NOW + 5 });
    expect(data.sent[0]).toMatchObject({ state: 'delivered', deliveredAt: NOW + 5 });
    expect(data.sent[0]!.setId).toBeUndefined();
  });

  it('an unknown request id changes nothing (the record may have been replaced by a newer ask)', () => {
    const before = recordSentSet(empty, input());
    expect(markSentSetDelivered(before, { requestId: '8a4e28ba-2fa1-4d3b-a3f4-0123456789ab', now: NOW })).toEqual(before);
  });
});

describe('sentSetView', () => {
  it('is read by the strict set parser of the page, labelled with this machine as the asker', () => {
    const data = recordSentSet(empty, input({ why: 'x' }));
    const view = parseSetView(sentSetView(data.sent[0]!, SELF));
    expect(view).toBeDefined();
    expect(view).toMatchObject({ id: REQ, peer: SELF.uuid, peerName: 'yoga6', name: 'sbx ssh', createdAt: NOW, expiresAt: NOW + 86_400, declined: [] });
    expect(view!.entries).toHaveLength(1);
  });

  it('uses the id the peer assigned once it answered (the id Allow and Deny name)', () => {
    const data = markSentSetDelivered(recordSentSet(empty, input()), { requestId: REQ, setId: '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab', now: NOW });
    expect(parseSetView(sentSetView(data.sent[0]!, SELF))!.id).toBe('9a4e28ba-2fa1-4d3b-a3f4-0123456789ab');
  });
});

describe('parseSentSetsData', () => {
  it('round-trips what was recorded', () => {
    const data = markSentSetDelivered(recordSentSet(empty, input({ why: 'w' })), { requestId: REQ, setId: '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab', now: NOW });
    expect(parseSentSetsData(JSON.parse(JSON.stringify(data)))).toEqual(data);
  });

  it.each([
    ['not an object', 'x'],
    ['a wrong version', { v: 2, sent: [] }],
    ['an unknown field', { v: 1, sent: [], extra: 1 }],
    ['a record that is not an object', { v: 1, sent: [1] }],
    ['a bad state', { v: 1, sent: [{ ...recordSentSet(empty, input()).sent[0], state: 'maybe' }] }],
    ['a digest that does not match the manifest', { v: 1, sent: [{ ...recordSentSet(empty, input()).sent[0], digest: 'a'.repeat(64) }] }],
    ['an unknown field in a record', { v: 1, sent: [{ ...recordSentSet(empty, input()).sent[0], secret: 'x' }] }],
  ])('refuses %s loudly, naming the file and the fix', (_name, raw) => {
    expect(() => parseSentSetsData(raw)).toThrow(/sent-sets\.json[\s\S]*Delete/);
  });
});

describe('dropSentSet', () => {
  it('removes the record of a request the peer refused, and only that one', () => {
    const two = recordSentSet(recordSentSet(empty, input()), input({ requestId: '6a4e28ba-2fa1-4d3b-a3f4-0123456789ab', manifest: manifest('other') }));
    expect(dropSentSet(two, REQ).sent.map((s) => s.id)).toEqual(['6a4e28ba-2fa1-4d3b-a3f4-0123456789ab']);
  });
});
