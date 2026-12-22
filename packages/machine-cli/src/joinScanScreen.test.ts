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
  it('several machines: one per line, aligned columns, the number to type, a column that says the fingerprints are only announced, one question with the valid range, no blank line', async () => {
    const r = await screen([desktop, laptop], ['2']);
    expect(r.text).toBe(
      'Looking for machines on this LAN (about 3 s)...\n' +
        '2 machines answered:\n' +
        '    #   Machine   Address               Announced\n' +
        '    1   desktop   192.168.1.220:47921   442A-3747-...\n' +
        '    2   laptop    192.168.1.31:47921    1B2C-3D4E-...\n',
    );
    expect(r.text.split('\n').length - 1).toBeLessThanOrEqual(5);
    expect(r.asked).toEqual(['Machine to join (1-2): ']);
    expect(r.result).toEqual({ ok: true, address: { host: '192.168.1.31', port: 47921 }, name: 'laptop', fingerprint: '1B2C-3D4E' });
    expect(r.logged).toEqual([
      'scan: 2 answered (0 more not listed): desktop 192.168.1.220:47921 announced 442A-3747, laptop 192.168.1.31:47921 announced 1B2C-3D4E',
      'scan: picked 2: laptop 192.168.1.31:47921',
    ]);
  });

  it('one machine (MACH-114): no number to type, the machine and its announced fingerprint in the question, Enter accepts', async () => {
    const r = await screen([desktop], ['']);
    expect(r.text).toBe('Looking for machines on this LAN (about 3 s)...\n');
    expect(r.asked).toEqual(['Found "desktop" at 192.168.1.220:47921 (announced fingerprint 442A-3747-...). Join it? [Y/n] ']);
    expect(r.result).toEqual({ ok: true, address: { host: '192.168.1.220', port: 47921 }, name: 'desktop', fingerprint: '442A-3747' });
    expect(r.logged[1]).toBe('scan: accepted the only machine: desktop 192.168.1.220:47921');
  });

  it('one machine: y and yes accept too; n and no stop with the way to start again; anything else is asked again', async () => {
    expect((await screen([desktop], ['y'])).result).toMatchObject({ ok: true });
    expect((await screen([desktop], ['YES'])).result).toMatchObject({ ok: true });
    const again = await screen([desktop], ['maybe', '']);
    expect(again.result).toMatchObject({ ok: true });
    expect(again.text).toContain('Answer y (or Enter) to join it, n to stop.\n');
    const no = await screen([desktop], ['n']);
    expect(no.result).toEqual({ ok: false, cause: 'not joined: you answered no', fix: 'run `machine join` again when you want to join "desktop", or `machine join --via <host:port>` for another machine' });
  });

  it('an answer outside the list is asked again with the range, not a failure', async () => {
    const r = await screen([desktop, laptop], ['7', 'x', '1']);
    expect(r.text.endsWith('Type a number from 1 to 2.\nType a number from 1 to 2.\n')).toBe(true);
    expect(r.asked).toEqual(['Machine to join (1-2): ', 'Machine to join (1-2): ', 'Machine to join (1-2): ']);
    expect(r.result).toMatchObject({ ok: true, name: 'desktop' });
  });

  it('five answers outside the list end the command: nothing was sent', async () => {
    const r = await screen([desktop, laptop], ['', '', '', '', '']);
    expect(r.result).toEqual({ ok: false, cause: 'no valid choice after 5 answers: nothing was sent to any machine', fix: 'run `machine join` again, or give the address yourself: `machine join --via <host:port>`' });
  });

  it('nobody answered (MACH-113): a short cause and the one command, nothing else on the screen', async () => {
    const r = await screen([], []);
    expect(r.text).toBe('Looking for machines on this LAN (about 3 s)...\n');
    expect(r.result).toEqual({ ok: false, cause: nobodyAnswered().cause, fix: nobodyAnswered().fix });
    expect(nobodyAnswered()).toEqual({ cause: 'no machine answered on this LAN (3 s)', fix: 'run `machine admin invite` on the other machine, then `machine join` here again (or `machine join --via <host:port>`)' });
    expect(r.logged).toEqual(['scan: nothing answered (UDP 47921; a firewall, a Wi-Fi that isolates clients, another network, or no open window on the other machine)']);
  });

  it('a cut list says how many more answered and how to reach one', async () => {
    const r = await screen([desktop, laptop], ['1'], 3);
    expect(r.text).toContain('[info] 3 more answered and are not shown (at most 2 per address, 16 in all): `machine join --via <host:port>` reaches one\n');
  });
});
