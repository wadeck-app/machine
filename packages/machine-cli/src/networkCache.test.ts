import { describe, expect, it } from 'vitest';
import { createNetworkCache } from './networkCache.js';

function setup() {
  const s = { key: 'k1', clock: 100, loads: 0, changed: 0 };
  const cache = createNetworkCache<{ n: number }>({
    load: () => ({ n: ++s.loads }),
    fingerprint: () => s.key,
    now: () => s.clock,
    maxAgeSeconds: 5,
    onPolicyFilesChanged: () => {
      s.changed++;
    },
  });
  return { s, cache };
}

describe('createNetworkCache (policy written by another process, e.g. `machine admin allow-set-all` on the admin machine itself)', () => {
  it('serves the cached value while the files and the age are unchanged, and says nothing', () => {
    const { s, cache } = setup();
    cache.get();
    cache.get();
    expect(s.loads).toBe(1);
    expect(s.changed).toBe(0);
  });

  it('reloads and calls onPolicyFilesChanged once when the policy files changed under the daemon', () => {
    const { s, cache } = setup();
    cache.get();
    s.key = 'k2';
    expect(cache.get()).toEqual({ n: 2 });
    cache.get();
    expect(s.changed).toBe(1);
  });

  it('still notices a change after an invalidate (the document of the inbox set the cache aside)', () => {
    const { s, cache } = setup();
    cache.get();
    cache.invalidate();
    s.key = 'k2';
    cache.get();
    expect(s.changed).toBe(1);
  });

  it('a reload by age alone is not a change', () => {
    const { s, cache } = setup();
    cache.get();
    s.clock += 5;
    cache.get();
    expect(s.loads).toBe(2);
    expect(s.changed).toBe(0);
  });

  it('the first load is not a change (the daemon syncs at start)', () => {
    const { s, cache } = setup();
    cache.get();
    expect(s.changed).toBe(0);
  });

  it('calls onPolicyFilesChanged after the new value is cached (the sync reads it back through get)', () => {
    const s = { key: 'k1' };
    let seen: number | undefined;
    const cache = createNetworkCache<{ n: number }>({
      load: () => ({ n: s.key === 'k1' ? 1 : 2 }),
      fingerprint: () => s.key,
      now: () => 0,
      maxAgeSeconds: 5,
      onPolicyFilesChanged: () => {
        seen = cache.get().n;
      },
    });
    cache.get();
    s.key = 'k2';
    cache.get();
    expect(seen).toBe(2);
  });
});
