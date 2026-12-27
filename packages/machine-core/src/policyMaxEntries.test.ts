import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import {
  POLICY_DEFAULT_MAX_ENTRIES_PER_LIST,
  POLICY_HARD_MAX_ENTRIES_PER_LIST,
  POLICY_MAX_VERSION,
  assertPolicyBody,
  entryCapOf,
  maxEntriesCapProblem,
  policyBodyVersion,
  type PolicyBody,
  type PolicyEntry,
} from './policy.js';
import { nextCommandAliasBody, nextDenyBody, nextPolicyBody, nextPolicyBodyMany, nextPolicyBodyPruneExpired, nextPolicyBodyRemoveMany, nextPolicyBodySetMaxEntries } from './policyEdit.js';

// MACH-257 / D-257-1: the per-list cap is an optional field of the signed policy (body version 7, which exists only for it).

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const KEY = keyId(generateSigningKeyPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY, now: NOW, machineName: 'thinkcentre' };

const exact = (i: number | string): PolicyEntry => ({ shell: 'sh', command: `echo ${i}` });
const many = (n: number, from = 0): PolicyEntry[] => Array.from({ length: n }, (_, i) => exact(from + i));

const body = (over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 1,
  target: TARGET,
  version: 3,
  baseVersion: 2,
  adminKeyId: KEY,
  issuedAt: NOW,
  notBefore: NOW - 60,
  notAfter: NOW + 3600,
  defaults: [{ shell: 'sh', command: 'uptime' }],
  peers: {},
  ...over,
});
const withCap = (cap: number, over: Partial<PolicyBody> = {}): PolicyBody => body({ v: 7, maxEntriesPerList: cap, ...over });

describe('constants and version', () => {
  it('this build reads up to version 7, the default cap is 500, the hard ceiling 1000', () => {
    expect(POLICY_MAX_VERSION).toBe(7);
    expect(POLICY_DEFAULT_MAX_ENTRIES_PER_LIST).toBe(500);
    expect(POLICY_HARD_MAX_ENTRIES_PER_LIST).toBe(1000);
  });

  it('policyBodyVersion is 7 only when the cap is present (it wins over every lower version)', () => {
    expect(policyBodyVersion([[]], undefined, undefined, { maxEntriesPerList: 600 })).toBe(7);
    expect(policyBodyVersion([[]], [{ shell: 'sh', command: 'x' }], undefined, { maxEntriesPerList: 600, reads: { ids: [], digest: '' } })).toBe(7);
    expect(policyBodyVersion([[]], undefined, undefined, {})).toBe(1);
    expect(policyBodyVersion([[]], [{ shell: 'sh', command: 'x' }], undefined, { maxEntriesPerList: undefined })).toBe(4);
  });

  it('entryCapOf: the field, else 500', () => {
    expect(entryCapOf(body())).toBe(500);
    expect(entryCapOf(withCap(750))).toBe(750);
  });
});

describe('assertPolicyBody: the cap read from the body', () => {
  it('a body without the field refuses 501 entries and names the cap', () => {
    expect(() => assertPolicyBody(body({ defaults: many(500) }))).not.toThrow();
    expect(() => assertPolicyBody(body({ defaults: many(501) }))).toThrow(/defaults has 501 entries, the cap of this policy is 500/);
  });

  it('a v7 body takes the cap from the field, for the default list and for a peer list', () => {
    expect(() => assertPolicyBody(withCap(600, { defaults: many(600) }))).not.toThrow();
    expect(() => assertPolicyBody(withCap(600, { defaults: many(601) }))).toThrow(/defaults has 601 entries, the cap of this policy is 600/);
    const peer = '22222222-2222-4222-8222-222222222222';
    expect(() => assertPolicyBody(withCap(600, { peers: { [peer]: many(600) } }))).not.toThrow();
    expect(() => assertPolicyBody(withCap(600, { peers: { [peer]: many(601) } }))).toThrow(new RegExp(`peers.${peer} has 601 entries, the cap of this policy is 600`));
  });

  it('refuses a cap that is not an integer from 201 to the hard ceiling, naming the rule and the default', () => {
    for (const bad of [200, 100, 1001, 550.5, '600', null, Number.NaN]) {
      expect(() => assertPolicyBody(withCap(bad as number)), String(bad)).toThrow(/maxEntriesPerList must be a whole number from 201 to 1000.*default of 500/);
    }
    expect(() => assertPolicyBody(withCap(1000))).not.toThrow();
  });

  it('keeps valid a signed policy whose explicit cap is at or below the new default (the old default was 200): 201 to 1000 are read', () => {
    expect(() => assertPolicyBody(withCap(201))).not.toThrow();
    expect(() => assertPolicyBody(withCap(300, { defaults: many(300) }))).not.toThrow();
    expect(() => assertPolicyBody(withCap(300, { defaults: many(301) }))).toThrow(/defaults has 301 entries, the cap of this policy is 300/);
    expect(() => assertPolicyBody(withCap(500))).not.toThrow();
  });

  it('refuses the field below body version 7, and a v7 body without it (version 7 exists only for the cap)', () => {
    expect(() => assertPolicyBody(body({ v: 4, maxEntriesPerList: 600, deny: [{ shell: 'sh', command: 'x' }] }))).toThrow(/maxEntriesPerList needs body version 7/);
    expect(() => assertPolicyBody(body({ v: 7 }))).toThrow(/version 7 body must hold maxEntriesPerList/);
  });

  it('a v7 body may carry every lower feature (deny, aliases) and the checks of those versions still apply', () => {
    expect(() => assertPolicyBody(withCap(600, { deny: [{ shell: 'sh', command: 'reboot' }], aliases: [{ name: 'x', text: 'echo hi' }] }))).not.toThrow();
  });

  it('an old reader (versions 1 to 6) refuses a v7 body and says what to do', () => {
    // An older build checks the field names first (as for reads at version 5): the whole document is refused, its previous list stays.
    expect(() => assertPolicyBody(withCap(600), { readsUpTo: 6 })).toThrow(/unknown field "maxEntriesPerList"/);
    // A v7 body whose field is hidden from the name check still gets the named version refusal with the update hint.
    const { maxEntriesPerList: _cap, ...bare } = withCap(600);
    expect(() => assertPolicyBody(bare, { readsUpTo: 6 })).toThrow(/unsupported version 7 \(this reader knows versions 1 to 6\): run `machine cli update` on this machine, then apply the policy again/);
  });
});

