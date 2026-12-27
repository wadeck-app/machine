import { describe, expect, it } from 'vitest';
import { decideAllowSetRequest, parseAllowSetAck, manifestOfWire, manifestToWire, type AllowSetsData, type EntryContext } from './allowSet.js';
import { planSetEntries } from './allowSetAdmin.js';
import { formatManifestSummary, parseManifest, summarizeManifest, type Manifest } from './manifest.js';
import type { CommandAlias } from './commandAlias.js';
import { entryFromText, nextPolicyBodyMany } from './policyEdit.js';
import type { PolicyBody, PolicyEntry } from './policy.js';

// #374: a manifest (allow-set) may carry `<@name>` entries (command-aliases.md section 7). The text stays in ALIAS form (what is signed, what the digest covers);
// the expansion comes only from the alias table of the signed policy of the target and is display + check data, never stored in the manifest.

const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;
const FLOW: CommandAlias = { name: 'flow', text: '/opt/bin/flow' };
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'flow-status', shell: 'sh', text: 'flow status', ...over });
const doc = (entries: unknown[], extra: Record<string, unknown> = {}): string => JSON.stringify({ v: 1, name: 'task remote', entries, ...extra });
function manifestOf(entries: unknown[], aliases?: readonly CommandAlias[]): Manifest {
  const r = parseManifest(doc(entries), 'sh', aliases);
  if (!r.ok) {
    throw new Error(r.errors.map((problem) => problem.message).join(' | '));
  }
  return r.manifest;
}
const messages = (json: string, aliases?: readonly CommandAlias[]): string => {
  const r = parseManifest(json, 'sh', aliases);
  if (r.ok) {
    throw new Error('expected a refusal');
  }
  return r.errors.map((problem) => `${problem.message} FIX ${problem.fix}`).join(' | ');
};
const policyOf = (defaults: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 5, target: SELF, version: 3, baseVersion: 2, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 100_000, defaults, peers: {}, aliases: [FLOW], ...over });

describe('parseManifest: an alias entry without a table (offline check)', () => {
  it('is accepted in alias form: kind from the line it stands for, the uses named, nothing expanded', () => {
    const m = manifestOf([entry({ text: '<@flow> status' }), entry({ id: 'show', text: '<@flow> show <id:name>' })]);
    expect(m.entries.map((e) => e.kind)).toEqual(['exact', 'typed']);
    expect(m.entries.map((e) => e.text)).toEqual(['<@flow> status', '<@flow> show <id:name>']);
    expect(m.entries[0]?.aliases).toEqual(['flow']);
    expect(m.entries[0]?.expanded).toBeUndefined();
  });

  it('two different aliases are two entries (no false duplicate from the stand-in)', () => {
    expect(() => manifestOf([entry({ text: '<@a> status' }), entry({ id: 'b', text: '<@b> status' })])).not.toThrow();
  });

  it('the same alias form twice is a duplicate', () => {
    expect(messages(doc([entry({ text: '<@a> status' }), entry({ id: 'b', text: '<@a> status' })]))).toMatch(/same entry/);
  });

  it.each(['flow a<@x>', '<@x:int> a', '<@x>y', 'flow --f=<@x>'])('refuses a glued or reserved form %j, naming the rule', (text) => {
    expect(messages(doc([entry({ text })]))).toMatch(/command alias|<@/);
  });

  it('refuses more than 8 uses', () => {
    expect(messages(doc([entry({ text: Array(9).fill('<@a>').join(' ') })]))).toMatch(/at most 8/);
  });
});

