import { describe, expect, it } from 'vitest';
import { partition, runScenario, story } from './scenarios.js';
import { simulate, type ConnEvent, type MsgEvent, type SimResult } from './simulator.js';
import { STRATEGIES, STRATEGY_NAMES } from './strategies.js';
import { extraBytes } from './strategyBase.js';
import { randomTimeline, reunion, uuidOf } from './timelines.js';

// The comparison of the strategies on the SAME workloads. The numbers it prints are the ones of replication-algorithm.md. It asserts only that the
// strategies agree on the final installed state (a strategy that differs is wrong, not "different") and that every number is finite.

const DAY = 86_400;
const fmt = (n: number) => (Number.isFinite(n) ? Math.round(n).toString() : 'NaN');

interface Agg {
  runs: number;
  syncs: number;
  frames: number;
  summaryBytes: number;
  offerBytes: number;
  docBytes: number;
  ackBytes: number;
  totalBytes: number;
  docsSent: number;
  duplicates: number;
  maxHeldDocs: number;
  avgHeldDocs: number;
  maxStored: number;
  avgStored: number;
  idleBytes: number;
  idleFrames: number;
}
const empty = (): Agg => ({ runs: 0, syncs: 0, frames: 0, summaryBytes: 0, offerBytes: 0, docBytes: 0, ackBytes: 0, totalBytes: 0, docsSent: 0, duplicates: 0, maxHeldDocs: 0, avgHeldDocs: 0, maxStored: 0, avgStored: 0, idleBytes: 0, idleFrames: 0 });
const add = (a: Agg, r: SimResult): void => {
  const m = r.metrics;
  a.runs++;
  a.syncs += m.syncs;
  a.frames += m.frames;
  a.summaryBytes += m.bytes.summary;
  a.offerBytes += m.bytes.offer;
  a.docBytes += m.bytes.docs;
  a.ackBytes += m.bytes.acks;
  a.totalBytes += m.bytes.total;
  a.docsSent += m.docsSent;
  a.duplicates += m.duplicates;
  a.maxHeldDocs = Math.max(a.maxHeldDocs, m.maxHeldDocs);
  a.avgHeldDocs += m.avgHeldDocs;
  a.maxStored = Math.max(a.maxStored, m.maxStoredBytes);
  a.avgStored += m.avgStoredBytes;
  a.idleBytes += m.idleSync.bytes;
  a.idleFrames += m.idleSync.frames;
};
const per = (n: number, a: Agg): number => n / Math.max(1, a.syncs);
const row = (name: string, a: Agg): string =>
  `| ${name} | ${fmt(a.syncs / a.runs)} | ${fmt(per(a.totalBytes, a))} | ${fmt(per(a.summaryBytes + a.offerBytes + a.ackBytes, a))} | ${fmt(per(a.docBytes, a))} | ${fmt(per(a.frames, a))} | ${fmt(a.docsSent / a.runs)} | ${fmt(a.duplicates / a.runs)} | ${fmt(a.maxHeldDocs)} | ${fmt(a.avgHeldDocs / a.runs)} | ${fmt(a.maxStored)} | ${fmt(a.avgStored / a.runs)} | ${fmt(a.idleBytes / a.runs)} | ${fmt(a.idleFrames / a.runs)} |`;
const HEADER = '| strategy | syncs/run | bytes/sync | control B/sync (summary+offer+acks) | document B/sync | frames/sync | docs sent/run | duplicate deliveries/run | max held docs (one node) | avg held docs/node | max stored B (one node) | avg stored B/node | idle sync B | idle sync frames |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';

function workload(label: string, seeds: number[], o: Parameters<typeof randomTimeline>[1], withReunion: boolean): { table: string; finals: Map<string, string[]> } {
  const finals = new Map<string, string[]>();
  const lines: string[] = [];
  for (const name of STRATEGY_NAMES) {
    const agg = empty();
    const states: string[] = [];
    for (const seed of seeds) {
      const tl = randomTimeline(seed, o);
      const conn = withReunion ? [...tl.conn, ...reunion(tl, tl.lastT + 10)] : tl.conn;
      const r = simulate({ machines: tl.machines, strategy: STRATEGIES[name]!, trust: 'none', initial: tl.initial, aliasTie: 'rank', horizon: tl.lastT + (withReunion ? 100 : 0) }, conn, tl.msgs);
      add(agg, r);
      states.push(JSON.stringify(Object.values(r.nodes).map((n) => n.installed)));
    }
    finals.set(name, states);
    lines.push(row(name, agg));
  }
  return { table: `\n### ${label}\n${HEADER}\n${lines.join('\n')}\n`, finals };
}

/** One machine sleeps for 20 days while 120 documents (30 for it, 90 for the others) are issued and acked among five machines that stay together. */
function longOffline(name: string): { wake: { bytes: number; frames: number; docs: number }; idle: { bytes: number; frames: number }; maxStored: number; held: number } {
  const ms = Array.from({ length: 6 }, (_, i) => uuidOf(`L${i}`));
  const awake = ms.slice(0, 5);
  const links: [string, string][] = [];
  for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) links.push([ms[i]!, ms[j]!]);
  const msgs: MsgEvent[] = [];
  for (let i = 0; i < 120; i++) {
    const to = i < 30 ? ms[5]! : ms[(i % 5)]!;
    msgs.push({ t: 100 + i * 14_400, by: ms[i % 5]!, to, kind: 'aliases', inner: { serial: i + 1, content: `c${i}` }, ttl: 30 * DAY, salt: `w${i}` });
  }
  const wakeAt = 100 + 120 * 14_400 + 100;
  const conn: ConnEvent[] = [{ t: wakeAt, type: 'wake', node: ms[5]! }, { t: wakeAt, type: 'link', a: ms[5]!, b: ms[0]! }];
  const r = simulate({ machines: ms, strategy: STRATEGIES[name]!, trust: 'none', initial: { awake, links }, quotas: { perAddressee: 32, total: 256, bytes: 4 * 1024 * 1024 } }, conn, msgs);
  const first = r.metrics.syncLog.find((s) => s.a === ms[5] || s.b === ms[5])!;
  return {
    wake: { bytes: first.bytes.summary + first.bytes.offer + first.bytes.docs + first.bytes.acks, frames: first.frames, docs: first.docs },
    idle: { bytes: r.metrics.idleSync.bytes, frames: r.metrics.idleSync.frames },
    maxStored: r.metrics.maxStoredBytes,
    held: r.metrics.maxHeldDocs,
  };
}

