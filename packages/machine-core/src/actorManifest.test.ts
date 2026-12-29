import { describe, expect, it } from 'vitest';
import { allowSetDigest, manifestToWire } from './allowSet.js';
import { planSetEntries } from './allowSetAdmin.js';
import { formatManifestError, formatManifestSummary, parseManifest, summarizeManifest, type Manifest } from './manifest.js';
import type { PolicyBody } from './policy.js';

// `actor` on a batch-allow manifest entry (MACH-331): carried to the signed entry, part of the digest, shown in the summary.

const doc = (actor?: unknown): string => JSON.stringify({ v: 1, name: 'tool', entries: [{ id: 'create', text: 'task create', ...(actor === undefined ? {} : { actor }) }] });
const valid = (actor?: string): Manifest => {
  const r = parseManifest(doc(actor), 'sh');
  if (!r.ok) {
    throw new Error(r.errors.map(formatManifestError).join(' | '));
  }
  return r.manifest;
};

describe('manifest: actor', () => {
  it('is kept, travels on the wire, changes the digest and is shown', () => {
    const manifest = valid('task');
    expect(manifest.entries[0]?.actor).toBe('task');
    const back = parseManifest(JSON.stringify(manifestToWire(manifest)), 'sh');
    expect(back.ok && back.manifest.entries[0]?.actor).toBe('task');
    expect(allowSetDigest(manifest)).not.toBe(allowSetDigest(valid()));
    expect(formatManifestSummary(summarizeManifest(manifest))).toContain('message to actor "task"');
  });
  it('refuses a bad name', () => {
    const r = parseManifest(doc('Bad Name'), 'sh');
    expect(r.ok ? '' : r.errors.map(formatManifestError).join()).toMatch(/field actor: invalid actor name/);
  });
  it('the plan carries the actor, and an entry held for another actor is not offered', () => {
    const plan = planSetEntries(valid('task').entries, [], undefined, 0, 'posix');
    expect(plan[0]).toMatchObject({ actor: 'task', status: 'new' });
    const current = { defaults: [{ shell: 'sh', command: 'task create' }], peers: {} } as unknown as PolicyBody;
    const conflict = planSetEntries(valid('task').entries, [], current, 0, 'posix')[0];
    expect(conflict).toMatchObject({ status: 'refused', pickable: false, note: expect.stringContaining('remove it first') });
  });
});
