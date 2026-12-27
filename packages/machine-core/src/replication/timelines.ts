import { createHash } from 'node:crypto';
import { DOCUMENT_KINDS, DOCUMENT_RETENTION_SECONDS, documentId, type DocumentKind } from '../document.js';
import { mulberry32 } from './prng.js';
import type { ConnEvent, MsgEvent } from './simulator.js';
import type { Inner, SimDoc } from './types.js';

// Helpers to write timelines and documents in tests and in the comparison. Pure, deterministic.

/** A well-formed lowercase v4 UUID derived from a short name, so byte counts use real identifier lengths. */
export function uuidOf(name: string): string {
  const h = createHash('sha256').update(`machine-replication-sim:${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const DEFAULT_TTL_SECONDS = 7 * 86_400;
export const DEFAULT_DOC_BYTES = 1500;

export interface MakeDocInput {
  kind: DocumentKind;
  to: string;
  issuedAt: number;
  inner: Inner;
  /** Distinguishes two documents with otherwise equal fields. */
  salt?: string;
  ttl?: number;
  size?: number;
}

/** A document with a real `documentId` (22 characters of base64url). Not signed: the simulator models the signature as "always valid". */
export function makeDoc(input: MakeDocInput): SimDoc {
  const ttl = input.ttl ?? DEFAULT_TTL_SECONDS;
  if (ttl > DOCUMENT_RETENTION_SECONDS) {
    throw new Error(`makeDoc: ttl ${ttl} is above the 30 days a document may live`);
  }
  return {
    id: documentId(JSON.stringify([input.kind, input.to, input.issuedAt, input.inner, input.salt ?? ''])),
    kind: input.kind,
    to: input.to,
    issuedAt: input.issuedAt,
    expiresAt: input.issuedAt + ttl,
    size: input.size ?? DEFAULT_DOC_BYTES,
    inner: input.inner,
  };
}

export interface Timeline {
  machines: string[];
  initial: { awake: string[]; links: [string, string][] };
  conn: ConnEvent[];
  msgs: MsgEvent[];
  lastT: number;
}

export interface RandomOptions {
  /** 2 to 6 (default: drawn from the seed in 3..6). */
  machines?: number;
  /** Connectivity plus message events, at most (default 40). */
  events?: number;
  kinds?: readonly DocumentKind[];
  /** Sometimes issue a second document with the same serial / base as a previous one (what two partitions do). */
  concurrent?: boolean;
  /** Fixed time to live; default drawn between 1 hour and 7 days. */
  ttl?: number;
  /** Share of the events that sign a document (default 0.3). */
  msgWeight?: number;
}

/** A random timeline from a seed: machines wake and sleep, links come and go, awake machines sign documents. Deterministic. */
export function randomTimeline(seed: number, o: RandomOptions = {}): Timeline {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const count = Math.min(6, Math.max(2, o.machines ?? 3 + Math.floor(rnd() * 4)));
  const machines = Array.from({ length: count }, (_, i) => uuidOf(`M${i}`));
  const awake = new Set(machines.filter(() => rnd() < 0.5));
  if (awake.size === 0) {
    awake.add(machines[0]!);
  }
  const key = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const links = new Set<string>();
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) if (rnd() < 0.5) {
    links.add(key(machines[i]!, machines[j]!));
  }
  const initial = { awake: [...awake], links: [...links].map((l) => l.split('|') as [string, string]) };
  // `admin-key-copy` is not simulated: it is a one-shot document for ONE addressee that is never replaced or superseded, so the serial and version models below
  // do not describe it (it is delivered, then accepted or rejected by a human). Naming the kinds keeps the generated timelines of the study unchanged.
  // `policy-op` is left out for the same reason (an op is retained and dropped by `reads`, not replaced by a serial or a version).
  const kinds = o.kinds ?? DOCUMENT_KINDS.filter((kind) => kind !== 'admin-key-copy' && kind !== 'policy-op' && kind !== 'message-rights');
  const msgWeight = o.msgWeight ?? 0.3;
  const conn: ConnEvent[] = [];
  const msgs: MsgEvent[] = [];
  const serial = new Map<string, number>();
  const version = new Map<string, number>();
  const lastDoc = new Map<string, { serial?: number; version?: number }>();
  let t = 100;
  const total = o.events ?? 40;
  for (let i = 0; i < total; i++) {
    t += 1 + Math.floor(rnd() * 3000);
    const asleep = machines.filter((m) => !awake.has(m));
    const pairs: [string, string][] = [];
    for (let a = 0; a < count; a++) for (let b = a + 1; b < count; b++) pairs.push([machines[a]!, machines[b]!]);
    const linked = pairs.filter(([a, b]) => links.has(key(a, b)));
    const unlinked = pairs.filter(([a, b]) => !links.has(key(a, b)));
    if (rnd() < msgWeight && awake.size > 0) {
      const by = pick([...awake]);
      const to = pick(machines);
      const kind = pick(kinds);
      const ttl = o.ttl ?? 3600 + Math.floor(rnd() * 7 * 86_400);
      let inner: Inner;
      const again = o.concurrent === true && rnd() < 0.25 && lastDoc.has(`${to}:${kind}`);
      if (kind === 'peer') {
        inner = { subject: pick(machines), serial: 1 + (rnd() < 0.2 ? 1 : 0) };
      } else if (kind === 'revocation') {
        inner = { entries: [{ uuid: pick(machines), serial: 1 + (rnd() < 0.2 ? 1 : 0) }] };
      } else if (kind === 'policy') {
        const prev = lastDoc.get(`${to}:${kind}`);
        const v = again && prev?.version !== undefined ? prev.version : (version.get(to) ?? 0) + 1;
        if (!again) {
          version.set(to, v);
        }
        inner = { version: v, baseVersion: v - 1, content: `p${i}` };
        lastDoc.set(`${to}:${kind}`, { version: v });
      } else {
        const prev = lastDoc.get(`${to}:${kind}`);
        const s = again && prev?.serial !== undefined ? prev.serial : (serial.get(`${to}:${kind}`) ?? 0) + 1;
        if (!again) {
          serial.set(`${to}:${kind}`, s);
        }
        inner = { serial: s, content: `a${i}` };
        lastDoc.set(`${to}:${kind}`, { serial: s });
      }
      msgs.push({ t, by, to, kind, inner, ttl, salt: `g${i}` });
      continue;
    }
    const options: (() => void)[] = [];
    if (asleep.length > 0) {
      options.push(() => {
        const node = pick(asleep);
        awake.add(node);
        conn.push({ t, type: 'wake', node });
      });
    }
    if (awake.size > 0) {
      options.push(() => {
        const node = pick([...awake]);
        awake.delete(node);
        conn.push({ t, type: 'sleep', node });
      });
    }
    if (unlinked.length > 0) {
      options.push(() => {
        const [a, b] = pick(unlinked);
        links.add(key(a, b));
        conn.push({ t, type: 'link', a, b });
      });
    }
    if (linked.length > 0) {
      options.push(() => {
        const [a, b] = pick(linked);
        links.delete(key(a, b));
        conn.push({ t, type: 'unlink', a, b });
      });
    }
    pick(options)();
  }
  return { machines, initial, conn, msgs, lastT: t };
}

/** Everybody wakes and every pair gets a link at `at`: the end of a partition, every machine in reach of every other. */
export function reunion(tl: Timeline, at: number): ConnEvent[] {
  const ev: ConnEvent[] = tl.machines.map((node): ConnEvent => ({ t: at, type: 'wake', node }));
  for (let i = 0; i < tl.machines.length; i++) for (let j = i + 1; j < tl.machines.length; j++) ev.push({ t: at, type: 'link', a: tl.machines[i]!, b: tl.machines[j]! });
  return ev;
}
