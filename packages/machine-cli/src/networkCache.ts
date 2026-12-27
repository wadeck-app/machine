export interface NetworkCacheDeps<N> {
  load: () => N;
  /** Cheap fingerprint of the files that decide what is allowed (policyFingerprint). */
  fingerprint: () => string;
  now: () => number;
  maxAgeSeconds: number;
  /**
   * The policy files changed under the daemon: another process wrote them (`machine admin allow-set-all` on the admin machine installs ITS OWN policy from the CLI, the
   * daemon is not told). Called after the new value is cached; not for the first load, nor for a reload by age alone.
   */
  onPolicyFilesChanged: () => void;
}

/** The daemon's view of the network, reloaded when the policy files change or after `maxAgeSeconds`. */
export function createNetworkCache<N>(d: NetworkCacheDeps<N>): { get: () => N; invalidate: () => void } {
  let cached: { at: number; value: N; key: string } | undefined;
  // Survives `invalidate`: a change made while the cache was set aside is still a change.
  let lastKey: string | undefined;
  return {
    get: () => {
      const key = d.fingerprint();
      if (!cached || cached.key !== key || d.now() - cached.at >= d.maxAgeSeconds) {
        cached = { at: d.now(), value: d.load(), key };
        const changed = lastKey !== undefined && lastKey !== key;
        lastKey = key;
        if (changed) {
          d.onPolicyFilesChanged();
        }
      }
      return cached.value;
    },
    invalidate: () => {
      cached = undefined;
    },
  };
}