describe('maxEntriesCapProblem: the value to set', () => {
  it('accepts 501 to 1000', () => {
    expect(maxEntriesCapProblem(501)).toBeUndefined();
    expect(maxEntriesCapProblem(1000)).toBeUndefined();
  });

  it('refuses below, above, fractions, with the rule and the size reason', () => {
    expect(maxEntriesCapProblem(150)).toMatch(/500 is the default.*501 to 1000/);
    expect(maxEntriesCapProblem(1001)).toMatch(/at most 1000.*64 KiB/);
    expect(maxEntriesCapProblem(2.5)).toMatch(/whole number/);
  });

  it('refuses a value whose shortest possible entries could not fit one sealed document (64 KiB), computing the largest value that does', () => {
    // 64 KiB divided by the smallest sealed entry: a ceiling above it could never be filled.
    const problem = maxEntriesCapProblem(1000, 20 * 1024);
    expect(problem).toMatch(/could not fit/);
    expect(problem).toMatch(/at most \d+ entries of the shortest form/);
    expect(problem).toMatch(/20 KiB/);
  });
});

describe('the edits keep the cap and the version', () => {
  const capped = (over: Partial<PolicyBody> = {}): PolicyBody => withCap(600, over);

  it('allow keeps the field (v7) and takes the cap for its own check', () => {
    const r = nextPolicyBody(capped({ defaults: many(550) }), ctx, { kind: 'allow', entry: exact('new') });
    expect(r.changed && r.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
    if (r.changed) {
      expect(r.body.defaults).toHaveLength(551);
    }
  });

  it('remove, prune and renew keep it', () => {
    const rm = nextPolicyBodyRemoveMany(capped({ defaults: many(550) }), ctx, [{ index: 1, shell: 'sh', text: 'echo 0' }]);
    expect(rm.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
    expect(rm.body.defaults).toHaveLength(549);
    const expired = capped({ defaults: [{ shell: 'sh', command: 'old', limits: { expiresAt: NOW - 10 } }, exact(1)] });
    const pr = nextPolicyBodyPruneExpired(expired, ctx);
    expect(pr.changed && pr.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
  });

  it('block and alias edits keep it', () => {
    const bl = nextDenyBody(capped(), ctx, { kind: 'block', entry: { shell: 'sh', command: 'reboot' } });
    expect(bl.changed && bl.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
    const al = nextCommandAliasBody(capped(), ctx, { kind: 'set', name: 'greet', text: 'echo hi' });
    expect(al.changed && al.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
  });

  it('a body that never had the field never gets it (the lowest version rule)', () => {
    const r = nextPolicyBody(body(), ctx, { kind: 'allow', entry: exact('a') });
    expect(r.changed && r.body.v).toBe(1);
    expect(r.changed && 'maxEntriesPerList' in r.body).toBe(false);
  });
});

describe('nextPolicyBodyMany: the cap error is actionable', () => {
  it('names N, M, the command that raises the cap, the removal route and "Nothing was signed"', () => {
    const full = body({ defaults: many(500) });
    expect(() => nextPolicyBodyMany(full, ctx, many(5, 1000))).toThrow(/the list would hold 505 entries and a policy list holds at most 500/);
    let message = '';
    try {
      nextPolicyBodyMany(full, ctx, many(5, 1000));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('machine admin allow thinkcentre --max-entries <n>');
    expect(message).toContain('501 to 1000');
    expect(message).toContain('machine admin allow thinkcentre --remove --index <n>,<n>');
    expect(message).toContain('--list');
    expect(message).toMatch(/at least 5 /);
    expect(message).toMatch(/Nothing was signed/);
  });

  it('takes the cap from the current policy: 550 fit under a cap of 600, 601 do not (and the raise is no longer offered at the ceiling)', () => {
    const r = nextPolicyBodyMany(withCap(600, { defaults: many(595) }), ctx, many(5, 1000));
    expect(r.changed && r.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
    expect(() => nextPolicyBodyMany(withCap(600, { defaults: many(599) }), ctx, many(2, 1000))).toThrow(/would hold 601 entries and a policy list holds at most 600/);
    let message = '';
    try {
      nextPolicyBodyMany(withCap(1000, { defaults: many(999) }), ctx, many(2, 2000));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/at most 1000/);
    expect(message).toMatch(/already the maximum/);
    expect(message).not.toContain('--max-entries');
  });

  it('a single allow past the cap is refused with the same message, before anything is signed', () => {
    expect(() => nextPolicyBody(body({ defaults: many(500) }), ctx, { kind: 'allow', entry: exact('x') })).toThrow(/would hold 501 entries.*--max-entries.*Nothing was signed/s);
  });
});

describe('nextPolicyBodySetMaxEntries', () => {
  it('sets the cap: version 7, field written, lists untouched, version + 1', () => {
    const r = nextPolicyBodySetMaxEntries(body({ defaults: many(10) }), ctx, 800);
    expect(r.changed).toBe(true);
    if (!r.changed) {
      return;
    }
    expect(r.body).toMatchObject({ v: 7, maxEntriesPerList: 800, version: 4, baseVersion: 3 });
    expect(r.body.defaults).toEqual(many(10));
    expect(r.from).toBe(500);
    expect(r.to).toBe(800);
    expect(() => assertPolicyBody(r.body)).not.toThrow();
  });

  it('raising the cap of a machine without a policy starts at version 1', () => {
    const r = nextPolicyBodySetMaxEntries(undefined, ctx, 600);
    expect(r.changed && r.body).toMatchObject({ v: 7, version: 1, baseVersion: 0, maxEntriesPerList: 600, defaults: [] });
  });

  it('the same value changes nothing', () => {
    expect(nextPolicyBodySetMaxEntries(withCap(600), ctx, 600)).toEqual({ changed: false, reason: 'same' });
    expect(nextPolicyBodySetMaxEntries(body(), ctx, 500)).toEqual({ changed: false, reason: 'same' });
  });

  it('500 puts the default back: the field is omitted and the lowest version is written, when every list fits', () => {
    const r = nextPolicyBodySetMaxEntries(withCap(600, { defaults: many(150) }), ctx, 500);
    expect(r.changed).toBe(true);
    if (!r.changed) {
      return;
    }
    expect('maxEntriesPerList' in r.body).toBe(false);
    expect(r.body.v).toBe(1);
  });

  it('500 is refused while a list holds more than 500 (it names the list and the removal route)', () => {
    expect(() => nextPolicyBodySetMaxEntries(withCap(600, { defaults: many(550) }), ctx, 500)).toThrow(/defaults holds 550 entries.*remove at least 50.*--remove --index.*Nothing was signed/s);
  });

  it('refuses a value outside 501..1000 (and not 500) with the rule and nothing signed', () => {
    expect(() => nextPolicyBodySetMaxEntries(body(), ctx, 100)).toThrow(/Nothing was signed/);
    expect(() => nextPolicyBodySetMaxEntries(body(), ctx, 1001)).toThrow(/at most 1000.*Nothing was signed/s);
  });

  it('a lower cap that still fits every list is a restriction and is allowed', () => {
    const r = nextPolicyBodySetMaxEntries(withCap(900, { defaults: many(550) }), ctx, 700);
    expect(r.changed && r.body).toMatchObject({ v: 7, maxEntriesPerList: 700 });
  });

  it('a lower cap below the longest list is refused', () => {
    expect(() => nextPolicyBodySetMaxEntries(withCap(900, { defaults: many(800) }), ctx, 700)).toThrow(/holds 800 entries/);
  });
});

describe('the fold of retained restrictions keeps the cap (a machine over 500 entries must stay foldable)', () => {
  it('foldRestrictions on a v7 base of 550 entries gives a valid v7 body with the same cap', async () => {
    const { foldRestrictions } = await import('./policyFold.js');
    const { buildPolicyOp } = await import('./policyOp.js');
    const opBody = buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: '33333333-3333-4333-8333-333333333333', now: NOW, id: 'a'.repeat(22), items: [{ list: 'defaults', shell: 'sh', text: 'echo 0', action: 'remove', expanded: 'echo 0' }] });
    const r = foldRestrictions(withCap(600, { defaults: many(550) }), [{ body: opBody }], { target: TARGET, adminKeyId: KEY, now: NOW });
    if (!r.ok) {
      throw new Error(`${r.reason}: ${r.message}`);
    }
    expect(r.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
    expect(r.body.defaults).toHaveLength(549);
    expect(() => assertPolicyBody(r.body)).not.toThrow();
  });
});
