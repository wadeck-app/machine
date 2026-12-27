import type { PeerSession } from '@wadeck-app/machine-transport';
import type { SessionRunner } from './editBase.js';

// Tests only: a peer reached through an injected session runner, answering like a peer service (the real exchanges are in peerServiceOpStatus tests).

export interface FakePeer {
  runner: SessionRunner;
  sessions: number;
  frames: any[];
}

/** `reply(frame)` is what the peer sends back for each frame; `online: false` cannot be reached (the connection error text is `connect timed out`). */
export function fakePeer(reply: (frame: any) => unknown, online = true): FakePeer {
  const state: FakePeer = {
    sessions: 0,
    frames: [],
    runner: async (use) => {
      state.sessions += 1;
      if (!online) {
        return { ok: false, error: 'connect timed out' };
      }
      let pending: unknown;
      const session = {
        send: (frame: any) => {
          state.frames.push(frame);
          pending = reply(frame);
        },
        next: async () => pending,
      } as unknown as PeerSession;
      try {
        return { ok: true, value: await use(session) };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  };
  return state;
}

/** The answer of a target to an `op-status` question: `states` maps an op id to its state, any other id is `unknown`. */
export const opStatusReply =
  (o: { opsLevel?: number; store?: string; retainedCount?: number; now?: number; states?: Record<string, string>; writes?: boolean } = {}) =>
  (frame: any): unknown =>
    frame.type !== 'op-status'
      ? { type: 'refused', reason: 'unknown-message', message: 'x' }
      : { type: 'op-status', id: frame.id, now: o.now ?? 1_800_000_000, opsLevel: o.opsLevel ?? 1, store: o.store ?? 'old-layout', retainedCount: o.retainedCount ?? 0, results: frame.ids.map((id: string) => ({ id, state: o.states?.[id] ?? 'unknown' })), ...(o.writes === true ? { writes: true } : {}) };

/** What an older build answers to a frame it does not know. */
export const olderBuildReply = (): unknown => ({ type: 'refused', reason: 'unknown-message', message: 'unknown message type' });
