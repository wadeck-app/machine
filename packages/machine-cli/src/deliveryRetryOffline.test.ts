import { describe, expect, it } from 'vitest';
import type { SignedDocument } from '@wadeck-app/machine-core';
import { deliverItem } from './deliveryRetry.js';
import { emptyReport } from './distribute.js';
import { noRelayClient } from './noRelayClient.js';

// A document for an offline machine with no relay is not stored anywhere: the daemon keeps it for the page's retry (relay-free.md section 10).

const doc = { body: { id: 'd1', kind: 'peer' } } as unknown as SignedDocument;
const nas = { uuid: '11111111-1111-4111-8111-111111111111', name: 'nas' };

describe('deliverItem with no relay', () => {
  it('an offline machine is not "stored": the item is kept for a retry, and it is not a refusal', async () => {
    const sender = { client: noRelayClient(), adminUuid: 'admin', now: () => 1000, configDir: 'unused', direct: async () => ({ ok: false as const, code: 'unreachable' as const, cause: 'down', ms: 1 }) };
    const report = emptyReport();
    const sent = await deliverItem(sender, report, { to: nas, kind: 'peer', document: doc });
    expect(report.failures).toEqual([]);
    expect(report.offline).toHaveLength(1);
    expect(sent).toMatchObject({ stored: false, refused: false, go: true });
  });

  it('a machine that took it directly is stored', async () => {
    const sender = { client: noRelayClient(), adminUuid: 'admin', now: () => 1000, configDir: 'unused', direct: async () => ({ ok: true as const, outcome: 'installed' as const, ms: 1 }) };
    const sent = await deliverItem(sender, emptyReport(), { to: nas, kind: 'peer', document: doc });
    expect(sent).toMatchObject({ stored: true, refused: false });
  });
});
