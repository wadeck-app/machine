import { simulate, type ConnEvent, type MsgEvent, type SimConfig, type SimResult } from './simulator.js';
import { STRATEGIES } from './strategies.js';
import { uuidOf } from './timelines.js';

// The named scenarios of peer-fallback.md and the partition scenarios, as data: a configuration, a connectivity timeline and a message timeline.

export interface Scenario {
  cfg: Omit<SimConfig, 'strategy'>;
  conn: ConnEvent[];
  msgs: MsgEvent[];
  /** Short name -> uuid. */
  n: Record<string, string>;
}

const DAY = 86_400;
const names = (...ns: string[]): Record<string, string> => Object.fromEntries(ns.map((x) => [x, uuidOf(x)]));

/** Runs a scenario with a strategy. `until` keeps only the events up to that time and stops the clock there (the state at that moment). */
export function runScenario(sc: Scenario, strategy: string, extra: Partial<SimConfig> = {}, until?: number): SimResult {
  const factory = STRATEGIES[strategy];
  if (factory === undefined) {
    throw new Error(`unknown strategy ${strategy}: registered are ${Object.keys(STRATEGIES).join(', ')}`);
  }
  const keep = <T extends { t: number }>(xs: T[]): T[] => (until === undefined ? xs : xs.filter((e) => e.t <= until));
  const msgs = keep(sc.msgs).map((m) => (until === undefined ? m : { ...m, ...(m.arrivals ? { arrivals: keep(m.arrivals) } : {}) }));
  return simulate({ ...sc.cfg, strategy: factory, ...(until !== undefined ? { horizon: until } : {}), ...extra }, keep(sc.conn), msgs);
}

const peer = (t: number, by: string, to: string, subject: string): MsgEvent => ({ t, by, to, kind: 'peer', inner: { subject, serial: 1 } });

/**
 * S-1 and the user story. A, B, C known; everybody asleep; C wakes, D joins C (D stays awake), C approves D (documents for A, B and D) and sleeps; A wakes first,
 * B wakes and sees A only (there is no B-D link). `pinned` is today's trust (a peer must be pinned by a document): D is unknown to A and B. `presented` lets a
 * caller show its admin-signed registration at the handshake (NOT today's behaviour, a hard rule 1 / T-34 question).
 */
export function story(o: { trust: 'presented' | 'pinned'; order?: 'A-first' | 'B-first'; cReturnsAt?: number; relay?: boolean }): Scenario {
  const n = names('A', 'B', 'C', 'D');
  const { A, B, C, D } = n as Record<'A' | 'B' | 'C' | 'D', string>;
  const first = o.order === 'B-first' ? B : A;
  const second = o.order === 'B-first' ? A : B;
  const relay = (to: string): Pick<MsgEvent, 'arrivals'> => (o.relay === true ? { arrivals: [{ t: 2500, at: to }] } : {});
  const msgs: MsgEvent[] = [
    { ...peer(110, C, A, D), ...relay(A) },
    { ...peer(110, C, B, D), ...relay(B) },
    peer(110, C, D, A),
    peer(110, C, D, B),
    { t: 110, by: C, to: D, kind: 'self-registration', inner: { serial: 1 } },
    { t: 110, by: C, to: D, kind: 'policy', inner: { version: 1, baseVersion: 0, content: 'first policy of D' } },
  ];
  const conn: ConnEvent[] = [
    { t: 100, type: 'wake', node: C },
    { t: 100, type: 'wake', node: D },
    { t: 200, type: 'sleep', node: C },
    { t: 1000, type: 'wake', node: first },
    { t: 2000, type: 'wake', node: second },
    ...(o.cReturnsAt !== undefined ? [{ t: o.cReturnsAt, type: 'wake' as const, node: C }] : []),
  ];
  return {
    cfg: {
      machines: [A, B, C, D],
      trust: o.trust,
      initialTrust: [[A, B], [A, C], [B, C], [C, D]],
      registeredAt: { [D]: 100 },
      initial: { awake: [], links: [[A, B], [A, C], [B, C], [A, D], [C, D]] },
      horizon: 3 * DAY,
    },
    conn,
    msgs,
    n,
  };
}

/** S-3: C revokes D while A is asleep; B is awake with a stale peer document for D; A then wakes and receives both, in the order the network happens to deliver. */
export function s3Revocation(): Scenario {
  const n = names('A', 'B', 'C', 'D');
  const { A, B, C, D } = n as Record<'A' | 'B' | 'C' | 'D', string>;
  const all: [string, string][] = [[A, B], [A, C], [A, D], [B, C], [B, D], [C, D]];
  const revoke = (to: string): MsgEvent => ({ t: 410, by: C, to, kind: 'revocation', inner: { entries: [{ uuid: D, serial: 1 }] } });
  return {
    cfg: { machines: [A, B, C, D], trust: 'presented', initialTrust: [[A, B], [A, C], [B, C], [C, D]], registeredAt: { [D]: 100 }, initial: { awake: [], links: all }, horizon: 3 * DAY },
    conn: [
      { t: 100, type: 'wake', node: C },
      { t: 100, type: 'wake', node: D },
      { t: 200, type: 'sleep', node: C },
      { t: 300, type: 'wake', node: B },
      { t: 400, type: 'wake', node: C },
      { t: 500, type: 'sleep', node: C },
      { t: 1000, type: 'wake', node: A },
    ],
    msgs: [peer(110, C, A, D), peer(110, C, B, D), peer(110, C, D, A), revoke(A), revoke(B), revoke(C)],
    n,
  };
}

