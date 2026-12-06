import { allowSetDigest, manifestOfWire, manifestToWire, parseManifest, planSetEntries, type AdminSetView, type PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { setBlockLines } from './allowSetBlock.js';

// The ALLOW SETS block of `machine requests <machine>` (allow-set-request.md): one block per set, each entry as it would be signed, 100 columns of printable ASCII.

const NOW = 1_800_000_000;
const SELF = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER = '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab';

function viewOf(entries: unknown[], over: { name?: string; why?: string; peerName?: string; declined?: number[] } = {}): AdminSetView {
  const parsed = parseManifest(JSON.stringify({ v: 1, name: over.name ?? 'task remote', tool: 'task 1', entries }), 'sh');
  if (!parsed.ok) throw new Error(parsed.errors.map((e) => e.message).join('|'));
  const wire = manifestToWire(parsed.manifest);
  const read = manifestOfWire(wire);
  if (!read.ok) throw new Error(read.message);
  return { id: '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab', peer: PEER, peerName: over.peerName ?? 'laptop', digest: allowSetDigest(read.manifest), name: parsed.manifest.name, ...(over.why === undefined ? {} : { why: over.why }), createdAt: NOW - 300, expiresAt: NOW + 3600, declined: over.declined ?? [], manifest: wire, tool: 'task 1', entries: read.manifest.entries };
}
const planOf = (v: AdminSetView, policy?: PolicyBody) => planSetEntries(v.entries, v.declined, policy, NOW, 'posix');
const lines = (v: AdminSetView, machine = 'thinkcentre'): string[] => setBlockLines({ machine, view: v, plan: planOf(v), now: NOW });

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
    expect(out).toMatch(/1\.[^\n]*already allowed/);
    expect(out).toMatch(/2\.[^\n]*declined/);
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
    expect(out).toMatch(/1\. sh  "flow show abc --json"[^\n]*\[already allowed\]/);
    // With a stdin rule the line wraps (the status is never cut), so the status may sit on the next line.
    expect(out).toMatch(/2\. sh[\s\S]*?\[different \(see\s+note\)\]/);
    expect(out).toContain('"flow in"');
    expect(out.replace(/\s+/g, ' ')).toMatch(/note: this text is allowed on this machine with no stdin, the manifest declares stdin: json/);
    expect(out).toMatch(/3\. sh  "flow old"[^\n]*\[renew \(expired\)\]/);
    expect(out).toMatch(/4\. sh  "flow new"[^\n]*\[new\]/);
    for (const l of out.split('\n')) expect(l.length, l).toBeLessThanOrEqual(100);
  });
});
