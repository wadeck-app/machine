import { describe, expect, it } from 'vitest';
import type { Candidate } from '@wadeck-app/machine-core';
import { pickFromScan } from './joinScan.js';

// The screen of the LAN scan of `machine join` (no relay, no --via), text for text. The scan and the question are injected: no datagram is sent.

const desktop: Candidate = { name: 'desktop', host: '192.168.1.220', port: 47921, fingerprint: '442A-3747' };
const laptop: Candidate = { name: 'laptop', host: '192.168.1.31', port: 47921, fingerprint: '1B2C-3D4E' };

async function screen(candidates: Candidate[], answer: string, omitted = 0) {
  const said: string[] = [];
  const asked: string[] = [];
  const result = await pickFromScan({ scan: async () => ({ candidates, omitted }), ask: async (l) => (asked.push(l), answer), say: (t) => said.push(t) });
  return { text: said.join(''), asked, result };
}

describe('machine join (LAN scan): exact screen', () => {
  it('several machines: one per line, aligned columns, the number to type, a column that says the fingerprints are only announced, one question', async () => {
    const r = await screen([desktop, laptop], '2');
    expect(r.text).toBe(
      '\n  Looking for machines on this LAN, about 3 s...\n' +
        '\n  2 machines answered:\n\n' +
        '      #   Machine   Address               Announced\n' +
        '      1   desktop   192.168.1.220:47921   442A-3747-...\n' +
        '      2   laptop    192.168.1.31:47921    1B2C-3D4E-...\n' +
        '\n',
    );
    expect(r.asked).toEqual(['  Machine to join, 1-2 (Enter cancels): ']);
    expect(r.result).toEqual({ ok: true, address: { host: '192.168.1.31', port: 47921 }, name: 'laptop', fingerprint: '1B2C-3D4E' });
  });

  it('one machine: still asked, never picked by itself', async () => {
    const r = await screen([desktop], '1');
    expect(r.text).toContain('\n  1 machine answered:\n\n      #   Machine   Address               Announced\n      1   desktop   192.168.1.220:47921   442A-3747-...\n');
    expect(r.asked).toEqual(['  Machine to join (Enter cancels): ']);
  });

  it('a cut list says how many more answered and how to reach one', async () => {
    const r = await screen([desktop], '', 3);
    expect(r.text).toContain('\n  [info] 3 more answered and are not shown (at most 2 per address, 16 in all). To reach one, run:   machine join --via <host:port>\n');
  });
});
