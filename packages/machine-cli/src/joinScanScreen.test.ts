import { describe, expect, it } from 'vitest';
import type { Candidate } from '@wadeck-app/machine-core';
import { nobodyAnswered, pickFromScan } from './joinScan.js';

// The screen of the LAN scan of `machine join` (no relay, no --via), text for text. The scan and the question are injected: no datagram is sent.

const desktop: Candidate = { name: 'desktop', host: '192.168.1.220', port: 47921, fingerprint: '442A-3747' };
const laptop: Candidate = { name: 'laptop', host: '192.168.1.31', port: 47921, fingerprint: '1B2C-3D4E' };

async function screen(candidates: Candidate[], answers: string[], omitted = 0) {
  const said: string[] = [];
  const asked: string[] = [];
  const logged: string[] = [];
  const queue = [...answers];
  const result = await pickFromScan({ scan: async () => ({ candidates, omitted }), ask: async (l) => (asked.push(l), queue.shift() ?? ''), say: (t) => said.push(t), log: (l) => logged.push(l) });
  return { text: said.join(''), asked, result, logged };
}

describe('machine join (LAN scan): exact screen', () => {
  it('several machines: one per line, aligned columns, the number to type, a column that says the fingerprints are only announced, one question with the valid range', async () => {
    const r = await screen([desktop, laptop], ['2']);
    expect(r.text).toBe(
      '\n  Looking for machines on this LAN, about 3 s...\n' +
        '\n  2 machines answered:\n\n' +
        '      #   Machine   Address               Announced\n' +
        '      1   desktop   192.168.1.220:47921   442A-3747-...\n' +
        '      2   laptop    192.168.1.31:47921    1B2C-3D4E-...\n' +
        '\n',
    );
    expect(r.asked).toEqual(['  Machine to join (1-2): ']);
    expect(r.result).toEqual({ ok: true, address: { host: '192.168.1.31', port: 47921 }, name: 'laptop', fingerprint: '1B2C-3D4E' });
    expect(r.logged).toEqual([
      'scan: 2 answered (0 more not listed): desktop 192.168.1.220:47921 announced 442A-3747, laptop 192.168.1.31:47921 announced 1B2C-3D4E',
      'scan: picked 2: laptop 192.168.1.31:47921',
    ]);
  });

  it('one machine: still asked, never picked by itself, and Enter is not a way out (Ctrl-C is)', async () => {
    const r = await screen([desktop], ['', '1']);
    expect(r.text).toBe(
      '\n  Looking for machines on this LAN, about 3 s...\n' +
        '\n  1 machine answered:\n\n' +
        '      #   Machine   Address               Announced\n' +
        '      1   desktop   192.168.1.220:47921   442A-3747-...\n' +
        '\n' +
        '  Type a number from 1 to 1.\n',
    );
    expect(r.asked).toEqual(['  Machine to join (1): ', '  Machine to join (1): ']);
    expect(r.result).toMatchObject({ ok: true, name: 'desktop' });
  });

  it('an answer outside the list is asked again with the range, not a failure', async () => {
    const r = await screen([desktop, laptop], ['7', 'x', '1']);
    expect(r.text.endsWith('\n  Type a number from 1 to 2.\n  Type a number from 1 to 2.\n')).toBe(true);
    expect(r.asked).toEqual(['  Machine to join (1-2): ', '  Machine to join (1-2): ', '  Machine to join (1-2): ']);
    expect(r.result).toMatchObject({ ok: true, name: 'desktop' });
  });

  it('five answers outside the list end the command: nothing was sent', async () => {
    const r = await screen([desktop], ['', '', '', '', '']);
    expect(r.result).toEqual({ ok: false, message: 'no valid choice after 5 answers: nothing was sent to any machine. Run `machine join` again, or give the address yourself: `machine join --via <host:port>` (printed by `machine admin invite` on the machine of the network)' });
  });

  it('nobody answered: three short lines, what was searched and what to do on the other machine', async () => {
    const r = await screen([], []);
    expect(r.text).toBe('\n  Looking for machines on this LAN, about 3 s...\n');
    expect(r.result).toEqual({
      ok: false,
      message: 'no machine answered on this LAN (3 s).\n  On the other machine run `machine admin invite`, then run `machine join` here again.\n  Or give its address: `machine join --via <host:port>` (printed by `machine admin invite`).',
    });
    expect(nobodyAnswered().split('\n')).toHaveLength(3);
    expect(r.logged).toEqual(['scan: nothing answered (UDP 47921; a firewall, a Wi-Fi that isolates clients, another network, or no open window on the other machine)']);
  });

  it('a cut list says how many more answered and how to reach one', async () => {
    const r = await screen([desktop], ['1'], 3);
    expect(r.text).toContain('\n  [info] 3 more answered and are not shown (at most 2 per address, 16 in all). To reach one, run:   machine join --via <host:port>\n');
  });
});
