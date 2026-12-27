import { describe, expect, it } from 'vitest';
import type { SignedDocument } from '@wadeck-app/machine-core';
import type { CarryFanOut, CarryHandOver, CarryHandOverInput } from './carryOrigin.js';
import { deliveryMachines } from './deliveryMachines.js';
import type { DirectAttempt } from './directDelivery.js';
import { emptyReport, formatDistribution, put, type DeliveryContext } from './distribute.js';
import { noRelayClient } from './noRelayClient.js';
import type { RelayClient } from './relayClient.js';

// carriers.md WP-11 / WP-12: `put` of distribute.ts is the ONE place where every distribution path (approval, revocation, policy, restriction op, aliases, notices) hands
// a document to the carriers after a failed direct delivery; the report then names the machines that said they hold it, as a claim.

const doc = (id: string, kind = 'peer'): SignedDocument => ({ body: { id, kind } }) as unknown as SignedDocument;
const mac = { uuid: '11111111-1111-4111-8111-111111111111', name: 'mac-m2' };
const unreachable: DirectAttempt = { ok: false, code: 'unreachable', cause: 'connect ECONNREFUSED', ms: 5 };

const handed = (names: string[], over: Partial<CarryHandOver> = {}): CarryHandOver => ({
  carried: true,
  holders: names.map((name, i) => ({ uuid: `${i + 3}${i + 3}${i + 3}${i + 3}${i + 3}${i + 3}${i + 3}${i + 3}-3333-4333-8333-333333333333`, name })),
  refusals: [],
  noPeer: names.length === 0,
  message: names.length === 0 ? 'only this machine holds it' : '',
  ...over,
});

function fixture(over: { direct?: DirectAttempt | 'absent'; hand?: CarryHandOver | Error | 'absent'; relay?: RelayClient } = {}) {
  const asked: CarryHandOverInput[] = [];
  const hand = over.hand ?? handed(['thinkcentre', 'yoga6']);
  const carry: CarryFanOut = {
    handOver: async (input) => {
      asked.push(input);
      if (hand instanceof Error) {
        throw hand;
      }
      return hand === 'absent' ? handed([]) : hand;
    },
  };
  const direct = over.direct ?? unreachable;
  const sender: DeliveryContext = {
    client: over.relay ?? noRelayClient(),
    adminUuid: 'admin',
    now: () => 1000,
    configDir: 'unused',
    ...(direct === 'absent' ? {} : { direct: async () => direct }),
    ...(over.hand === 'absent' ? {} : { carry }),
  };
  return { sender, asked };
}

describe('put hands a document that was not taken to the carriers', () => {
  it('an unreachable machine: the carry is asked with the outcome and the same document; the machine is held, no longer offline', async () => {
    const { sender, asked } = fixture();
    const report = emptyReport();
    report.machines = 1;
    await put(sender, report, mac, 'peer', () => doc('d1'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ to: mac, outcome: 'unreachable' });
    expect(asked[0]?.document.body.id).toBe('d1');
    expect(report.failures).toEqual([]);
    expect(report.offline ?? []).toEqual([]);
    expect(report.held).toEqual([{ toUuid: mac.uuid, toName: 'mac-m2', kind: 'peer', id: 'd1', by: ['thinkcentre', 'yoga6'], refusals: [] }]);
  });

  it('nothing is asked when the machine took the document', async () => {
    const { sender, asked } = fixture({ direct: { ok: true, outcome: 'installed', ms: 3 } });
    const report = emptyReport();
    await put(sender, report, mac, 'peer', () => doc('d1'));
    expect(asked).toEqual([]);
    expect(report.held).toBeUndefined();
  });

  it('nothing is asked when no direct attempt was made (no peer channel in use)', async () => {
    const { sender, asked } = fixture({ direct: 'absent' });
    const report = emptyReport();
    await put(sender, report, mac, 'peer', () => doc('d1'));
    expect(asked).toEqual([]);
  });

  it('a machine with no channel at all (unknown peer) is not carried for', async () => {
    const { sender, asked } = fixture({ direct: { ok: false, code: 'unknown-peer', cause: 'x', ms: 0 } });
    await put(sender, emptyReport(), mac, 'peer', () => doc('d1'));
    expect(asked).toEqual([]);
  });

  it('a content refusal reaches the fan-out as a reason (the planner skips it) and stays a failure on a relay-free machine', async () => {
    const { sender, asked } = fixture({ direct: { ok: false, code: 'refused', cause: 'mac-m2 refused the document (unverified)', ms: 1, refusal: { reason: 'unverified', message: 'm' } }, hand: { carried: false, holders: [], refusals: [], noPeer: false, message: 'refused', skipped: { reason: 'refused', message: 'refused' } } });
    const report = emptyReport();
    await put(sender, report, mac, 'peer', () => doc('d1'));
    expect(asked[0]?.outcome).toBe('unverified');
    expect(report.held).toBeUndefined();
    expect(report.failures).toHaveLength(1);
  });

  it('no other machine took it: the machine stays offline (today line) and the report says only this machine holds it', async () => {
    const { sender } = fixture({ hand: handed([]) });
    const report = emptyReport();
    await put(sender, report, mac, 'peer', () => doc('d1'));
    expect(report.offline).toHaveLength(1);
    expect(report.held).toEqual([{ toUuid: mac.uuid, toName: 'mac-m2', kind: 'peer', id: 'd1', by: [], refusals: [], note: 'only this machine holds it' }]);
    expect(formatDistribution(report, 'the approval', 'retry').out).toMatch(/mac-m2 +waiting: offline, not told yet/);
  });

  it('a fan-out that throws is a warning with its cause, the distribution goes on (never silent)', async () => {
    const { sender } = fixture({ hand: new Error('disk is read-only') });
    const report = emptyReport();
    await put(sender, report, mac, 'peer', () => doc('d1'));
    expect(report.warnings?.join('\n')).toMatch(/could not hand the peer document of mac-m2 to the other machines \(disk is read-only\)/);
    expect(report.offline).toHaveLength(1);
  });

  it('the own copy that cannot be written is a warning', async () => {
    const { sender } = fixture({ hand: handed(['thinkcentre'], { problem: '/x/carry-origin.json is not valid JSON' }) });
    const report = emptyReport();
    await put(sender, report, mac, 'peer', () => doc('d1'));
    expect(report.warnings?.join('\n')).toMatch(/carry-origin\.json is not valid JSON/);
  });

  it('with a relay the inbox still takes it too, and the report names both', async () => {
    const relay = { putInboxDocument: async () => undefined } as unknown as RelayClient;
    const { sender } = fixture({ relay });
    const report = emptyReport();
    report.machines = 1;
    await put(sender, report, mac, 'policy', () => doc('d1', 'policy'));
    expect(report.delivered).toBe(1);
    const out = formatDistribution(report, 'the policy', 'retry').out;
    expect(out).toContain('mac-m2');
    expect(out).toContain('held by thinkcentre, yoga6, this machine and the relay (reported by them)');
  });

  it('passes the sidecar of a policy to the fan-out', async () => {
    const { sender, asked } = fixture();
    await put(sender, emptyReport(), mac, 'policy', () => doc('d1', 'policy'), { kind: 'policy', policy: { version: 2 } as never });
    expect(asked[0]?.sidecar).toMatchObject({ kind: 'policy' });
  });
});

