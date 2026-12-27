import { describe, expect, it } from 'vitest';
import { buildAllowSetAck, decideAllowSetRequest, parseAllowSetAck, parseAllowSetsData, type AllowSetsData, type EntryContext } from './allowSet.js';
import type { CommandAlias } from './commandAlias.js';
import { parseManifest, type Manifest } from './manifest.js';
import type { PolicyBody, PolicyEntry } from './policy.js';

// #388: the TARGET stores the definitions a manifest proposes (nothing is defined by it), refuses a definition that would change an existing meaning, and answers
// each entry that uses a proposed alias with its full expansion marked `proposed` (current table + proposals). It grants nothing: the policy decides.

const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;
const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
const SBX = '/usr/bin/sbx';
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'flow-status', shell: 'sh', text: '<@flow> status', ...over });
function manifestOf(entries: unknown[], aliases?: unknown): Manifest {
  const r = parseManifest(JSON.stringify({ v: 1, name: 'flow remote', ...(aliases === undefined ? {} : { aliases }), entries }), 'sh');
  if (!r.ok) {
    throw new Error(r.errors.map((problem) => problem.message).join(' | '));
  }
  return r.manifest;
}
const policyOf = (defaults: PolicyEntry[], aliases?: CommandAlias[]): PolicyBody => ({ v: aliases === undefined ? 1 : 5, target: SELF, version: 3, baseVersion: 2, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 100_000, defaults, peers: {}, ...(aliases === undefined ? {} : { aliases }) });
const ctxOf = (policy: PolicyBody | undefined): EntryContext => ({ policy, peer: PEER, now: NOW, usage: () => 0 });
const send = (manifest: Manifest, policy: PolicyBody | undefined, mode: 'submit' | 'status' = 'submit', data: AllowSetsData = { v: 1, sets: [] }) =>
  decideAllowSetRequest({ data, peer: { id: PEER, name: 'caller' }, mode, ttl: 3600, manifest, ctx: ctxOf(policy), newId: () => '0a4e28ba-2fa1-4d3b-a3f4-000000000001' });
const proposal = [{ name: 'flow', text: FLOW }];

describe('target: a definition that changes an existing meaning is refused', () => {
  it('submit: refused at once, nothing stored, with the fix', () => {
    const d = send(manifestOf([entry({ text: 'ls' })], [{ name: 'flow', text: '/other/flow' }]), policyOf([], [{ name: 'flow', text: FLOW }]));
    expect(d.kind).toBe('refused');
    if (d.kind !== 'refused') {
      return;
    }
    expect(d.reason).toBe('alias-conflict');
    expect(d.message).toContain('<@flow>');
    expect(d.message).toContain('machine admin cmd-alias set');
    expect(d.changed).toBe(false);
  });

  it('status: refused too, with the same reason and fix', () => {
    const d = send(manifestOf([entry({ text: 'ls' })], [{ name: 'flow', text: '/other/flow' }]), policyOf([], [{ name: 'flow', text: FLOW }]), 'status');
    expect(d.kind).toBe('refused');
    if (d.kind === 'refused') {
      expect(d.reason).toBe('alias-conflict');
    }
  });

  it('the same text is a no-op: no proposal is reported', () => {
    const d = send(manifestOf([entry()], proposal), policyOf([], [{ name: 'flow', text: FLOW }]));
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(d.ack.entries[0]?.proposed).toBeUndefined();
    expect(d.ack.entries[0]?.expanded).toBe(`${FLOW} status`);
  });
});

