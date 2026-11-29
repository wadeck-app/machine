import { DagReplica } from './strategyDag.js';
import { DigestIdSetReplica, IdSetReplica } from './strategyIdSet.js';
import { WatermarkReplica } from './strategyWatermark.js';
import type { StrategyFactory } from './types.js';

/** Every strategy under evaluation, run on the same scenarios and properties. A: id-set, B: watermark, C: dag, D: id-set+digest (hybrid). */
export const STRATEGY_NAMES = ['id-set', 'watermark', 'dag', 'id-set+digest'] as const;
export type StrategyName = (typeof STRATEGY_NAMES)[number];

export const STRATEGIES: Record<string, StrategyFactory> = {
  'id-set': (deps) => new IdSetReplica(deps),
  watermark: (deps) => new WatermarkReplica(deps),
  dag: (deps) => new DagReplica(deps),
  'id-set+digest': (deps) => new DigestIdSetReplica(deps),
};
