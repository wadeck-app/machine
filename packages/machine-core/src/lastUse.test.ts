import { describe, expect, it } from 'vitest';
import { lastAcceptedUses } from './allowedUse.js';
import type { AllowedListView } from './allowedList.js';
import { foldAcceptedUses, lastUseKey, lookupLastUses } from './lastUse.js';

// WP A2 (spec section 3, tests 1 and 2): the usage stats, pure part. The fold of audit lines and the lookup of an allowed entry.

const PEER = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
let seq = 0;
const line = (entry: Record<string, unknown>, s = seq++): string => JSON.stringify({ seq: s, prev: 'p', hash: 'h', entry });
const accepted = (ts: string, extra: Record<string, unknown> = {}, s?: number): string => line({ ts, event: 'accepted', source: PEER, id: 'x', shell: 'sh', command: 'ls', ...extra }, s);
const e = (index: number, shell: 'sh' | 'cmd', text: string, typed = false) => ({ index, shell, text, typed, lifetime: 'permanent' });
const T = (iso: string): number => Date.parse(iso) / 1000;

describe('lastUseKey', () => {
  it('is a sha256 hex of source NUL shell NUL text, so the command text is not stored', () => {
    const k = lastUseKey(PEER, 'sh', 'ls');
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(k).toBe(lastUseKey(PEER, 'sh', 'ls'));
    expect(lastUseKey(PEER, 'cmd', 'ls')).not.toBe(k);
    expect(lastUseKey(OTHER, 'sh', 'ls')).not.toBe(k);
    // the separator prevents a shifted boundary from colliding
    expect(lastUseKey('a', 'bc', 'd')).not.toBe(lastUseKey('ab', 'c', 'd'));
  });
});

describe('foldAcceptedUses', () => {
  it('keeps the newest ts per tuple, whatever the order of the lines, and the highest seq', () => {
    const r = foldAcceptedUses([accepted('2026-11-10T10:00:00.000Z', {}, 0), accepted('2026-11-20T10:00:00.000Z', {}, 1), accepted('2026-11-15T10:00:00.000Z', {}, 2)]);
    expect(r.uses.get(lastUseKey(PEER, 'sh', 'ls'))).toBe(T('2026-11-20T10:00:00.000Z'));
    expect(r.throughSeq).toBe(2);
    expect(r.uses.size).toBe(1);
  });

  it('uses the template for a typed entry and the command otherwise', () => {
    const r = foldAcceptedUses([accepted('2026-11-20T10:00:00.000Z', { command: 'orch logs web', template: 'orch logs <j:name>' })]);
    expect(r.uses.has(lastUseKey(PEER, 'sh', 'orch logs <j:name>'))).toBe(true);
    expect(r.uses.has(lastUseKey(PEER, 'sh', 'orch logs web'))).toBe(false);
  });

  it('ignores non accepted events, counts damaged lines, and an accepted text inside a command is not an event', () => {
    const forged = line({ ts: '2026-11-20T10:00:00.000Z', event: 'refused', source: PEER, shell: 'sh', command: '{"event":"accepted","shell":"sh","command":"ls"}' });
    const r = foldAcceptedUses([forged, '{ broken', line({ ts: '2026-11-20T10:00:00.000Z', event: 'completed', id: 'x' })]);
    expect(r.uses.size).toBe(0);
    expect(r.damaged).toBe(1);
    expect(r.scanned).toBe(3);
  });

  it('afterSeq skips what is already folded in; throughSeq is null when no line has a seq', () => {
    const lines = [accepted('2026-11-10T10:00:00.000Z', {}, 5), accepted('2026-11-20T10:00:00.000Z', { command: 'uptime' }, 6)];
    const r = foldAcceptedUses(lines, { afterSeq: 5 });
    expect([...r.uses.keys()]).toEqual([lastUseKey(PEER, 'sh', 'uptime')]);
    expect(r.throughSeq).toBe(6);
    expect(foldAcceptedUses([]).throughSeq).toBeNull();
  });

  it('reports the first entry (seq and ts) so a journal that no longer starts at entry 1 is detected', () => {
    const r = foldAcceptedUses([accepted('2026-11-10T10:00:00.000Z', {}, 40), accepted('2026-11-11T10:00:00.000Z', {}, 41)]);
    expect(r.firstSeq).toBe(40);
    expect(r.firstTs).toBe('2026-11-10T10:00:00.000Z');
  });

  it('an accepted line without a usable shell, source, command or time is not a use', () => {
    const r = foldAcceptedUses([accepted('nope'), accepted('2026-11-20T10:00:00.000Z', { shell: 3 }), accepted('2026-11-20T10:00:00.000Z', { source: undefined }), accepted('2026-11-20T10:00:00.000Z', { command: undefined })]);
    expect(r.uses.size).toBe(0);
  });
});

