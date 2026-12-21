import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SignedDocument } from '@wadeck-app/machine-core';
import { adminRelayAccess, emptyReport, formatDistribution, put, removeRevokedFromRelay } from './distribute.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { RelayError, type RelayClient } from './relayClient.js';
import { writeRelayConfig } from './relayStore.js';
import { cli, ok } from './testing.js';

// `adminRelayAccess` with no admin relay token (relay-free.md section 10): the admin commands deliver to the online peers directly, like `approve`, instead of stopping.

const doc = (id: string): SignedDocument => ({ body: { id, kind: 'peer' } }) as unknown as SignedDocument;
const nas = { uuid: '11111111-1111-4111-8111-111111111111', name: 'nas' };

let root: string;
let relay: FakeRelay | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-relayfree-'));
  mkdirSync(join(root, 'a'));
});
afterEach(async () => {
  await relay?.close();
  relay = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe('adminRelayAccess without an admin relay token', () => {
  it('returns a relay-free access, never undefined: no URL, flagged, and every relay call refuses with no_relay naming the fix', async () => {
    const access = adminRelayAccess(join(root, 'a'));
    expect(access).toBeDefined();
    expect(access?.relayFree).toBe(true);
    expect(access?.relayUrl).toBeUndefined();
    const error = await (access?.client as RelayClient).putInboxDocument(nas.uuid, doc('d1')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RelayError);
    expect((error as RelayError).code).toBe('no_relay');
    expect((error as Error).message).toMatch(/machine admin distribute/);
  });

  it('an injected client is NOT used when there is no token (a double that throws must never be called)', async () => {
    let calls = 0;
    const injected = new Proxy({} as RelayClient, { get: () => () => (calls++, Promise.reject(new Error('relay called'))) });
    const access = adminRelayAccess(join(root, 'a'), injected);
    expect(access?.client).not.toBe(injected);
    await expect((access?.client as RelayClient).putInboxDocument(nas.uuid, doc('d1'))).rejects.toThrow(/no relay/i);
    expect(calls).toBe(0);
  });

  it('a document for an unreachable peer is offline (exit 0, the exact retry named); one that was refused is a failure', async () => {
    const access = adminRelayAccess(join(root, 'a'));
    const sender = (code: 'unreachable' | 'refused') => ({ client: (access as NonNullable<typeof access>).client, adminUuid: 'admin', now: () => 1000, configDir: join(root, 'a'), direct: async () => ({ ok: false as const, code, cause: `cause-${code}`, ms: 1 }) });
    const off = emptyReport();
    await put(sender('unreachable'), off, nas, 'policy', () => doc('d1'));
    const offline = formatDistribution(off, 'the policy', `machine admin distribute ${nas.uuid}`);
    expect(offline.failed).toBe(false);
    expect(offline.out).toContain(`machine admin distribute ${nas.uuid}`);
    const refused = emptyReport();
    await put(sender('refused'), refused, nas, 'policy', () => doc('d1'));
    expect(formatDistribution(refused, 'the policy', 'retry').failed).toBe(true);
  });

  it('removing a revoked machine from the relay is skipped (nothing to remove), not reported as a failure', async () => {
    const access = adminRelayAccess(join(root, 'a'));
    const report = emptyReport();
    await removeRevokedFromRelay((access as NonNullable<typeof access>).client, report, nas.uuid, 'nas');
    expect(report.failures).toEqual([]);
    expect(report.aborted).toBe(false);
  });

  it('with a relay joined but no admin token, the record of a revoked machine is left on the relay and SAID, with the command that removes it later', async () => {
    writeRelayConfig(join(root, 'a'), { relayUrl: 'https://relay.example.com', token: 'tok_x', label: 'a', claimedAt: '2026-12-09T00:00:00Z' }, false);
    const access = adminRelayAccess(join(root, 'a'));
    const report = emptyReport();
    await removeRevokedFromRelay((access as NonNullable<typeof access>).client, report, nas.uuid, 'nas');
    expect(report.failures).toEqual([]);
    expect(report.warnings?.join('\n')).toMatch(/relay may still hold the record of "nas".*machine admin login.*machine admin distribute 11111111/);
  });

  it('the screen does not claim "no relay is configured" when a relay exists but the admin token is missing; the detail names both fixes', () => {
    const report = emptyReport();
    report.offline = [{ toUuid: nas.uuid, toName: 'nas', kind: 'peer', cause: 'refused' }];
    const formatted = formatDistribution(report, 'the policy', 'machine admin distribute nas');
    expect(formatted.out).not.toMatch(/relay/i);
    expect(formatted.detail?.join('\n')).toMatch(/no relay is configured, or this machine has no admin relay token: `machine admin login`/);
  });
});

describe('adminRelayAccess with an admin relay token', () => {
  it('is unchanged: the relay URL, not flagged relay-free, the injected client used', async () => {
    relay = await startFakeRelay({ adminCode: '87654321' });
    await ok(join(root, 'a'), ['init', '--name', 'desktop']);
    await ok(join(root, 'a'), ['admin', 'login', '87654321', '--full-access', '--relay', relay.url]);
    const injected = {} as RelayClient;
    const access = adminRelayAccess(join(root, 'a'), injected);
    expect(access?.relayFree).toBe(false);
    expect(access?.relayUrl).toBe(relay.url);
    expect(access?.client).toBe(injected);
    expect((await cli(join(root, 'a'), ['status'])).code).toBe(0);
  });
});
