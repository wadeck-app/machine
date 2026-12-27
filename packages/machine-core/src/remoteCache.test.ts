import { describe, expect, it } from 'vitest';
import { allowSetDigest, manifestToWire } from './allowSet.js';
import { parseManifest } from './manifest.js';
import { parseRemoteCache, recordRemoteRead, remoteCacheToJson, type RemoteCacheData } from './remoteCache.js';
import { buildRequestsListAnswer, parseRequestsListAnswer, type ReadRequestsListAnswer } from './requestsList.js';

// The last successful read of a peer's requests and sets, kept per peer with its time (MACH-250): what the Requests page shows, labelled "as of <time>", when the peer does not answer.
const PEER = '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const CALLER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const ID = 'a1b2c3d4-0000-4000-8000-000000000000';
const NOW = 1_800_000_000;

function answer(): ReadRequestsListAnswer {
  const parsed = parseManifest(JSON.stringify({ v: 1, name: 'sbx ssh', entries: [{ id: 'a', shell: 'sh', text: 'flow status' }] }), 'sh');
  if (!parsed.ok) {
    throw new Error('invalid');
  }
  const set = { id: '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab', peer: CALLER, peerName: 'yoga6', digest: allowSetDigest(parsed.manifest), name: 'sbx ssh', createdAt: NOW - 100, expiresAt: NOW + 86_000, declined: [], manifest: manifestToWire(parsed.manifest) };
  const wire = buildRequestsListAnswer(
    {
      id: ID,
      machine: { uuid: PEER, name: 'thinkcentre' },
      policyMode: 'admin',
      now: NOW,
      chain: { ok: true },
      pendingTotal: 1,
      allowedNow: 0,
      waiting: [{ id: '00000001-0000-4000-8000-000000000000', peer: CALLER, shell: 'sh', command: 'echo hi', since: NOW - 5, deadline: NOW + 595 }],
      pending: [{ peer: CALLER, peerName: 'yoga6', shell: 'sh', command: 'ls', count: 2, firstSeen: NOW - 50, lastSeen: NOW - 10, reason: 'not-listed' }],
      sets: [set as never],
      setsTotal: 1,
    },
    1_048_576,
  );
  const parsedAnswer = parseRequestsListAnswer(JSON.parse(JSON.stringify(wire)), ID);
  if (!parsedAnswer.ok) {
    throw new Error(parsedAnswer.message);
  }
  return parsedAnswer.answer;
}
const empty: RemoteCacheData = { v: 1, peers: {} };

describe('remote read cache', () => {
  it('keeps the last read per peer with its time, and a newer read replaces it', () => {
    const once = recordRemoteRead(empty, PEER, answer(), NOW);
    expect(once.peers[PEER]).toMatchObject({ at: NOW });
    const twice = recordRemoteRead(once, PEER, answer(), NOW + 60);
    expect(Object.keys(twice.peers)).toEqual([PEER]);
    expect(twice.peers[PEER]?.at).toBe(NOW + 60);
  });

  it('survives the file: what is written is read again as the same answer, sets and requests included', () => {
    const data = recordRemoteRead(empty, PEER, answer(), NOW);
    const back = parseRemoteCache(JSON.parse(JSON.stringify(remoteCacheToJson(data))));
    expect(back).toEqual(data);
    expect(back.peers[PEER]?.answer.sets).toHaveLength(1);
    expect(back.peers[PEER]?.answer.waiting).toHaveLength(1);
  });

  it.each([
    ['not an object', 'x'],
    ['a wrong version', { v: 2, peers: {} }],
    ['a peer key that is not a UUID', { v: 1, peers: { nope: { at: NOW, answer: {} } } }],
    ['an answer that is not a requests list', { v: 1, peers: { [PEER]: { at: NOW, answer: { type: 'other' } } } }],
    ['an unknown field', { v: 1, peers: {}, extra: 1 }],
  ])('refuses %s loudly, naming the file and the fix', (_n, raw) => {
    expect(() => parseRemoteCache(raw)).toThrow(/remote-requests-cache\.json[\s\S]*Delete/);
  });
});
