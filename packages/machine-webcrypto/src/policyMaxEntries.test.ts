import { assertPolicyBody as coreAssert, nextPolicyBody as coreNext, nextPolicyBodyMany as coreMany, nextPolicyBodyRemoveMany as coreRemoveMany, nextCommandAliasBody as coreAlias, POLICY_HARD_MAX_ENTRIES_PER_LIST as CORE_HARD, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { keyId as coreKeyId } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, uuid } from '../test-support/kit.js';
import { POLICY_DEFAULT_MAX_ENTRIES_PER_LIST, POLICY_HARD_MAX_ENTRIES_PER_LIST, assertPolicyBody } from './documents.js';
import { nextCommandAliasBody, nextPolicyBody, nextPolicyBodyMany, nextPolicyBodyRemoveMany } from './policyEdit.js';

// MACH-257 / D-257-1: the browser copy of the per-list cap (body version 7). It must answer like machine-core on the same inputs.

const NOW = 1_800_000_000;
const TARGET = uuid();
const KEY_ID = coreKeyId(newPair().publicKey);
const ctx = { target: TARGET, adminKeyId: KEY_ID, now: NOW, machineName: 'thinkcentre' };
const exact = (i: number | string): PolicyEntry => ({ shell: 'sh', command: `echo ${i}` });
const many = (n: number, from = 0): PolicyEntry[] => Array.from({ length: n }, (_, i) => exact(from + i));
const body = (over: Partial<PolicyBody> = {}): PolicyBody => ({ v: 1, target: TARGET, version: 3, baseVersion: 2, adminKeyId: KEY_ID, issuedAt: NOW - 100, notBefore: NOW - 100, notAfter: NOW + 1000, defaults: [exact('uptime')], peers: {}, ...over });
const capped = (cap: number, over: Partial<PolicyBody> = {}): PolicyBody => body({ v: 7, maxEntriesPerList: cap, ...over });

describe('the copy of the cap constants and of assertPolicyBody', () => {
  it('same constants as machine-core', () => {
    expect(POLICY_DEFAULT_MAX_ENTRIES_PER_LIST).toBe(500);
    expect(POLICY_HARD_MAX_ENTRIES_PER_LIST).toBe(CORE_HARD);
  });

  it('answers like machine-core on bodies with and without the field', () => {
    const peer = uuid();
    const bodies: PolicyBody[] = [body({ defaults: many(500) }), body({ defaults: many(501) }), capped(600, { defaults: many(600) }), capped(600, { defaults: many(601) }), capped(600, { peers: { [peer]: many(601) } }), capped(200), capped(201), capped(500), capped(1001), body({ v: 7 }), body({ v: 4, maxEntriesPerList: 600 })];
    for (const b of bodies) {
      const run = (f: (v: unknown, o?: { readsUpTo?: number }) => void): string => {
        try {
          f(b);
          return 'ok';
        } catch (e) {
          return (e as Error).message;
        }
      };
      expect(run(assertPolicyBody), JSON.stringify({ v: b.v, cap: b.maxEntriesPerList, n: b.defaults.length })).toBe(run(coreAssert));
    }
  });

  it('an old reader refuses a v7 body', () => {
    expect(() => assertPolicyBody(capped(600), { readsUpTo: 6 })).toThrow(/unknown field "maxEntriesPerList"/);
  });
});

describe('the edits of the copy keep the cap and give the same answer as machine-core', () => {
  it('allow, remove, alias keep the field and the version', () => {
    const base = capped(600, { defaults: many(550) });
    expect(nextPolicyBody(base, ctx, { kind: 'allow', entry: exact('new') })).toEqual(coreNext(base, ctx, { kind: 'allow', entry: exact('new') }));
    const refs = [{ index: 1, shell: 'sh' as const, text: 'echo 0' }];
    expect(nextPolicyBodyRemoveMany(base, ctx, refs)).toEqual(coreRemoveMany(base, ctx, refs));
    expect(nextCommandAliasBody(base, ctx, { kind: 'set', name: 'greet', text: 'echo hi' })).toEqual(coreAlias(base, ctx, { kind: 'set', name: 'greet', text: 'echo hi' }));
    const r = nextPolicyBody(base, ctx, { kind: 'allow', entry: exact('new') });
    expect(r.changed && r.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
  });

  it('nextPolicyBodyMany: the cap of the body, and the same actionable message as machine-core', () => {
    const ok = capped(600, { defaults: many(595) });
    expect(nextPolicyBodyMany(ok, ctx, many(5, 1000))).toEqual(coreMany(ok, ctx, many(5, 1000)));
    const full = body({ defaults: many(500) });
    const message = (f: () => unknown): string => {
      try {
        f();
      } catch (e) {
        return (e as Error).message;
      }
      return 'no error';
    };
    const web = message(() => nextPolicyBodyMany(full, ctx, many(5, 1000)));
    expect(web).toBe(message(() => coreMany(full, ctx, many(5, 1000))));
    expect(web).toMatch(/would hold 505 entries and a policy list holds at most 500.*machine admin allow thinkcentre --max-entries <n>.*--remove --index <n>,<n>.*Nothing was signed/);
  });

  it('a single allow past the cap is refused like machine-core', () => {
    const full = body({ defaults: many(500) });
    expect(() => nextPolicyBody(full, ctx, { kind: 'allow', entry: exact('x') })).toThrow(/would hold 501 entries.*Nothing was signed/);
  });
});
