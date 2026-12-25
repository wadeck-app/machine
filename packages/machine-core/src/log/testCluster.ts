import { generateSigningKeyPair } from '../keys.js';
import { MemoryCounterStore, MemoryDecidedStore, MemoryVoterStore } from './memoryStores.js';
import { OrderedLog } from './orderedLog.js';
import { Proposer, type Transport } from './proposer.js';
import type { SlotValue } from './slotValue.js';
import { Voter, type CommandCheck } from './voter.js';

// Test helper (not a production module): N in-memory nodes, each with its own voter store, decided log and proposer. The "network" is whatever the test passes as a Transport.

export const GENESIS = { hash: 'genesis-hash', at: 1_000 };

export interface Node {
  id: string;
  voterStore: MemoryVoterStore;
  counterStore: MemoryCounterStore;
  decidedStore: MemoryDecidedStore;
  log: OrderedLog;
  voter: Voter;
  proposer: Proposer;
}

export interface Cluster {
  ids: string[];
  nodes: Map<string, Node>;
  clock: { now: number; skew: number };
  keys: Map<string, { publicKey: string; privateKeyPkcs8: Uint8Array }>;
  resolveKey: (id: string) => string | undefined;
  node: (id: string) => Node;
  /** A transport reaching only `reachable` (in that order), optionally dropping messages with `drop`. */
  transport: (from: string, reachable?: readonly string[], drop?: (to: string, kind: 'prepare' | 'accept') => boolean) => Transport;
  /** Rebuild a node (voter, proposer, log) from the SAME stores: a restart. */
  restart: (id: string) => Node;
}

export function makeCluster(n: number, check: CommandCheck = () => ({ ok: true })): Cluster {
  const ids = Array.from({ length: n }, (_, i) => `m${i + 1}`);
  const keys = new Map(ids.map((id) => [id, generateSigningKeyPair()]));
  const clock = { now: GENESIS.at + 10, skew: 120 };
  const resolveKey = (id: string): string | undefined => keys.get(id)?.publicKey;
  const nodes = new Map<string, Node>();
  const build = (id: string, prior?: Node): Node => {
    const voterStore = prior?.voterStore ?? new MemoryVoterStore();
    const counterStore = prior?.counterStore ?? new MemoryCounterStore();
    const decidedStore = prior?.decidedStore ?? new MemoryDecidedStore();
    const log = new OrderedLog({ store: decidedStore, genesis: GENESIS, votingSetFor: () => ids, resolveKey });
    const voter = new Voter({
      self: id,
      privateKeyPkcs8: keys.get(id)!.privateKeyPkcs8,
      store: voterStore,
      log,
      genesis: GENESIS,
      votingSetFor: () => ids,
      clock: () => clock.now,
      skewSeconds: () => clock.skew,
      checkCommand: check,
    });
    const proposer = new Proposer({ self: id, counterStore, votingSetFor: () => ids, resolveKey });
    return { id, voterStore, counterStore, decidedStore, log, voter, proposer };
  };
  for (const id of ids) nodes.set(id, build(id));
  const node = (id: string): Node => nodes.get(id)!;
  return {
    ids,
    nodes,
    clock,
    keys,
    resolveKey,
    node,
    restart: (id) => {
      const fresh = build(id, node(id));
      nodes.set(id, fresh);
      return fresh;
    },
    transport: (_from, reachable = ids, drop = () => false) => ({
      prepare: async (to, m) => (reachable.includes(to) && !drop(to, 'prepare') ? node(to).voter.handlePrepare(m) : undefined),
      accept: async (to, m) => (reachable.includes(to) && !drop(to, 'accept') ? node(to).voter.handleAccept(m) : undefined),
    }),
  };
}

export const cmd = (proposalId: string): SlotValue['command'] => ({ proposalId, topic: 'task', alias: 'new', sig: 'x' });

/** Slot value for the next index of this node's log. */
export async function nextValue(node: Node, clockNow: number, proposalId: string): Promise<SlotValue> {
  const last = await node.log.decidedCursor();
  return { index: last + 1, prev: await node.log.hashBefore(last + 1), at: clockNow, command: cmd(proposalId) };
}