/** S-4: the same document reaches A directly (inbox, twice) and through the carrier B. */
export function s4Duplicates(): Scenario {
  const n = names('A', 'B', 'C');
  const { A, B, C } = n as Record<'A' | 'B' | 'C', string>;
  return {
    cfg: { machines: [A, B, C], trust: 'none', initial: { awake: [B, C], links: [[B, C], [A, B], [A, C]] }, horizon: DAY },
    conn: [{ t: 30, type: 'wake', node: A }],
    msgs: [{ ...peer(10, C, A, B), arrivals: [{ t: 20, at: A }, { t: 40, at: A }] }],
    n,
  };
}

/** S-5: a hostile peer H between the signer A and the addressee T. `forge-replay`: H forges acks and replays everything it ever saw. `drop`: H accepts and never sends. */
export function s5Hostile(variant: 'forge-replay' | 'drop'): Scenario {
  const n = names('A', 'K', 'T', 'H');
  const { A, K, T, H } = n as Record<'A' | 'K' | 'T' | 'H', string>;
  const policy = (t: number, version: number, content: string): MsgEvent => ({ t, by: A, to: T, kind: 'policy', inner: { version, baseVersion: version - 1, content } });
  const common = { machines: [A, K, T, H], trust: 'none' as const, horizon: DAY };
  if (variant === 'forge-replay') {
    return {
      cfg: { ...common, initial: { awake: [A, K, H], links: [[A, K], [A, H], [K, H], [T, H], [T, K]] }, hostile: { [H]: { forgeAcks: true, replay: true } } },
      conn: [{ t: 100, type: 'sleep', node: A }, { t: 200, type: 'wake', node: T }],
      msgs: [policy(10, 1, 'one'), policy(20, 2, 'two')],
      n,
    };
  }
  return {
    cfg: { ...common, initial: { awake: [A, K, H], links: [[A, K], [A, H], [K, H], [T, H]] }, hostile: { [H]: { drop: true } } },
    conn: [{ t: 100, type: 'sleep', node: A }, { t: 200, type: 'wake', node: T }, { t: 300, type: 'link', a: T, b: K }],
    msgs: [policy(10, 1, 'one'), policy(20, 2, 'two')],
    n,
  };
}

/**
 * Two partitions, {A, B} and {C, D}. A enrols E, C enrols F, each side issues documents for the machines IT knows (a machine cannot seal a document to a
 * machine it has never heard of), both sides issue aliases with the same serial and a policy for B from the same base. At 3000 the partitions merge; at 4000
 * A signs the pairing of E and F, which nothing in the merge would do by itself.
 */
export function partition(): Scenario {
  const n = names('A', 'B', 'C', 'D', 'E', 'F');
  const { A, B, C, D, E, F } = n as Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', string>;
  const msgs: MsgEvent[] = [
    ...[B, C, D].map((to) => peer(110, A, to, E)),
    ...[A, B, C, D].map((subject) => peer(110, A, E, subject)),
    { t: 110, by: A, to: E, kind: 'self-registration', inner: { serial: 1 } },
    ...[A, B, D].map((to) => peer(120, C, to, F)),
    ...[A, B, D].map((subject) => peer(120, C, F, subject)),
    { t: 120, by: C, to: F, kind: 'self-registration', inner: { serial: 1 } },
    ...[A, B, C, D, E].map((to): MsgEvent => ({ t: 130, by: A, to, kind: 'aliases', inner: { serial: 5, content: 'side AB' } })),
    ...[A, B, C, D, F].map((to): MsgEvent => ({ t: 140, by: C, to, kind: 'aliases', inner: { serial: 5, content: 'side CD' } })),
    { t: 150, by: A, to: B, kind: 'policy', inner: { version: 1, baseVersion: 0, content: 'policy of B written on side AB' } },
    { t: 160, by: C, to: B, kind: 'policy', inner: { version: 1, baseVersion: 0, content: 'policy of B written on side CD' } },
    peer(4000, A, E, F),
    peer(4000, A, F, E),
  ];
  const known: [string, string][] = [[A, B], [A, C], [A, D], [B, C], [B, D], [C, D], [A, E], [C, F]];
  return {
    cfg: { machines: [A, B, C, D, E, F], trust: 'pinned', initialTrust: known, initial: { awake: [A, B, C, D], links: [[A, B], [C, D]] }, horizon: 3 * DAY },
    conn: [
      { t: 100, type: 'wake', node: E },
      { t: 100, type: 'wake', node: F },
      { t: 100, type: 'link', a: A, b: E },
      { t: 100, type: 'link', a: C, b: F },
      { t: 3000, type: 'link', a: A, b: C },
      { t: 3000, type: 'link', a: B, b: D },
      { t: 4000, type: 'link', a: E, b: F },
    ],
    msgs,
    n,
  };
}
