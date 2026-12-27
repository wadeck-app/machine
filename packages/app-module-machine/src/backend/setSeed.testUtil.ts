import { allowSetDigest, manifestOfWire, manifestToWire, parseManifest, type AdminSetView, type PolicyBody } from '@wadeck-app/machine-core';

// Test helpers for the sets of the Requests page: a view of a set exactly as the daemon returns it (the manifest read by the strict parser of machine-core), and a signed-looking policy
// body to compute the statuses against. Made-up data only.

export const NOW = 1_800_000_000;
export const SET_ID = '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab';
export const CALLER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
export const TARGET = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';

export function setView(entries: unknown[], over: { id?: string; name?: string; why?: string; peerName?: string; declined?: number[]; createdAt?: number; expiresAt?: number; aliases?: unknown[] } = {}): AdminSetView {
  const parsed = parseManifest(JSON.stringify({ v: 1, name: over.name ?? 'task remote', tool: 'task 2026.12.1', ...(over.aliases === undefined ? {} : { aliases: over.aliases }), entries }), 'sh');
  if (!parsed.ok) {
    throw new Error(parsed.errors.map((problem) => `${problem.field}: ${problem.message}`).join('|'));
  }
  const wire = manifestToWire(parsed.manifest);
  const read = manifestOfWire(wire);
  if (!read.ok) {
    throw new Error(read.message);
  }
  return {
    id: over.id ?? SET_ID,
    peer: CALLER,
    peerName: over.peerName ?? 'laptop',
    digest: allowSetDigest(read.manifest),
    name: parsed.manifest.name,
    ...(over.why === undefined ? {} : { why: over.why }),
    createdAt: over.createdAt ?? NOW - 300,
    expiresAt: over.expiresAt ?? NOW + 3600,
    declined: over.declined ?? [],
    manifest: wire,
    tool: 'task 2026.12.1',
    ...(read.manifest.aliases === undefined ? {} : { aliases: read.manifest.aliases }),
    entries: read.manifest.entries,
  };
}

export const policyOf = (defaults: PolicyBody['defaults']): PolicyBody => ({ v: 1, target: TARGET, version: 3, baseVersion: 2, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW, notAfter: NOW + 100_000, defaults, peers: {} });

/** The view as the daemon command `allowSetLocal` returns it: the stored manifest in wire form, not yet parsed into entries. */
export function rawView(v: AdminSetView): Record<string, unknown> {
  const { tool: _tool, entries: _entries, ...raw } = v;
  return raw;
}