describe('parseManifest: with the alias table of the target', () => {
  it('expands the entry, shows the full line, and decides exact or typed from the expansion', () => {
    const m = manifestOf([entry({ text: '<@flow> status' }), entry({ id: 'show', text: '<@flow> show <id:name>' })], [FLOW]);
    expect(m.entries.map((e) => e.expanded)).toEqual(['/opt/bin/flow status', '/opt/bin/flow show <id:name>']);
    expect(m.entries.map((e) => e.kind)).toEqual(['exact', 'typed']);
  });

  it('an unknown alias is refused loudly with the fix (machine admin cmd-alias set)', () => {
    const text = messages(doc([entry({ text: '<@sbx> status' })]), [FLOW]);
    expect(text).toContain('unknown command alias <@sbx>');
    expect(text).toContain('machine admin cmd-alias set <machine> sbx');
  });

  it('an empty table refuses every alias (the target has none)', () => {
    expect(messages(doc([entry({ text: '<@flow> status' })]), [])).toContain('unknown command alias <@flow>');
  });

  it('the checks run on the expansion: a typed template that the expansion makes invalid is refused, naming the alias', () => {
    // `/opt/bin/flow` is fine; an expansion with a fixed-word violation is not.
    const text = messages(doc([entry({ text: '<@x> show <id:name>' })]), [{ name: 'x', text: 'a|b' }]);
    expect(text).toMatch(/x/);
  });

  it('two entries with the same expansion are the same entry', () => {
    expect(messages(doc([entry({ text: '<@flow> status' }), entry({ id: 'b', text: '/opt/bin/flow status' })]), [FLOW])).toMatch(/same entry/);
  });

  it('an expansion over 2048 characters is refused', () => {
    const long: CommandAlias = { name: 'big', text: 'a'.repeat(500) };
    expect(messages(doc([entry({ text: '<@big> <@big> <@big> <@big> <@big>' })]), [long])).toMatch(/2048|too|at most|characters/);
  });
});

describe('an alias never holds another alias nor a pattern (the table is checked by aliasTableProblem, no second validator)', () => {
  it('a table whose text nests <@b> is refused loudly, the entry is not read', () => {
    const text = messages(doc([entry({ text: '<@a> status' })]), [{ name: 'a', text: 'x <@b>' }, { name: 'b', text: 'y' }]);
    expect(text).toContain('one pass, no recursion');
  });

  it('a table whose text hides a typed placeholder is refused loudly', () => {
    const text = messages(doc([entry({ text: '<@a> status' })]), [{ name: 'a', text: 'flow show <id:name>' }]);
    expect(text).toContain('typed placeholder');
  });

  it('a table that is not sorted or has a duplicate is refused too', () => {
    expect(messages(doc([entry({ text: '<@a> status' })]), [{ name: 'b', text: 'y' }, { name: 'a', text: 'x' }])).toContain('sorted');
  });

  it('a manifest may PROPOSE definitions at the top (#388, manifestProposals.test.ts) but an entry never carries one: `aliases` is an unknown key of an entry', () => {
    expect(messages(doc([entry({ text: '<@a> status', aliases: [{ name: 'a', text: 'x' }] })]))).toMatch(/unknown key "aliases"/);
  });

  it('expansion is one pass: the output is never rescanned (a nested token is refused, never expanded twice)', () => {
    // Even with the table check bypassed by the caller of expandAliases, the manifest path refuses first; the line never reaches the checks.
    const r = parseManifest(doc([entry({ text: '<@a> status' })]), 'sh', [{ name: 'a', text: '<@b>' }, { name: 'b', text: 'y' }]);
    expect(r.ok).toBe(false);
  });
});

describe('the wire and the summary', () => {
  it('the wire keeps the alias form and no expansion: the digest and the stored set never hold a table text', () => {
    const m = manifestOf([entry({ text: '<@flow> status' })], [FLOW]);
    const wire = JSON.stringify(manifestToWire(m));
    expect(wire).toContain('<@flow> status');
    expect(wire).not.toContain('/opt/bin');
    const back = manifestOfWire(JSON.parse(wire));
    expect(back.ok).toBe(true);
  });

  it('the summary shows the alias form AND the full expansion when it is known, and says it is not known otherwise', () => {
    const known = formatManifestSummary(summarizeManifest(manifestOf([entry({ text: '<@flow> status' })], [FLOW])));
    expect(known).toContain('<@flow> status');
    expect(known).toContain('expands to: /opt/bin/flow status');
    const unknown = formatManifestSummary(summarizeManifest(manifestOf([entry({ text: '<@flow> status' })])));
    expect(unknown).toMatch(/not expanded/);
    expect(unknown).toContain('<@flow>');
  });
});

