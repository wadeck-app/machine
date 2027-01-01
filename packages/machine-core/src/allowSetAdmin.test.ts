import { describe, expect, it } from 'vitest';
import { authorize, type PolicyBody, type PolicyEntry } from './policy.js';
import { parseManifest, type Manifest } from './manifest.js';
import { nextPolicyBodyMany, entryFromText } from './policyEdit.js';
import { parseLifetime } from './lifetime.js';
import { parsePick, pickSetEntries, planSetEntries, setEntryLifetime } from './allowSetAdmin.js';

// allow-set-request.md, slice 2: what the admin machine decides from a set, with no I/O: the status of every entry against its own record of the policy, the
// numbers or ids the owner picks, and the lifetime that is signed. Nothing here adds a right: `nextPolicyBodyMany` plus the admin signature does.

const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'flow-status', shell: 'sh', text: 'flow status', ...over });
function manifestOf(entries: unknown[]): Manifest {
  const r = parseManifest(JSON.stringify({ v: 1, name: 'task remote', entries }), 'sh');
  if (!r.ok) {
    throw new Error(r.errors.map((problem) => problem.message).join(' | '));
  }
  return r.manifest;
}
const policyOf = (defaults: PolicyEntry[]): PolicyBody => ({ v: 1, target: SELF, version: 3, baseVersion: 2, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW - 10, notAfter: NOW + 100_000, defaults, peers: {} });
const ctx = { target: SELF, adminKeyId: 'k', now: NOW };

describe('planSetEntries: the status of every entry', () => {
  const entries = manifestOf([
    entry(),
    entry({ id: 'flow-list', text: 'flow list' }),
    entry({ id: 'flow-show', text: 'flow show <flowId:name> --json' }),
    entry({ id: 'flow-old', text: 'flow old' }),
    entry({ id: 'flow-bash', text: 'flow bash' }),
    entry({ id: 'flow-pipe', text: 'rm -rf /tmp/x' }),
  ]).entries;

  it('new, already-allowed, renew (expired), different (another shell) and refused, each with a note and whether it can be picked', () => {
    const policy = policyOf([
      { shell: 'sh', command: 'flow list' },
      { shell: 'sh', command: 'flow old', limits: { expiresAt: NOW - 5 } },
      { shell: 'bash', command: 'flow bash' },
    ]);
    const plan = planSetEntries(entries, [], policy, NOW, 'posix');
    expect(plan.map((p) => p.status)).toEqual(['new', 'already-allowed', 'new', 'renew', 'different', 'new']);
    expect(plan.map((p) => p.pickable)).toEqual([true, false, true, true, true, true]);
    expect(plan[4]?.note).toMatch(/bash/);
    expect(plan[3]?.note).toMatch(/expired/);
    expect(plan[1]?.note).toMatch(/already allowed/);
  });

  it('a deny-listed command is refused and cannot be picked; so is a text no Allow can write', () => {
    const policy: PolicyBody = { ...policyOf([]), v: 4, deny: [{ shell: 'sh', command: 'flow status' }] };
    const plan = planSetEntries(entries, [], policy, NOW, 'posix');
    expect(plan[0]).toMatchObject({ status: 'refused', pickable: false });
    expect(plan[0]?.note).toMatch(/deny list/);
  });

  it('an exact text that a typed entry of the policy covers is already-allowed (the target says the same), not a new exact entry', () => {
    const m = manifestOf([entry({ text: 'flow show abc --json' }), entry({ id: 'other', text: 'flow show a/b --json' })]);
    const plan = planSetEntries(m.entries, [], policyOf([{ shell: 'sh', template: 'flow show <flowId:name> --json' }]), NOW, 'posix');
    expect(plan.map((p) => p.status)).toEqual(['already-allowed', 'new']);
    expect(plan.map((p) => p.pickable)).toEqual([false, true]);
  });

  it('a typed text is already-allowed under other labels (the signer skips it as a duplicate), not under another type', () => {
    const m = manifestOf([entry({ text: 'flow show <e:name> --json' }), entry({ id: 'other', text: 'flow show <e:name(dot)> --json' })]);
    const policy = policyOf([{ shell: 'sh', template: 'flow show <flowId:name> --json' }]);
    const plan = planSetEntries(m.entries, [], policy, NOW, 'posix');
    expect(plan.map((p) => p.status)).toEqual(['already-allowed', 'new']);
    expect(nextPolicyBodyMany(policy, ctx, [entryFromText('flow show <e:name> --json', 'sh')])).toMatchObject({ changed: false });
  });

  it('the same text allowed with another input rule is different and can be picked (the target says different too); the same rule is already-allowed', () => {
    const stdin = { format: 'json', chars: ['letters', 'digits', 'space', 'punct'], max: '64k' };
    const other = manifestOf([entry({ id: 'o', text: 'flow other', stdin: { format: 'text', chars: ['letters'], max: '8k' } })]).entries[0]?.stdin;
    const m = manifestOf([entry({ stdin }), entry({ id: 'b', text: 'flow b', stdin }), entry({ id: 'c', text: 'flow c' })]);
    const same = m.entries[0]?.stdin;
    const plan = planSetEntries(m.entries, [], policyOf([{ shell: 'sh', command: 'flow status', input: same }, { shell: 'sh', command: 'flow b', input: other }, { shell: 'sh', command: 'flow c', input: other }]), NOW, 'posix');
    expect(plan.map((p) => p.status)).toEqual(['already-allowed', 'different', 'different']);
    expect(plan.map((p) => p.pickable)).toEqual([false, true, true]);
    expect(plan[1]?.note).toMatch(/stdin: text.*stdin: json/);
    expect(plan[2]?.note).toMatch(/stdin: text.*no stdin/);
  });

  it('a declined entry reads declined and cannot be picked; without a policy everything is new', () => {
    const plan = planSetEntries(entries, [2], undefined, NOW, 'posix');
    expect(plan.map((p) => p.status)).toEqual(['new', 'declined', 'new', 'new', 'new', 'new']);
    expect(plan[1]?.pickable).toBe(false);
  });

  it('carries the lifetime hint as the caller wrote it, with the flag the owner must see', () => {
    const m = manifestOf([entry({ times: 60 }), entry({ id: 'b', text: 'flow b', for: 'permanent' }), entry({ id: 'c', text: 'flow c', for: '3d' }), entry({ id: 'd', text: 'flow d' })]);
    const plan = planSetEntries(m.entries, [], undefined, NOW, 'posix');
    expect(plan.map((p) => p.hintText)).toEqual(['60 calls', 'permanent', '3d', 'no hint']);
    expect(plan.map((p) => p.flag !== undefined)).toEqual([true, true, false, false]);
  });
});