describe('target: an entry that uses a proposed alias', () => {
  it('is stored with the definitions, waits, and carries the full expansion marked proposed', () => {
    const d = send(manifestOf([entry(), entry({ id: 'plain', text: 'ls' })], proposal), policyOf([]));
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(d.created).toBe(true);
    expect(d.ack.entries.map((e) => e.state)).toEqual(['waiting', 'waiting']);
    expect(d.ack.entries[0]).toMatchObject({ expanded: `${FLOW} status`, proposed: ['flow'] });
    expect(d.ack.entries[1]?.proposed).toBeUndefined();
    expect(JSON.stringify(d.set?.manifest)).toContain(FLOW);
    expect(d.set?.manifest).toMatchObject({ aliases: [{ name: 'flow', text: FLOW }] });
  });

  it('works with no policy at all (a first allow of a new machine)', () => {
    const d = send(manifestOf([entry()], proposal), undefined);
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(d.ack.entries[0]).toMatchObject({ state: 'waiting', proposed: ['flow'], expanded: `${FLOW} status` });
  });

  it('is read with current table + proposals: a mix of a defined alias and a proposed one', () => {
    const d = send(manifestOf([entry({ text: '<@flow> status <@sbx>' })], proposal), policyOf([], [{ name: 'sbx', text: SBX }]));
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(d.ack.entries[0]).toMatchObject({ expanded: `${FLOW} status ${SBX}`, proposed: ['flow'] });
  });

  it('status with no stored set previews the expansion and creates nothing', () => {
    const d = send(manifestOf([entry()], proposal), policyOf([]), 'status');
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(d.ack.setId).toBeUndefined();
    expect(d.created).toBe(false);
    expect(d.data.sets).toHaveLength(0);
    expect(d.ack.entries[0]).toMatchObject({ state: 'waiting', proposed: ['flow'], expanded: `${FLOW} status` });
  });

  it('a name that is neither defined nor proposed is still refused at submit (unknown-alias)', () => {
    const d = send(manifestOf([entry({ text: '<@other> status' })], proposal), policyOf([]));
    expect(d.kind).toBe('refused');
    if (d.kind === 'refused') {
      expect(d.reason).toBe('unknown-alias');
    }
  });

  it('a note on the entry says the definition is only proposed', () => {
    const d = send(manifestOf([entry()], proposal), policyOf([]));
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(d.ack.entries[0]?.note).toMatch(/proposes <@flow>/);
  });

  it('later reads of the stored set: the owner defined the alias with the same text, the entry in force reads allowed (nothing proposed any more)', () => {
    const stored = send(manifestOf([entry()], proposal), policyOf([]));
    if (stored.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    const later = send(manifestOf([entry()], proposal), policyOf([{ shell: 'sh', command: '<@flow> status' }], [{ name: 'flow', text: FLOW }]), 'status', stored.data);
    if (later.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(later.ack.entries[0]?.state).toBe('allowed');
    expect(later.ack.entries[0]?.proposed).toBeUndefined();
  });

  it('later reads: the owner defined the alias with ANOTHER text meanwhile, the entry is refused with the cause and the fix, never allowed', () => {
    const stored = send(manifestOf([entry()], proposal), policyOf([]));
    if (stored.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    const later = send(manifestOf([entry()], proposal), policyOf([], [{ name: 'flow', text: '/other/flow' }]), 'status', stored.data);
    if (later.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(later.ack.entries[0]?.state).toBe('refused');
    expect(later.ack.entries[0]?.note).toMatch(/<@flow>.*another text|another text.*<@flow>/);
    expect(later.ack.entries[0]?.note).toContain('cmd-alias set');
  });
});

describe('ack and store: strict readers', () => {
  const ack = (proposed: unknown) => ({ type: 'allow-set-ack', id: SELF, digest: 'a'.repeat(64), state: 'open', created: false, name: 'n', entries: [{ index: 1, state: 'waiting', expanded: 'x y', proposed }] });

  it('the ack builder and reader carry `proposed` (names)', () => {
    const built = buildAllowSetAck({ id: SELF, digest: 'a'.repeat(64), state: 'open', created: false, name: 'n', entries: [{ index: 1, state: 'waiting', expanded: 'x y', proposed: ['flow'] }] });
    expect(built.entries[0]?.proposed).toEqual(['flow']);
    expect(parseAllowSetAck(built).ok).toBe(true);
  });

  it.each([['flow'], [[]], [['Flow']], [[1]], [['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']]])('refuses a proposed that is %j', (proposed) => {
    expect(parseAllowSetAck(ack(proposed)).ok).toBe(false);
  });

  it('allow-sets.json is read strictly: the definitions come back, a tampered one is refused (digest)', () => {
    const d = send(manifestOf([entry()], proposal), policyOf([]));
    if (d.kind !== 'ack' || d.set === undefined) {
      throw new Error('expected a stored set');
    }
    const back = parseAllowSetsData(JSON.parse(JSON.stringify(d.data)));
    expect(back.sets[0]?.manifest).toMatchObject({ aliases: [{ name: 'flow', text: FLOW }] });
    const tampered = JSON.parse(JSON.stringify(d.data)) as { sets: Array<{ manifest: { aliases: Array<{ text: string }> } }> };
    (tampered.sets[0] as { manifest: { aliases: Array<{ text: string }> } }).manifest.aliases[0]!.text = '/evil/flow';
    expect(() => parseAllowSetsData(tampered)).toThrow(/digest/);
  });
});
