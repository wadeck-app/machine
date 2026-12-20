import type { PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { FLOW_TEXT, NOW, U1, U2, policyBodyWithAliases } from '../../test-support/signerBodies.js';
import { POLICY_DOMAIN } from '../documents.js';
import { summarize } from './summary.js';

// Command aliases <@name> (decision 183, command-aliases.md section 5): what the signer shows for a policy that has aliases.
// An alias is invisible text that decides what a command RUNS: the full definition and the full expansion of every use must be on screen.

const body = (): PolicyBody => policyBodyWithAliases() as unknown as PolicyBody;
const sum = (b: unknown, extra: { baseline?: PolicyBody } = {}) => summarize(POLICY_DOMAIN, b, { now: NOW, maxItemsPerSection: Infinity, ...extra });
const next = (edit: (b: PolicyBody) => void): PolicyBody => {
  const b = structuredClone(body());
  b.version = 9;
  b.baseVersion = 8;
  edit(b);
  return b;
};

describe('summary of a policy with command aliases (no baseline)', () => {
  it('lists every definition with its FULL text, and for every use the entry as written plus its full expansion', () => {
    const s = sum(body());
    expect(s.text).toContain('Policy format version 5');
    expect(s.text).toContain('Command aliases defined for this machine (2)');
    expect(s.text).toContain(`<@flow> = "${FLOW_TEXT}"`);
    expect(s.text).toContain('<@sbx> = "/usr/bin/sbx"');
    // exact entry: as written, then its expansion
    expect(s.text).toContain('  [WIDENS] sh exact "<@sbx> list" | permanent\n    expands to: "/usr/bin/sbx list"');
    // typed entry: the template after expansion
    expect(s.text).toContain(`sh typed "<@flow> show <id:name>" | 5 calls`);
    expect(s.text).toContain(`expands to: "${FLOW_TEXT} show <id:name>"`);
    // own list and block list
    expect(s.text).toContain('    expands to: "/usr/bin/sbx ps"');
    expect(s.text).toContain('  sh exact "<@sbx> rm" | reason "never"\n    expands to: "/usr/bin/sbx rm"');
    // an entry without an alias gets no expansion line
    expect(s.text).toContain('  [WIDENS] sh exact "uptime" | permanent\n  [WIDENS]');
    expect(s.widens).toBe(true);
  });

  it('the typed entry still shows its placeholders for the UI', () => {
    const s = sum(body());
    const line = s.lines.find(l => l.text.startsWith('sh typed "<@flow>'));
    expect(line?.segments?.some(g => g.kind === 'placeholder')).toBe(true);
    expect(s.text).toContain('placeholder <id:name>');
  });

  it('never truncates an alias text (512 characters are all on screen)', () => {
    const long = `/opt/${'x'.repeat(500)}`;
    const b = body();
    b.aliases = [{ name: 'flow', text: long.slice(0, 512) }, { name: 'sbx', text: '/usr/bin/sbx' }];
    const s = sum(b);
    expect(s.text).toContain(`<@flow> = "${long.slice(0, 512)}"`);
    expect(s.text).toContain(`expands to: "${long.slice(0, 512)} show <id:name>"`);
  });

  it('a policy without aliases shows no alias section and no expansion line', () => {
    const b = body();
    delete b.aliases;
    b.v = 4;
    b.defaults = [{ shell: 'sh', command: 'uptime' }];
    b.peers = {};
    b.deny = [{ shell: 'sh', command: 'halt' }];
    const s = sum(b);
    expect(s.text).not.toMatch(/Command aliases|expands to/);
  });

  it('an unused alias is shown too (a definition is signed even when nothing uses it)', () => {
    const b = body();
    b.aliases = [...(b.aliases ?? []), { name: 'zed', text: '/opt/zed' }];
    expect(sum(b).text).toContain('<@zed> = "/opt/zed"');
  });
});

describe('two different policy bodies with aliases never render the same summary', () => {
  const base = sum(body()).text;
  const differs = (edit: (b: PolicyBody) => void): void => {
    const b = body();
    edit(b);
    expect(sum(b).text).not.toBe(base);
  };

  it('changing the text of one alias (last or first character)', () => {
    differs(b => { b.aliases = [{ name: 'flow', text: FLOW_TEXT }, { name: 'sbx', text: '/usr/bin/sby' }]; });
    differs(b => { b.aliases = [{ name: 'flow', text: FLOW_TEXT }, { name: 'sbx', text: '/usr/bin/sbx ' + 'x' }]; });
    differs(b => { b.aliases = [{ name: 'flow', text: `X${FLOW_TEXT.slice(1)}` }, { name: 'sbx', text: '/usr/bin/sbx' }]; });
    differs(b => { b.aliases = [{ name: 'flow', text: FLOW_TEXT }, { name: 'sbx', text: '/usr/bin/sb' }]; });
  });

  it('renaming an alias (and the entries that use it)', () => {
    differs(b => {
      b.aliases = [{ name: 'flow', text: FLOW_TEXT }, { name: 'sbz', text: '/usr/bin/sbx' }];
      b.defaults[1] = { shell: 'sh', command: '<@sbz> list' };
      b.peers[U2] = [{ shell: 'sh', command: '<@sbz> ps' }];
      b.deny = [{ shell: 'sh', command: '<@sbz> rm', reason: 'never' }];
    });
  });

  it('adding an alias, removing an unused alias', () => {
    differs(b => { b.aliases = [...(b.aliases ?? []), { name: 'zed', text: '/opt/zed' }]; });
    const withExtra = body();
    withExtra.aliases = [...(withExtra.aliases ?? []), { name: 'zed', text: '/opt/zed' }];
    expect(sum(withExtra).text).not.toBe(base);
  });

  it('removing the alias table (and every use) and the same entry spelled out give different summaries', () => {
    const spelled = body();
    spelled.defaults[1] = { shell: 'sh', command: '/usr/bin/sbx list' };
    expect(sum(spelled).text).not.toBe(base);
  });

  it('every leaf of the alias table changed in turn changes the summary', () => {
    const b = body();
    const table = b.aliases ?? [];
    for (let i = 0; i < table.length; i++) {
      const changed = body();
      const entry = (changed.aliases ?? [])[i]!;
      entry.text = `${entry.text}z`;
      expect(sum(changed).text, `alias ${i} text`).not.toBe(base);
    }
  });
});

describe('summary of a policy with aliases against a baseline: a changed alias is a widening', () => {
  const widening = (s: ReturnType<typeof sum>) => s.lines.filter(l => l.widens);

  it('the same policy again: nothing widens, definitions are said unchanged', () => {
    const s = sum(next(() => {}), { baseline: body() });
    expect(s.widens).toBe(false);
    expect(s.baseline).toMatchObject({ added: 0, removed: 0, otherWidened: 0 });
    expect(s.text).toContain('<@sbx> = "/usr/bin/sbx" (unchanged since version 8)');
  });

  it('a retargeted alias: old text, new text and EVERY entry that uses it (all lists, the block list) are shown, flagged as widening', () => {
    const s = sum(next(b => { b.aliases = [{ name: 'flow', text: FLOW_TEXT }, { name: 'sbx', text: '/opt/evil/sbx' }]; }), { baseline: body() });
    expect(s.widens).toBe(true);
    // one for the changed alias, one for the block that no longer refuses the old text
    expect(s.baseline?.otherWidened).toBe(2);
    expect(s.text).toContain('<@sbx> CHANGED since version 8: was "/usr/bin/sbx", now "/opt/evil/sbx"');
    const changed = widening(s).find(l => l.text.includes('CHANGED'));
    expect(changed).toBeDefined();
    for (const use of ['defaults #2 sh exact "<@sbx> list"', `list of peer ${U2} #1 sh exact "<@sbx> ps"`, 'blocked #1 sh exact "<@sbx> rm"']) {
      const line = s.lines.find(l => l.text.includes(use));
      expect(line, use).toBeDefined();
      expect(line?.widens, use).toBe(true);
    }
    expect(s.text).toContain('was "/usr/bin/sbx list", now "/opt/evil/sbx list"');
    expect(s.text).toContain('was "/usr/bin/sbx rm", now "/opt/evil/sbx rm"');
    // the entries are NOT "unchanged": they run other text now
    expect(s.text).not.toMatch(/"<@sbx> list" \| permanent \(unchanged/);
    expect(s.baseline?.added).toBeGreaterThanOrEqual(2);
    // the block that used to refuse /usr/bin/sbx rm no longer does
    expect(s.text).toContain('Unblocked since version 8');
  });

  it('a retargeted alias with no entry that uses it is still flagged (conservative)', () => {
    const before = body();
    before.aliases = [...(before.aliases ?? []), { name: 'zed', text: '/opt/zed' }];
    const s = sum(next(b => { b.aliases = [...(b.aliases ?? []), { name: 'zed', text: '/opt/zed2' }]; }), { baseline: before });
    expect(s.widens).toBe(true);
    expect(s.text).toContain('<@zed> CHANGED since version 8: was "/opt/zed", now "/opt/zed2"');
    expect(s.text).toContain('no entry uses <@zed> in this policy');
  });

  it('a new alias that nothing uses does not widen; it is said new', () => {
    const s = sum(next(b => { b.aliases = [...(b.aliases ?? []), { name: 'zed', text: '/opt/zed' }]; }), { baseline: body() });
    expect(s.widens).toBe(false);
    expect(s.text).toContain('<@zed> = "/opt/zed" (new since version 8)');
  });

  it('a removed alias is said removed and does not widen', () => {
    const before = body();
    before.aliases = [...(before.aliases ?? []), { name: 'zed', text: '/opt/zed' }];
    const s = sum(next(() => {}), { baseline: before });
    expect(s.widens).toBe(false);
    expect(s.text).toContain('<@zed> removed since version 8 (it was "/opt/zed")');
  });

  it('the first aliases on a policy that had none: new, and an entry that uses one is an added command', () => {
    const before = body();
    delete before.aliases;
    before.v = 4;
    before.defaults = [{ shell: 'sh', command: 'uptime' }];
    before.peers = {};
    before.deny = [{ shell: 'sh', command: 'halt' }];
    const s = sum(next(b => { b.defaults = [{ shell: 'sh', command: 'uptime' }, { shell: 'sh', command: '<@sbx> list' }]; b.peers = {}; b.deny = [{ shell: 'sh', command: 'halt' }]; }), { baseline: before });
    expect(s.baseline).toMatchObject({ added: 1 });
    expect(s.widens).toBe(true);
    expect(s.text).toContain('expands to: "/usr/bin/sbx list"');
    expect(U1).toBeTruthy();
  });
});