describe('parsePick: the numbers or ids the owner picks', () => {
  const plan = planSetEntries(manifestOf([entry(), entry({ id: 'flow-list', text: 'flow list' }), entry({ id: 'flow-show', text: 'flow show <flowId:name> --json' })]).entries, [], policyOf([{ shell: 'sh', command: 'flow list' }]), NOW, 'posix');

  it('accepts numbers, ranges and ids, in any order, once each', () => {
    expect(parsePick('3,1', plan)).toEqual({ ok: true, indices: [1, 3] });
    expect(parsePick('flow-show, 1', plan)).toEqual({ ok: true, indices: [1, 3] });
    expect(parsePick('1-3', plan.map((p) => ({ ...p, pickable: true })))).toEqual({ ok: true, indices: [1, 2, 3] });
    expect(parsePick('1,1', plan)).toEqual({ ok: true, indices: [1] });
  });

  it('refuses with the cause and the way out: unknown number, unknown id, empty, an entry that cannot be picked', () => {
    expect(parsePick('9', plan)).toMatchObject({ ok: false, message: expect.stringMatching(/no entry 9.*1 to 3/) });
    expect(parsePick('nope', plan)).toMatchObject({ ok: false, message: expect.stringMatching(/"nope".*flow-status/) });
    expect(parsePick('', plan)).toMatchObject({ ok: false });
    expect(parsePick('1,,2', plan)).toMatchObject({ ok: false });
    expect(parsePick('2', plan)).toMatchObject({ ok: false, message: expect.stringMatching(/entry 2.*already allowed/) });
    expect(parsePick('3-1', plan)).toMatchObject({ ok: false });
  });
});

describe('setEntryLifetime: a hint is a default, never applied in silence', () => {
  const [hinted, bare] = planSetEntries(manifestOf([entry({ times: 5 }), entry({ id: 'b', text: 'flow b' })]).entries, [], undefined, NOW, 'posix');

  it('the hint of the caller is used and said so; a flag of the owner replaces it for every entry and says chosen by you', () => {
    expect(setEntryLifetime(hinted as never, {})).toEqual({ ok: true, input: { times: '5' }, source: 'hint' });
    expect(setEntryLifetime(hinted as never, { for: '2d' })).toEqual({ ok: true, input: { for: '2d' }, source: 'chosen' });
    expect(setEntryLifetime(bare as never, { for: 'permanent' })).toEqual({ ok: true, input: { for: 'permanent' }, source: 'chosen' });
  });

  it('an entry with no hint and no flag has no lifetime: refused, naming the entry and the flags (never permanent by default)', () => {
    const r = setEntryLifetime(bare as never, {});
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.message).toMatch(/flow b.*--times.*--for.*--until/s);
  });
});

