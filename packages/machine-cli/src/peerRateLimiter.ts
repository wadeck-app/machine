/**
 * A rolling one-minute limit per peer: `hit(peer)` counts a call and says whether it is over the limit. The first refusal of each minute is audited
 * (one line per peer per minute), so a flood cannot fill the audit log.
 */
export class PeerRateLimiter {
  private readonly times = new Map<string, number[]>();
  private readonly audited = new Map<string, number>();

  constructor(
    private readonly limit: number,
    private readonly event: string,
    private readonly now: () => number,
    private readonly record: (entry: Record<string, string | number>) => void,
  ) {}

  /** True: the call is over the limit and must be refused (it is not counted). */
  hit(peerId: string): boolean {
    const now = this.now();
    const recent = (this.times.get(peerId) ?? []).filter((t) => now - t < 60);
    if (recent.length >= this.limit) {
      this.times.set(peerId, recent);
      const last = this.audited.get(peerId);
      if (last === undefined || now - last >= 60) {
        this.audited.set(peerId, now);
        this.record({ event: this.event, source: peerId, limit: this.limit });
      }
      return true;
    }
    recent.push(now);
    this.times.set(peerId, recent);
    return false;
  }
}
