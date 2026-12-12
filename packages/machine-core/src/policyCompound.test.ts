import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { assertPolicyBody, authorize, type PolicyBody, type PolicyEntry } from './policy.js';

// Compound tokens (typed-params-phase2.md, "Compound tokens and constrained names"): matching end to end through authorize.

const NOW = 1_800_000_000;
const TARGET = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const PEER = '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';
const KEY = keyId(generateSigningKeyPair().publicKey);

const body = (defaults: PolicyEntry[]): PolicyBody => ({ v: 2, target: TARGET, version: 1, baseVersion: 0, adminKeyId: KEY, issuedAt: NOW, notBefore: NOW - 60, notAfter: NOW + 3600, defaults, peers: {} });
const B = body([{ shell: 'sh', template: 'cat /home/x/logs/<d:date>.ndjson' }, { shell: 'sh', template: 'ls -l /home/x/pool/<r:name(dot,max=64)>' }]);
const asked = (command: string): boolean => authorize(B, PEER, { shell: 'sh', command }, NOW, () => 0, 'admin', 'box', 'posix').allowed;

describe('authorize with compound tokens', () => {
  it('loads', () => {
    expect(() => assertPolicyBody(B)).not.toThrow();
  });

  it('matches a real date file and refuses traversal and look-alikes', () => {
    expect(asked('cat /home/x/logs/2026-12-12.ndjson')).toBe(true);
    expect(asked('cat /home/x/logs/../etc.ndjson')).toBe(false);
    expect(asked('cat /home/x/logs/2026-12-12.ndjson /etc/passwd')).toBe(false);
    expect(asked('cat /home/x/logs/2026-02-30.ndjson')).toBe(false);
    expect(asked('cat /home/x/logs/2026-12-12.ndjson;id')).toBe(false);
    expect(asked('cat /home/x/logs/*.ndjson')).toBe(false);
  });

  it('plain name refuses climbing and hidden files', () => {
    expect(asked('ls -l /home/x/pool/job.1')).toBe(true);
    for (const v of ['..', 'a/b', '.hidden', 'a/../b', '-x']) expect(asked(`ls -l /home/x/pool/${v}`), v).toBe(false);
  });

  it('a body with a compound token whose parser refuses it is refused whole (malformed)', () => {
    const bad = body([{ shell: 'cmd', template: 'type /home/x/logs/<d:date>.ndjson' }]);
    expect(() => assertPolicyBody(bad)).toThrow(/sh or bash/);
  });
});