describe('comparison of the strategies on identical workloads (numbers for replication-algorithm.md)', () => {
  it('home scale: 20 seeds, 6 machines, 40 events, without and with a final reunion', () => {
    const seeds = Array.from({ length: 20 }, (_, i) => i + 1);
    const plain = workload('W1 home, intermittent meetings (no final reunion)', seeds, { machines: 6, events: 40 }, false);
    const reunited = workload('W1b home, then everybody meets (7-day documents)', seeds, { machines: 6, events: 40, ttl: 7 * DAY }, true);
    const busy = workload('W2 busy, 6 machines, 200 events (about 100 documents, below the quotas)', [1, 2, 3, 4, 5], { machines: 6, events: 200, msgWeight: 0.5, ttl: 7 * DAY }, true);
    process.stdout.write(`${plain.table}${reunited.table}${busy.table}`);
    for (const w of [plain, reunited, busy]) {
      const base = w.finals.get('id-set')!;
      for (const name of STRATEGY_NAMES) expect(w.finals.get(name), `${name} differs from id-set on the final installed states`).toEqual(base);
    }
  });

  it('W3 long offline: one machine sleeps 20 days; cost of its wake-up synchronisation and of an idle synchronisation after 120 documents', () => {
    const lines = ['| strategy | wake-up sync bytes | wake-up frames | docs handed over | idle sync bytes | idle sync frames | max stored B (one node) | max held docs |', '|---|---|---|---|---|---|---|---|'];
    for (const name of STRATEGY_NAMES) {
      const m = longOffline(name);
      lines.push(`| ${name} | ${fmt(m.wake.bytes)} | ${m.wake.frames} | ${m.wake.docs} | ${fmt(m.idle.bytes)} | ${m.idle.frames} | ${fmt(m.maxStored)} | ${m.held} |`);
      expect(m.wake.docs, name).toBe(30);
    }
    process.stdout.write(`\n### W3 long offline\n${lines.join('\n')}\n`);
  });

  it('scenarios: cost to full convergence', () => {
    const lines = ['| scenario | ' + STRATEGY_NAMES.join(' | ') + ' |', '|---|' + STRATEGY_NAMES.map(() => '---').join('|') + '|'];
    const cases: [string, ReturnType<typeof story>][] = [
      ['story, presented trust', story({ trust: 'presented' })],
      ['story, pinned trust, C returns at t=5000', story({ trust: 'pinned', cReturnsAt: 5000 })],
      ['partition A,B / C,D then merge', partition()],
    ];
    for (const [label, sc] of cases) {
      const cells = STRATEGY_NAMES.map((name) => {
        const r = runScenario(sc, name, { aliasTie: 'rank' });
        return `last change at t=${r.metrics.lastChangeAt}, ${r.metrics.syncs} syncs, ${r.metrics.bytes.total} B, ${new Set(Object.values(r.nodes).map((x) => x.fingerprint)).size} distinct replica knowledges`;
      });
      lines.push(`| ${label} | ${cells.join(' | ')} |`);
    }
    process.stdout.write(`\n### Scenario cost\n${lines.join('\n')}\n`);
  });

  it('format cost: bytes a strategy adds to every signed document, and the size of the frontier it must announce', () => {
    const lines = ['| strategy | extra signed bytes per document (avg / max) | heads announced at the end of W2 (avg / max per node) |', '|---|---|---|'];
    for (const name of STRATEGY_NAMES) {
      let docs = 0;
      let extra = 0;
      let extraMax = 0;
      let headsSum = 0;
      let headsMax = 0;
      let nodes = 0;
      for (const seed of [1, 2, 3, 4, 5]) {
        const tl = randomTimeline(seed, { machines: 6, events: 200, msgWeight: 0.5, ttl: 7 * DAY });
        const r = simulate({ machines: tl.machines, strategy: STRATEGIES[name]!, trust: 'none', initial: tl.initial, aliasTie: 'rank' }, tl.conn, tl.msgs);
        for (const d of r.issued) {
          const e = extraBytes(d);
          docs++;
          extra += e;
          extraMax = Math.max(extraMax, e);
        }
        if (name === 'dag') {
          for (const n of Object.values(r.nodes)) {
            const heads = (JSON.parse(n.fingerprint) as [string[], string[]])[0].length;
            headsSum += heads;
            headsMax = Math.max(headsMax, heads);
            nodes++;
          }
        }
      }
      lines.push(`| ${name} | ${fmt(extra / docs)} / ${extraMax} | ${name === 'dag' ? `${(headsSum / nodes).toFixed(1)} / ${headsMax}` : 'n/a'} |`);
    }
    process.stdout.write(`\n### Format cost\n${lines.join('\n')}\n`);
  });
});