describe('lookupLastUses gives the answers of lastAcceptedUses', () => {
  const lists: AllowedListView[] = [
    { scope: 'default', entries: [e(1, 'sh', 'ls'), e(2, 'sh', 'uptime'), e(3, 'sh', 'orch logs <j:name>', true), e(4, 'cmd', 'dir')] },
    { scope: 'peer', peer: { uuid: PEER, name: 'laptop' }, entries: [e(1, 'sh', 'ls'), e(2, 'sh', 'whoami')] },
  ];
  const journal = (): string[] => [
    accepted('2026-11-01T10:00:00.000Z', { source: OTHER }),
    accepted('2026-11-02T10:00:00.000Z', { source: PEER }),
    accepted('2026-11-03T10:00:00.000Z', { source: OTHER, command: 'uptime' }),
    accepted('2026-11-04T10:00:00.000Z', { source: OTHER, command: 'orch logs web', template: 'orch logs <j:name>' }),
    accepted('2026-11-05T10:00:00.000Z', { source: PEER, command: 'uptime' }),
    accepted('2026-11-06T10:00:00.000Z', { source: PEER, command: 'whoami' }),
    accepted('2026-11-07T10:00:00.000Z', { source: OTHER, command: 'ls' }),
    accepted('2026-11-08T10:00:00.000Z', { source: OTHER, shell: 'cmd', command: 'dir' }),
  ];

  it('same dates for the own list of a peer and for the default list of the others', () => {
    const oldestFirst = journal();
    const reference = lastAcceptedUses([...oldestFirst].reverse(), lists, 1000);
    const got = lookupLastUses(foldAcceptedUses(oldestFirst).uses, lists, [PEER, OTHER]);
    expect(Object.fromEntries(got)).toEqual(Object.fromEntries(reference.at));
    // the own list of PEER replaces the default for PEER: its uptime use does not count for default:2, only OTHER's does
    expect(got.get('default:2')).toBe(T('2026-11-03T10:00:00.000Z'));
    expect(got.get(`peer:${PEER}:1`)).toBe(T('2026-11-02T10:00:00.000Z'));
    expect(got.has(`peer:${PEER}:2`)).toBe(true);
  });

  it('property: generated journals give the same answers (distinct texts for typed and exact entries)', () => {
    let rnd = 12345;
    const next = (n: number): number => {
      rnd = (rnd * 1103515245 + 12345) & 0x7fffffff;
      return rnd % n;
    };
    const sources = [PEER, OTHER];
    const commands = ['ls', 'uptime', 'whoami', 'dir', 'orch logs web'];
    for (let round = 0; round < 25; round++) {
      const lines: string[] = [];
      for (let i = 0; i < 40; i++) {
        const cmd = commands[next(commands.length)] as string;
        const typed = cmd === 'orch logs web' ? { template: 'orch logs <j:name>' } : {};
        lines.push(accepted(new Date(Date.UTC(2026, 10, 1) + next(30) * 86_400_000).toISOString(), { source: sources[next(2)], shell: next(2) === 0 ? 'sh' : 'cmd', command: cmd, ...typed }, i));
      }
      const ref = lastAcceptedUses([...lines].sort((a, b) => Date.parse((JSON.parse(b) as { entry: { ts: string } }).entry.ts) - Date.parse((JSON.parse(a) as { entry: { ts: string } }).entry.ts)), lists, 1000);
      const got = lookupLastUses(foldAcceptedUses(lines).uses, lists, sources);
      expect(Object.fromEntries(got)).toEqual(Object.fromEntries(ref.at));
    }
  });

  it('an entry never used has no date (the caller says "never" only when the store is complete)', () => {
    const got = lookupLastUses(foldAcceptedUses([]).uses, lists, [PEER, OTHER]);
    expect(got.size).toBe(0);
  });
});
