import { describe, expect, it } from 'vitest';
import { remoteRequestsPage } from './requests.js';

// The page row of a held request keeps the rule its caller declared for stdin: the Allow of the page writes it into the entry (queue-owner report, 2026-12-05).

const PEER = '11111111-1111-4111-8111-111111111111';
const SELF = '22222222-2222-4222-8222-222222222222';
const NOW = 1_800_000_000;
const DECL = { format: 'json' as const, maxBytes: 65536, chars: ['json', 'utf8-text'] };

const answer = (waiting: unknown[]) => ({ type: 'requests-list' as const, id: 'x', machine: { uuid: SELF, name: 'thinkcentre' }, policyMode: 'admin' as const, now: NOW, chain: { ok: true as const }, pendingTotal: 0, allowedNow: 0, truncated: false, waiting: waiting as never, pending: [] });
const held = { id: '00000001-0000-4000-8000-000000000000', peer: PEER, peerName: 'laptop', shell: 'sh', command: 'queue push remote.probe --stdin --cli-foreground', since: NOW - 5, deadline: NOW + 595 };

describe('waiting rows carry the stdin declaration', () => {
  it('a held request with a declaration gives a row with inputDecl, and the terminal command suggests the same flags', () => {
    const row = remoteRequestsPage(answer([{ ...held, input: { bytes: 12, sha256: 'a'.repeat(64) }, inputDecl: DECL }]), NOW).waiting[0];
    expect(row?.inputDecl).toEqual(DECL);
    expect(row?.nextCommand).toContain('--stdin json');
  });
  it('a held request without one gives a row without the key', () => {
    expect(remoteRequestsPage(answer([held]), NOW).waiting[0]).not.toHaveProperty('inputDecl');
  });
});

describe('waiting rows carry the command alias expansion', () => {
  it('a held request that uses an alias keeps the alias form as the command and gives the expansion; the terminal command allows the alias form', () => {
    const row = remoteRequestsPage(answer([{ ...held, command: '<@say> world', expanded: 'echo hello world' }]), NOW).waiting[0];
    expect(row?.command).toBe('<@say> world');
    expect(row?.expanded).toBe('echo hello world');
    expect(row?.nextCommand).toContain('<@say> world');
  });
  it('without an alias the row has no expanded key', () => {
    expect(remoteRequestsPage(answer([held]), NOW).waiting[0]).not.toHaveProperty('expanded');
  });
});
