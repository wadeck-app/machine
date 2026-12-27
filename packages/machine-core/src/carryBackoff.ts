// Re-offer back-off of the carrier hand-over (carriers.md D-C13). A document the target does not ack stays held, so it must not be offered again at every
// meeting. Per (peer, document id), in memory (a restart retries once: harmless). Pure: the clock is injected, no timer here.

/** `content`: the target judged the document (refused, unverified, unknown version, too old). `deferred`: a typed temporary reason. `waiting`: its predecessor is missing. */
export type CarryRefusalClass = 'content' | 'deferred' | 'waiting';

export const BACKOFF_CONTENT_MIN_MS = 60 * 60_000;
export const BACKOFF_CONTENT_MAX_MS = 24 * 60 * 60_000;
export const BACKOFF_DEFERRED_MS = 10 * 60_000;
/** Cap of the deferred retry (D-C33: the spec says 10 minutes, the triggers analysis says "10 minutes then doubling with a cap"). */
export const BACKOFF_DEFERRED_MAX_MS = 60 * 60_000;
const MAX_ENTRIES = 1024;

const DEFERRED_REASONS = /^(store-[a-z-]+|not-yet-valid|rate-limited)$/;

/** The class of a refusal reason sent by a peer (`deliver-ack` refusal reason or `carry-stored` refused reason). Anything not known as temporary is a content refusal. */
export function classifyCarryRefusal(reason: string): CarryRefusalClass {
  if (reason === 'waiting-predecessor') {
    return 'waiting';
  }
  if (DEFERRED_REASONS.test(reason)) {
    return 'deferred';
  }
  return 'content';
}

interface Entry {
  until: number;
  failures: number;
  cls: CarryRefusalClass;
}

export class CarryBackoff {
  private readonly entries = new Map<string, Entry>();

  /** `now`: milliseconds on any clock that only moves forward for the process. */
  constructor(private readonly now: () => number) {}

  private static key = (peer: string, id: string): string => `${peer}\u0000${id}`;

  /** Records a refusal and returns when the document may be offered again (`delayMs` from now). */
  record(peer: string, id: string, cls: CarryRefusalClass): { delayMs: number; retryAt: number } {
    const key = CarryBackoff.key(peer, id);
    const previous = this.entries.get(key);
    const failures = (previous?.failures ?? 0) + 1;
    const step = 2 ** Math.min(failures - 1, 10);
    const delayMs = cls === 'content' ? Math.min(BACKOFF_CONTENT_MIN_MS * step, BACKOFF_CONTENT_MAX_MS) : Math.min(BACKOFF_DEFERRED_MS * step, BACKOFF_DEFERRED_MAX_MS);
    const until = this.now() + delayMs;
    this.entries.delete(key);
    this.entries.set(key, { until, failures, cls });
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next();
      if (oldest.done) {
        break;
      }
      this.entries.delete(oldest.value);
    }
    return { delayMs, retryAt: until };
  }

  allowed(peer: string, id: string): boolean {
    const e = this.entries.get(CarryBackoff.key(peer, id));
    return e === undefined || this.now() >= e.until;
  }

  /** The document was taken, acked or is gone: forget it, the next refusal starts at the minimum again. */
  clear(peer: string, id: string): void {
    this.entries.delete(CarryBackoff.key(peer, id));
  }

  /** Another document reached `peer`: the ones that waited for a predecessor may be offered again now. Content and deferred entries stay. */
  releaseWaiting(peer: string): void {
    const prefix = `${peer}\u0000`;
    for (const [key, e] of this.entries) if (e.cls === 'waiting' && key.startsWith(prefix)) {
      this.entries.delete(key);
    }
  }

  size(): number {
    return this.entries.size;
  }
}