describe('a subset that includes already-allowed entries never signs a duplicate', () => {
  const m = manifestOf([entry(), entry({ id: 'flow-list', text: 'flow list' }), entry({ id: 'flow-show', text: 'flow show <flowId:name> --json' })]);
  const asked = (): PolicyEntry[] => m.entries.map((e) => entryFromText(e.text, 'sh', parseLifetime({ for: 'permanent' }, NOW)));

  it('the entries in force are skipped: one version, only the missing ones added, each text once', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow list' }]);
    const edit = nextPolicyBodyMany(policy, ctx, asked());
    if (!edit.changed) {
      throw new Error('expected a change');
    }
    expect(edit.added).toHaveLength(2);
    expect(edit.skipped).toHaveLength(1);
    expect(edit.body.version).toBe(4);
    const texts = edit.body.defaults.map((e) => `${e.shell}:${'template' in e && e.template !== undefined ? e.template : e.command}`);
    expect(texts).toHaveLength(3);
    expect(new Set(texts).size).toBe(3);
  });

  it('when every picked entry is already in force nothing is signed', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow status' }, { shell: 'sh', command: 'flow list' }, { shell: 'sh', template: 'flow show <flowId:name> --json' }]);
    expect(nextPolicyBodyMany(policy, ctx, asked())).toEqual({ changed: false, reason: 'already-allowed' });
  });
});

describe('the subset is signed as ONE policy, and a set grants nothing until then', () => {
  it('nextPolicyBodyMany over the picked subset gives one version (base + 1) holding exactly those entries; the others stay refused', () => {
    const m = manifestOf([entry(), entry({ id: 'flow-list', text: 'flow list' }), entry({ id: 'flow-show', text: 'flow show <flowId:name> --json' })]);
    const policy = policyOf([]);
    const picked = [m.entries[0], m.entries[2]].map((e) => entryFromText((e as { text: string }).text, 'sh', parseLifetime({ for: '1d' }, NOW)));
    const before = (command: string): boolean => authorize(policy, '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab', { shell: 'sh', command }, NOW, () => 0, 'admin', undefined, 'posix').allowed;
    expect(before('flow status')).toBe(false);
    const edit = nextPolicyBodyMany(policy, ctx, picked);
    if (!edit.changed) {
      throw new Error('expected a change');
    }
    expect(edit.body.version).toBe(4);
    expect(edit.body.baseVersion).toBe(3);
    expect(edit.body.defaults).toHaveLength(2);
    const allowed = (command: string): boolean => authorize(edit.body, '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab', { shell: 'sh', command }, NOW, () => 0, 'admin', undefined, 'posix').allowed;
    expect(allowed('flow status')).toBe(true);
    expect(allowed('flow show abc --json')).toBe(true);
    expect(allowed('flow list')).toBe(false);
  });
});

describe('pickSetEntries (shared by `machine admin allow-set` and `machine policy allow-set`)', () => {
  const plan = planSetEntries(manifestOf([entry(), entry({ id: 'flow-list', text: 'flow list' }), entry({ id: 'flow-show', text: 'flow show <flowId:name> --json' })]).entries, [], policyOf([{ shell: 'sh', command: 'flow list' }]), NOW, 'posix');

  it('entries: the parsed pick; all: every entry that can be signed; aliases: no entry', () => {
    expect(pickSetEntries({ kind: 'entries', text: '3,1' }, plan)).toEqual({ ok: true, indices: [1, 3] });
    expect(pickSetEntries({ kind: 'all' }, plan)).toEqual({ ok: true, indices: [1, 3] });
    expect(pickSetEntries({ kind: 'aliases' }, plan)).toEqual({ ok: true, indices: [] });
  });

  it('all with nothing that can be signed is refused with the status of every entry', () => {
    const none = plan.map((p) => ({ ...p, pickable: false }));
    expect(pickSetEntries({ kind: 'all' }, none)).toMatchObject({ ok: false, message: expect.stringContaining('nothing in this set can be signed: 1 new, 2 already-allowed, 3 new') });
  });
});
