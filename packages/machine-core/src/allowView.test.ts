import { describe, expect, it } from 'vitest';
import { allowViewFor, authorizeInShells, predictDistribute } from './allowView.js';
import type { PolicyBody, PolicyEntry } from './policy.js';

// D-LOG-14: the view of what T allows S (a policy body of T cut down to S) and the shell loop shared by the apply of a replicated command and the pre-check.

const T = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const entry = (shell: string, command: string): PolicyEntry => ({ shell, command }) as PolicyEntry;
const body = (over: Partial<PolicyBody> = {}): PolicyBody =>
  ({ v: 5, target: T, version: 4, baseVersion: 3, adminKeyId: 'k', issuedAt: 1, notBefore: 0, notAfter: 9e9, defaults: [entry('sh', 'default-only')], peers: { [S]: [entry('sh', 'tool-exe push x')], [OTHER]: [entry('sh', 'secret-of-other')] }, aliases: [{ name: 'tool', text: 'tool-exe' }], ...over }) as PolicyBody;
const NO_USE = (): number => 0;

describe('allowViewFor', () => {
  it('keeps the list of the peer, the aliases, the deny list and the version, and nothing about other peers', () => {
    const view = allowViewFor(body({ deny: [{ shell: 'sh', command: 'rm' }] as PolicyBody['deny'] }), S);
    expect(view.defaults).toEqual([entry('sh', 'tool-exe push x')]);
    expect(view.peers).toEqual({});
    expect(view.aliases).toEqual([{ name: 'tool', text: 'tool-exe' }]);
    expect(view.deny).toHaveLength(1);
    expect(view.version).toBe(4);
    expect(view.target).toBe(T);
    expect(JSON.stringify(view)).not.toContain('secret-of-other');
  });

  it('a peer without its own list gets the default list', () => {
    expect(allowViewFor(body(), '44444444-4444-4444-8444-444444444444').defaults).toEqual([entry('sh', 'default-only')]);
  });
});

describe('authorizeInShells', () => {
  const run = (b: PolicyBody, command: string, shells: Array<'cmd' | 'ps' | 'bash' | 'sh'> = ['sh', 'bash']) => authorizeInShells(b, S, command, shells, 1000, NO_USE, 'admin', 'T', 'posix');

  it('uses the first shell that allows the command', () => {
    const r = run(body({ peers: { [S]: [entry('bash', 'tool-exe push x')] } }), '<@tool> push x');
    expect(r).toMatchObject({ allowed: true, shell: 'bash' });
  });

  it('refuses with the first refusal when no shell allows it', () => {
    const r = run(body(), 'tool-exe push other');
    expect(r).toMatchObject({ allowed: false, refusal: { reason: 'not-listed' } });
  });

  it('a block or an unknown alias ends the loop at once (it does not depend on the shell)', () => {
    expect(run(body(), '<@nope> x')).toMatchObject({ allowed: false, refusal: { reason: 'unknown-alias' } });
    const blocked = run(body({ deny: [{ shell: 'sh', command: 'tool-exe push x' }] as PolicyBody['deny'] }), 'tool-exe push x');
    expect(blocked).toMatchObject({ allowed: false, refusal: { reason: 'deny-listed' } });
  });

  it('on the view of a peer it answers like on the whole body', () => {
    const b = body();
    const direct = run(b, '<@tool> push x');
    const viaView = run(allowViewFor(b, S), '<@tool> push x');
    expect(viaView.allowed).toBe(direct.allowed);
    expect(viaView.allowed && viaView.shell).toBe(direct.allowed && direct.shell);
  });
});

describe('predictDistribute', () => {
  const A = '44444444-4444-4444-8444-444444444444';
  const B = '55555555-5555-4555-8555-555555555555';
  const C = '66666666-6666-4666-8666-666666666666';
  const machines = [
    { uuid: A, name: 'alpha' },
    { uuid: B, name: 'beta' },
    { uuid: C, name: 'gamma' },
  ];
  const view = (tList: PolicyEntry[], over: Partial<PolicyBody> = {}): PolicyBody => allowViewFor(body({ peers: { [S]: tList }, ...over }), S);

  it('splits the machines into refused (with the exact fix) and unknown (no view held); allowed ones are not listed', () => {
    const r = predictDistribute(machines, { [A]: view([entry('sh', 'tool-exe push x')]), [B]: view([entry('sh', 'other')]) }, '<@tool> push x', S, ['sh', 'bash'], 1000);
    expect(r.unknown).toEqual(['gamma']);
    expect(r.refused).toHaveLength(1);
    expect(r.refused[0]).toMatchObject({ name: 'beta', fix: 'machine admin allow beta --shell sh -- <@tool> push x' });
    expect(r.refused[0]?.cause).toContain('<@tool> push x');
  });

  it('an alias that the target does not define is refused with its own fix, not an allow command', () => {
    const r = predictDistribute([machines[0] as (typeof machines)[number]], { [A]: view([], { aliases: [] }) }, '<@tool> push x', S, ['sh'], 1000);
    expect(r.refused[0]?.fix).toBeUndefined();
    expect(r.refused[0]?.cause).toContain('machine admin cmd-alias set alpha tool');
  });

  it('nothing to say when every machine allows it', () => {
    expect(predictDistribute([machines[0] as (typeof machines)[number]], { [A]: view([entry('sh', 'tool-exe push x')]) }, '<@tool> push x', S, ['sh'], 1000)).toEqual({ refused: [], unknown: [] });
  });

  it('the shell is the one of the target: its own list decides, whatever the shell of the caller', () => {
    const own = [entry('sh', 'tool-exe push x')];
    // the caller only knows cmd: the target allows the command with sh, so it is accepted
    expect(predictDistribute([machines[0] as (typeof machines)[number]], { [A]: view(own) }, '<@tool> push x', S, ['cmd', 'sh'], 1000)).toEqual({ refused: [], unknown: [] });
    // refused: the fix names the shell the target uses, not the first of the caller
    const r = predictDistribute([machines[0] as (typeof machines)[number]], { [A]: view([entry('sh', 'other')]) }, '<@tool> push x', S, ['cmd', 'sh'], 1000);
    expect(r.refused[0]?.fix).toBe('machine admin allow alpha --shell sh -- <@tool> push x');
  });

  it.each([
    ['listed nowhere', entry('sh', 'other')],
    ['listed as a command, not for the actor', entry('sh', 'tool-exe push x')],
  ])('a message to an actor (%s): the cause and the fix name batch-allow, never a single entry', (_label, listed) => {
    const r = predictDistribute([machines[0] as (typeof machines)[number]], { [A]: view([listed]) }, '<@tool> push x', S, ['sh'], 1000, 'task');
    expect(r.refused[0]?.fix).toBe("machine batch-allow alpha --manifest <the tool's manifest>");
    expect(r.refused[0]?.cause).toContain("machine batch-allow alpha --manifest <the tool's manifest>");
    // MACH-346: which list the machine was judged on
    expect(r.refused[0]?.checked).toEqual({ version: 4, issuedAt: 1 });
    expect(JSON.stringify(r)).not.toMatch(/exact string|admin allow/);
  });
});