describe('planSetEntries: against the table of the policy the admin signs', () => {
  const m = manifestOf([entry({ text: '<@flow> status' }), entry({ id: 'show', text: '<@flow> show <id:name>' }), entry({ id: 'sbx', text: '<@sbx> run' })]);

  it('new entries carry the expansion; an unknown alias is refused and cannot be picked, with the fix', () => {
    const plan = planSetEntries(m.entries, [], policyOf([]), NOW, 'posix');
    expect(plan.map((p) => p.status)).toEqual(['new', 'new', 'refused']);
    expect(plan[0]?.expanded).toBe('/opt/bin/flow status');
    expect(plan[1]?.expanded).toBe('/opt/bin/flow show <id:name>');
    expect(plan[2]?.pickable).toBe(false);
    expect(plan[2]?.note).toContain('machine admin cmd-alias set');
  });

  it('no policy on record: every alias entry is refused (nothing is guessed)', () => {
    expect(planSetEntries(m.entries, [], undefined, NOW, 'posix').map((p) => p.status)).toEqual(['refused', 'refused', 'refused']);
  });

  it('matches both ways: a full-line entry covers the alias form, and an alias-form entry covers the full line', () => {
    const plan = planSetEntries(m.entries, [], policyOf([{ shell: 'sh', command: '/opt/bin/flow status' }, { shell: 'sh', template: '/opt/bin/flow show <id:name>' }]), NOW, 'posix');
    expect(plan.map((p) => p.status).slice(0, 2)).toEqual(['already-allowed', 'already-allowed']);
    const full = manifestOf([entry({ text: '/opt/bin/flow status' })]);
    expect(planSetEntries(full.entries, [], policyOf([{ shell: 'sh', command: '<@flow> status' }]), NOW, 'posix')[0]?.status).toBe('already-allowed');
  });

  it('the deny list is matched on the expansion', () => {
    const plan = planSetEntries(m.entries, [], policyOf([], { deny: [{ shell: 'sh', command: '/opt/bin/flow status' }] }), NOW, 'posix');
    expect(plan[0]).toMatchObject({ status: 'refused', pickable: false });
    expect(plan[0]?.note).toMatch(/deny list/);
  });

  it('an exact expansion that no Allow can write is refused', () => {
    const bad = manifestOf([entry({ text: '<@x> status' })]);
    const plan = planSetEntries(bad.entries, [], policyOf([], { aliases: [{ name: 'x', text: 'a <b:int>' }] }), NOW, 'posix');
    expect(plan[0]?.pickable).toBe(false);
  });
});

describe('signing: the alias entries are signed in alias form, with the table of the policy they are read with', () => {
  it('nextPolicyBodyMany keeps the aliases and the body stays version 5: entries and table are in ONE signed body', () => {
    const current = policyOf([]);
    const entries = [entryFromText('<@flow> status', 'sh', undefined, current.aliases), entryFromText('<@flow> show <id:name>', 'sh', undefined, current.aliases)];
    const edit = nextPolicyBodyMany(current, { target: SELF, adminKeyId: 'k', now: NOW }, entries);
    if (!edit.changed) {
      throw new Error('expected a change');
    }
    expect(edit.body.aliases).toEqual([FLOW]);
    expect(edit.body.v).toBe(5);
    expect(edit.body.defaults.map((e) => (e as { command?: string; template?: string }).command ?? (e as { template?: string }).template)).toEqual(['<@flow> status', '<@flow> show <id:name>']);
  });

  it('an alias missing from the table makes the entry refuse at signing (never signed as an exact literal)', () => {
    expect(() => entryFromText('<@sbx> status', 'sh', undefined, [FLOW])).toThrow(/unknown command alias/);
  });
});

