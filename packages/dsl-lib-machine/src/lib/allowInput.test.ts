import { generateSigningKeyPair, keyId, type InputDeclaration } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { prepareAllow, prepareBatch, type AllowContext } from './allowFlow.js';
import { groupSelection } from './batchAllow.js';

// A held request carries the rule its CALLER declared for its stdin (stdin-input.md, D-stdin-caller-declared). The Allow of the page must write it into the entry:
// without it the entry "declares no input" and the held run ends `input-not-allowed` (report of queue-owner, 2026-12-05).

const NOW = Math.floor(Date.now() / 1000);
const SELF = '22222222-2222-4222-8222-222222222222';
const admin = generateSigningKeyPair();
const DECL: InputDeclaration = { format: 'json', maxBytes: 65536, chars: ['json', 'utf8-text'] };
const COMMAND = 'queue push remote.probe --stdin --cli-foreground';

const context = (): AllowContext => ({ ok: true, target: { uuid: SELF, name: 'thinkcentre' }, toSelf: true, policyMode: 'admin', adminKeyId: keyId(admin.publicKey), adminPublicKey: admin.publicKey, current: null, source: 'installed on this machine', delivery: 'install' });

describe('the Allow of a held request with a caller-declared stdin', () => {
  it('prepareAllow writes the declaration into the entry', async () => {
    const prepared = await prepareAllow(context(), { shell: 'sh', command: COMMAND, input: DECL }, NOW);
    expect(prepared).toMatchObject({ changed: true, added: [{ shell: 'sh', command: COMMAND, input: DECL }] });
  });
  it('without a declaration the entry has no input key (unchanged behaviour)', async () => {
    const prepared = await prepareAllow(context(), { shell: 'sh', command: COMMAND }, NOW);
    expect(prepared.changed && prepared.added[0]).not.toHaveProperty('input');
  });
  it('the batch keeps the declaration of each row, and two rows with other declarations are two entries', async () => {
    const A = { uuid: SELF, name: 'thinkcentre' };
    const other: InputDeclaration = { format: 'text', maxBytes: 1024, chars: ['letters'] };
    const groups = groupSelection([
      { id: '1', machine: A, shell: 'sh', command: COMMAND, input: DECL },
      { id: '2', machine: A, shell: 'sh', command: COMMAND, input: DECL },
      { id: '3', machine: A, shell: 'sh', command: COMMAND, input: other },
    ]);
    expect(groups[0]?.entries).toEqual([{ shell: 'sh', command: COMMAND, input: DECL }, { shell: 'sh', command: COMMAND, input: other }]);
    const one = groupSelection([{ id: '1', machine: A, shell: 'sh', command: COMMAND, input: DECL }]);
    const prepared = await prepareBatch([{ context: context(), entries: one[0]?.entries ?? [] }], {}, NOW);
    expect(prepared[0]?.changed).toBe(true);
  });
});
