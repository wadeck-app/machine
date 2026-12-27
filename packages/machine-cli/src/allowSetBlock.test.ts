import { allowSetDigest, manifestOfWire, manifestToWire, parseManifest, planSetEntries, type AdminSetView, type PolicyBody, type SetEntryPlan } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { proposalLines, setBlockLines } from './allowSetBlock.js';
import { allowSetsLines } from './cliRequestsRemote.js';
import type { CommandContext } from './cliTypes.js';

// The ALLOW SETS block of `machine requests <machine>` (allow-set-request.md): one block per set, each entry as it would be signed, 100 columns of printable ASCII.

const NOW = 1_800_000_000;
const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';

function viewOf(entries: unknown[], over: { name?: string; why?: string; peerName?: string; declined?: number[] } = {}): AdminSetView {
  const parsed = parseManifest(JSON.stringify({ v: 1, name: over.name ?? 'task remote', tool: 'task 1', entries }), 'sh');
  if (!parsed.ok) {
    throw new Error(parsed.errors.map((problem) => problem.message).join('|'));
  }
  const wire = manifestToWire(parsed.manifest);
  const read = manifestOfWire(wire);
  if (!read.ok) {
    throw new Error(read.message);
  }
  return { id: '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab', peer: PEER, peerName: over.peerName ?? 'laptop', digest: allowSetDigest(read.manifest), name: parsed.manifest.name, ...(over.why === undefined ? {} : { why: over.why }), createdAt: NOW - 300, expiresAt: NOW + 3600, declined: over.declined ?? [], manifest: wire, tool: 'task 1', entries: read.manifest.entries };
}
const planOf = (v: AdminSetView, policy?: PolicyBody) => planSetEntries(v.entries, v.declined, policy, NOW, 'posix');
const lines = (v: AdminSetView, machine = 'thinkcentre'): string[] => setBlockLines({ machine, view: v, plan: planOf(v), now: NOW });

describe('setBlockLines in policy mode local (MACH-161, MACH-168)', () => {
  it('prints no admin command (refused on that machine), says it is decided there and prints the two commands that work there, with the real set id', () => {
    const v = viewOf([{ id: 'a', shell: 'sh', text: 'flow status' }]);
    const out = setBlockLines({ machine: 'thinkcentre', view: v, plan: planOf(v), now: NOW, policyMode: 'local' }).join('\n');
    expect(out).not.toContain('machine admin allow-set');
    expect(out).toContain('thinkcentre manages its own allow list (policy mode local)');
    expect(out).toContain('machine policy allow-set 0a4e28ba --entries <numbers or ids> | --all-entries');
    expect(out).toContain('machine policy deny-set 0a4e28ba [--reason <text>]');
    expect(out).toContain('on thinkcentre');
    expect(out).toContain('local passphrase');
    expect(out).toContain('flow status');
});
});