describe('decideAllowSetRequest: the target reads alias entries with ITS signed table', () => {
  const ctxOf = (policy: PolicyBody | undefined): EntryContext => ({ policy, peer: PEER, now: NOW, usage: () => 0 });
  const empty = (): AllowSetsData => ({ v: 1, sets: [] });
  const send = (manifest: Manifest, policy: PolicyBody | undefined, mode: 'submit' | 'status' = 'submit', data = empty()) =>
    decideAllowSetRequest({ data, peer: { id: PEER, name: 'caller' }, mode, ttl: 3600, manifest, ctx: ctxOf(policy), newId: () => '0a4e28ba-2fa1-4d3b-a3f4-000000000001' });

  it('an unknown alias is refused at once with the fix and the set is NOT stored', () => {
    const d = send(manifestOf([entry({ text: '<@sbx> run' })]), policyOf([]));
    expect(d.kind).toBe('refused');
    if (d.kind !== 'refused') {
      return;
    }
    expect(d.reason).toBe('unknown-alias');
    expect(d.message).toContain('machine admin cmd-alias set');
    expect(d.message).toContain('sbx');
    expect(d.changed).toBe(false);
  });

  it('a target without any policy refuses the alias too', () => {
    expect(send(manifestOf([entry({ text: '<@flow> status' })]), undefined).kind).toBe('refused');
  });

  it('a known alias is stored in alias form and waits; the entry in force through its full line is already-allowed', () => {
    const d = send(manifestOf([entry({ text: '<@flow> status' }), entry({ id: 'b', text: '<@flow> list' })]), policyOf([{ shell: 'sh', command: '/opt/bin/flow list' }]));
    expect(d.kind).toBe('ack');
    if (d.kind !== 'ack') {
      return;
    }
    expect(d.ack.entries.map((e) => e.state)).toEqual(['waiting', 'already-allowed']);
    expect(JSON.stringify(d.set?.manifest)).toContain('<@flow> status');
  });

  it('a deny entry on the expansion refuses the entry (allowing is not enough)', () => {
    const d = send(manifestOf([entry({ text: '<@flow> status' })]), policyOf([], { deny: [{ shell: 'sh', command: '/opt/bin/flow status' }] }));
    expect(d.kind).toBe('ack');
    if (d.kind !== 'ack') {
      return;
    }
    expect(d.ack.entries[0]?.state).toBe('refused');
  });

  it('an alias removed after the set was stored never reads as allowed: it waits with a note naming the fix', () => {
    const stored = send(manifestOf([entry({ text: '<@flow> status' })]), policyOf([]));
    if (stored.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    const later = send(manifestOf([entry({ text: '<@flow> status' })]), policyOf([], { v: 1, aliases: undefined }), 'status', stored.data);
    expect(later.kind).toBe('ack');
    if (later.kind !== 'ack') {
      return;
    }
    expect(later.ack.entries[0]?.state).toBe('waiting');
    expect(later.ack.entries[0]?.note).toContain('cmd-alias set');
  });

  it('a typed alias entry is in force when the policy holds the same template in either form', () => {
    const m = manifestOf([entry({ text: '<@flow> show <id:name>' })]);
    expect(send(m, policyOf([{ shell: 'sh', template: '/opt/bin/flow show <id:name>' }]), 'submit').kind).toBe('ack');
    const d = send(m, policyOf([{ shell: 'sh', template: '<@flow> show <id:name>' }]));
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(d.ack.entries[0]?.state).toBe('already-allowed');
  });
});

// #377: the TARGET knows its signed alias table, so it answers what each alias entry stands for (`expanded` on the entry result), at --status too.
describe('decideAllowSetRequest: the target answers the expansion of an alias entry (#377)', () => {
  const ctxOf = (policy: PolicyBody | undefined): EntryContext => ({ policy, peer: PEER, now: NOW, usage: () => 0 });
  const send = (manifest: Manifest, policy: PolicyBody | undefined, mode: 'submit' | 'status' = 'submit', data: AllowSetsData = { v: 1, sets: [] }) =>
    decideAllowSetRequest({ data, peer: { id: PEER, name: 'caller' }, mode, ttl: 3600, manifest, ctx: ctxOf(policy), newId: () => '0a4e28ba-2fa1-4d3b-a3f4-000000000001' });
  const mixed = (): Manifest => manifestOf([entry({ text: '<@flow> status' }), entry({ id: 'plain', text: 'ls' }), entry({ id: 'show', text: '<@flow> show <id:name>' })]);

  it('status with NO stored set answers the full expansion of each alias entry and creates nothing', () => {
    const d = send(mixed(), policyOf([]), 'status');
    expect(d.kind).toBe('ack');
    if (d.kind !== 'ack') {
      return;
    }
    expect(d.ack.setId).toBeUndefined();
    expect(d.created).toBe(false);
    expect(d.changed).toBe(false);
    expect(d.data.sets).toHaveLength(0);
    expect(d.ack.entries.map((e) => e.expanded)).toEqual(['/opt/bin/flow status', undefined, '/opt/bin/flow show <id:name>']);
    expect(d.ack.entries.map((e) => e.state)).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it('status of a manifest with NO alias and no stored set is still refused unknown-set (unchanged)', () => {
    const d = send(manifestOf([entry({ text: 'ls' })]), policyOf([]), 'status');
    expect(d.kind === 'refused' && d.reason).toBe('unknown-set');
  });

  it('status with an unknown alias is refused like the submit, with the fix, nothing stored', () => {
    const d = send(manifestOf([entry({ text: '<@sbx> run' })]), policyOf([]), 'status');
    expect(d.kind).toBe('refused');
    if (d.kind !== 'refused') {
      return;
    }
    expect(d.reason).toBe('unknown-alias');
    expect(d.message).toContain('machine admin cmd-alias set');
    expect(d.changed).toBe(false);
  });

  it('the submit answer carries the expansion too, and the stored manifest still holds the alias form only', () => {
    const d = send(mixed(), policyOf([]));
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(d.ack.entries[0]?.expanded).toBe('/opt/bin/flow status');
    expect(JSON.stringify(d.set?.manifest)).not.toContain('/opt/bin/flow');
  });

  it('a later status of the stored set carries it, an entry already allowed too', () => {
    const stored = send(mixed(), policyOf([]));
    if (stored.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    const later = send(mixed(), policyOf([{ shell: 'sh', command: '/opt/bin/flow status' }]), 'status', stored.data);
    if (later.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(later.ack.entries[0]).toMatchObject({ state: 'allowed', expanded: '/opt/bin/flow status' });
  });

  it('an alias removed while a set waits: the entry carries the note and NO expansion', () => {
    const stored = send(mixed(), policyOf([]));
    if (stored.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    const later = send(mixed(), policyOf([], { v: 1, aliases: undefined }), 'status', stored.data);
    if (later.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(later.ack.entries[0]?.expanded).toBeUndefined();
    expect(later.ack.entries[0]?.note).toContain('cmd-alias set');
  });

  it('the ack parser accepts a bounded printable expansion and refuses a longer or non printable one', () => {
    const d = send(mixed(), policyOf([]), 'status');
    if (d.kind !== 'ack') {
      throw new Error('expected an ack');
    }
    expect(parseAllowSetAck(JSON.parse(JSON.stringify(d.ack))).ok).toBe(true);
    const withExpanded = (expanded: unknown) => parseAllowSetAck({ ...d.ack, entries: [{ index: 1, state: 'waiting', expanded }] });
    expect(withExpanded('x'.repeat(2048)).ok).toBe(true);
    expect(withExpanded('x'.repeat(2049)).ok).toBe(false);
    expect(withExpanded('a\u0007b').ok).toBe(false);
    expect(withExpanded(5).ok).toBe(false);
  });
});