describe('the report names the carriers as a claim', () => {
  async function held(names: string[], note?: string) {
    const { sender } = fixture({ hand: handed(names) });
    const report = emptyReport();
    report.machines = 1;
    await put(sender, report, mac, 'peer', () => doc('d1'));
    return { report, text: formatDistribution(report, 'the approval', 'machine admin resend mac-m2') };
  }

  it('exact text: held by the carriers and this machine, reported by them; clean exit, no Fix line', async () => {
    const { text } = await held(['thinkcentre', 'midgard2']);
    expect(text.failed).toBe(false);
    expect(text.out).toContain('mac-m2   held by thinkcentre, midgard2, this machine (reported by them)');
    expect(text.out).not.toMatch(/Fix:/);
    expect(text.out).not.toMatch(/not told yet/);
  });

  it('one carrier only: a warning with the command that widens it', async () => {
    const { text } = await held(['thinkcentre']);
    expect(text.out).toContain('[warn] mac-m2 is held by 1 other machine only (thinkcentre): run `machine admin resend mac-m2` when another machine is online');
  });

  it('the page rows: not "waiting in the relay inbox"; offline without a relay, with the carriers named and no right claimed', async () => {
    const { report } = await held(['thinkcentre', 'yoga6']);
    const [row] = deliveryMachines(report, [mac], 'machine admin resend mac-m2');
    expect(row).toMatchObject({ uuid: mac.uuid, state: 'offline', heldBy: ['thinkcentre', 'yoga6', 'this machine'] });
    expect(row?.reason).toBe('held by thinkcentre, yoga6, this machine (reported by them): not applied until it signs an acknowledgement');
    expect(row?.next).toMatch(/applies it when it is back/);
  });

  it('with a relay too the row is inbox and still lists the carriers', async () => {
    const relay = { putInboxDocument: async () => undefined } as unknown as RelayClient;
    const { sender } = fixture({ relay });
    const report = emptyReport();
    await put(sender, report, mac, 'policy', () => doc('d1', 'policy'));
    expect(deliveryMachines(report, [mac], 'retry')[0]).toMatchObject({ state: 'inbox', heldBy: ['thinkcentre', 'yoga6', 'this machine'] });
  });

  it('a machine that took a document directly stays delivered even if another one of its documents is held', async () => {
    const { sender } = fixture({ hand: handed(['thinkcentre', 'yoga6']) });
    const report = emptyReport();
    await put(sender, report, mac, 'peer', () => doc('d1'));
    report.direct = [{ toUuid: mac.uuid, toName: 'mac-m2', kind: 'aliases', outcome: 'installed', ms: 1 }];
    expect(formatDistribution(report, 'x', 'r').out).toContain('held by');
  });
});