describe('setBlockLines', () => {
  it('stays within 100 columns even for a text of 512 characters and a why of 200: long values wrap, nothing is cut', () => {
    const long = `flow ${'x'.repeat(500)}`;
    const v = viewOf([{ id: 'a', shell: 'sh', text: long, why: 'w'.repeat(190) }], { why: 'y'.repeat(200) });
    const out = lines(v);
    for (const l of out) expect(l.length, l).toBeLessThanOrEqual(100);
    expect(out.join('').replace(/\s/g, '')).toContain('x'.repeat(500));
  });

  it('display strings stay data: a name or a caller name with control characters or terminal escapes is printed with ? instead', () => {
    const v = viewOf([{ id: 'a', shell: 'sh', text: 'flow status' }]);
    const hostile: AdminSetView = { ...v, name: 'bad\u001b[31mred‮', peerName: 'lap\u0007top' };
    const out = lines(hostile).join('\n');
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-￿]/);
    expect(out).toContain('bad?[31mred?');
  });

  it('every entry carries its number, the exact text (JSON-quoted), the hint and its status; a flagged hint is said as asked by the caller, not decided', () => {
    const v = viewOf([{ id: 'a', shell: 'sh', text: 'flow status', for: 'permanent' }, { id: 'b', shell: 'sh', text: 'flow show <flowId:name> --json', times: 60 }]);
    const out = lines(v).join('\n');
    expect(out).toMatch(/1\. sh  "flow status"[^\n]*permanent[^\n]*new/);
    expect(out).toMatch(/2\. sh  "flow show <flowId:name> --json"[^\n]*\[typed\][^\n]*60 calls/);
    expect(out).toMatch(/asked by the caller, not decided by you: permanent/);
    expect(out).toMatch(/asked by the caller, not decided by you: a large number of calls \(60\)/);
  });

  it('names the commands to resolve it with the first 8 characters of the id, and says that nothing is granted until a policy is signed', () => {
    const out = lines(viewOf([{ id: 'a', shell: 'sh', text: 'flow status' }])).join('\n');
    expect(out).toContain('machine admin allow-set thinkcentre 0a4e28ba --entries');
    expect(out).toContain('--all-entries');
    expect(out).toContain('--deny');
    expect(out).toMatch(/grants nothing/);
  });

  it('marks what the owner already declined and what is already allowed', () => {
    const v = viewOf([{ id: 'a', shell: 'sh', text: 'flow status' }, { id: 'b', shell: 'sh', text: 'flow list' }], { declined: [2] });
    const policy: PolicyBody = { v: 1, target: SELF, version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW, notAfter: NOW + 10_000, defaults: [{ shell: 'sh', command: 'flow status' }], peers: {} };
    const out = setBlockLines({ machine: 'thinkcentre', view: v, plan: planOf(v, policy), now: NOW }).join('\n');
    // An entry already allowed is not a request: not listed, one line says how many (the numbers stay the original ones).
    expect(out).not.toMatch(/1\. sh/);
    expect(out).toContain('1 of 2 entries already allowed, not listed');
    expect(out).toMatch(/2\.[^\n]*declined/);
  });

  it('keeps the original numbers of the entries left', () => {
    const v = viewOf([{ id: 'a', shell: 'sh', text: 'flow one' }, { id: 'b', shell: 'sh', text: 'flow two' }, { id: 'c', shell: 'sh', text: 'flow three' }]);
    const policy: PolicyBody = { v: 1, target: SELF, version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW, notAfter: NOW + 10_000, defaults: [{ shell: 'sh', command: 'flow one' }, { shell: 'sh', command: 'flow two' }], peers: {} };
    const out = setBlockLines({ machine: 'thinkcentre', view: v, plan: planOf(v, policy), now: NOW }).join('\n');
    expect(out).toMatch(/3\. sh  "flow three"/);
    expect(out).toContain('2 of 3 entries already allowed, not listed');
  });

  it('a proposed alias used only by entries already allowed says so, with the original numbers', () => {
    const v = viewOf([{ id: 'a', shell: 'sh', text: 'flow one' }]);
    const view: AdminSetView = { ...v, aliases: [{ name: 'sbx', text: '/usr/bin/sbx' }, { name: 'mix', text: '/usr/bin/mix' }] };
    const plan = [
      { index: 1, proposed: ['mix'], status: 'new' },
      { index: 5, proposed: ['sbx', 'mix'], status: 'already-allowed' },
      { index: 6, proposed: ['sbx'], status: 'already-allowed' },
    ] as unknown as SetEntryPlan[];
    const out = proposalLines(view, plan, '').join('\n');
    expect(out).toContain('(used by entries 5, 6 (already allowed))');
    expect(out).toContain('(used by entry 1 (5 already allowed))');
  });

  it('a set whose every entry is already allowed has no block', () => {
    const v = viewOf([{ id: 'a', shell: 'sh', text: 'flow one' }]);
    const policy: PolicyBody = { v: 1, target: SELF, version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: NOW, notBefore: NOW, notAfter: NOW + 10_000, defaults: [{ shell: 'sh', command: 'flow one' }], peers: {} };
    const out: string[] = [];
    const ctx = { io: { stderr: (s: string) => out.push(s) } } as unknown as CommandContext;
    expect(allowSetsLines(ctx, 'thinkcentre', policy, [v], 1, NOW)).toEqual([]);
  });

  it('shows the states of the target the same way: covered by a typed entry is already allowed, another input rule is different with the note, an expired entry is renew', () => {
    const stdin = { format: 'json', chars: ['letters', 'digits', 'space', 'punct'], max: '64k' };
    const v = viewOf([
      { id: 'a', shell: 'sh', text: 'flow show abc --json' },
      { id: 'b', shell: 'sh', text: 'flow in', stdin },
      { id: 'c', shell: 'sh', text: 'flow old' },
      { id: 'd', shell: 'sh', text: 'flow new' },
    ]);
    const policy: PolicyBody = {
      v: 3,
      target: SELF,
      version: 1,
      baseVersion: 0,
      adminKeyId: 'k',
      issuedAt: NOW,
      notBefore: NOW,
      notAfter: NOW + 10_000,
      defaults: [
        { shell: 'sh', template: 'flow show <flowId:name> --json' },
        { shell: 'sh', command: 'flow in' },
        { shell: 'sh', command: 'flow old', limits: { expiresAt: NOW - 5 } },
      ],
      peers: {},
    };
    const out = setBlockLines({ machine: 'thinkcentre', view: v, plan: planOf(v, policy), now: NOW }).join('\n');
    expect(out).not.toContain('"flow show abc --json"');
    expect(out).toContain('1 of 4 entries already allowed, not listed');
    // With a stdin rule the line wraps (the status is never cut), so the status may sit on the next line.
    expect(out).toMatch(/2\. sh[\s\S]*?\[different \(see\s+note\)\]/);
    expect(out).toContain('"flow in"');
    expect(out.replace(/\s+/g, ' ')).toMatch(/note: this text is allowed on this machine with no stdin, the manifest declares stdin: json/);
    expect(out).toMatch(/3\. sh  "flow old"[^\n]*\[renew \(expired\)\]/);
    expect(out).toMatch(/4\. sh  "flow new"[^\n]*\[new\]/);
    for (const l of out.split('\n')) expect(l.length, l).toBeLessThanOrEqual(100);
  });
});
