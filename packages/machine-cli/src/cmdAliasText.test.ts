import { nextCommandAliasBody, type CommandAlias, type CommandAliasEdit, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { aliasApprovalLines, aliasChangeLines, aliasChecks, aliasInUseMessage, aliasListLines, useWhere } from './cmdAliasText.js';

// Command aliases (command-aliases.md section 5): what the person reads BEFORE the passphrase when a definition changes. The full text, never cut.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const ctx = { target: TARGET, adminKeyId: 'a'.repeat(32), now: NOW, machineName: 'box' };
const FLOW = '/home/me/.nvm/versions/node/v24.22.2/bin/node /home/me/.nvm/versions/node/v24.22.2/bin/flow';
const ALIASES: CommandAlias[] = [{ name: 'flow', text: FLOW }, { name: 'sbx', text: '/usr/bin/sbx' }];
const nameOf = (uuid: string): string => (uuid === PEER ? 'laptop' : uuid);
const current = (over: Partial<PolicyBody> = {}): PolicyBody => ({
  v: 5, target: TARGET, version: 4, baseVersion: 3, adminKeyId: 'a'.repeat(32), issuedAt: NOW, notBefore: NOW, notAfter: NOW + 100,
  defaults: [{ shell: 'sh', command: '<@sbx> list' } as PolicyEntry, { shell: 'sh', template: '<@flow> show <id:name>' } as PolicyEntry],
  peers: { [PEER]: [{ shell: 'sh', command: '<@sbx> ps' } as PolicyEntry] },
  deny: [{ shell: 'sh', command: '<@sbx> rm' }],
  aliases: ALIASES,
  ...over,
});
const changed = (edit: CommandAliasEdit): Extract<CommandAliasEdit, { changed: true }> => {
  if (!edit.changed) {
    throw new Error('expected a change');
  }
  return edit;
};

describe('aliasApprovalLines', () => {
  it('a NEW alias that nothing uses says so and that nothing is allowed by it', () => {
    const edit = changed(nextCommandAliasBody(current({ defaults: [], peers: {}, deny: undefined }), ctx, { kind: 'set', name: 'abc', text: '/usr/bin/abc' }));
    const text = aliasApprovalLines(edit, 'box', nameOf).join('\n');
    expect(text).toContain('<@abc>');
    expect(text).toContain('/usr/bin/abc');
    expect(text).toContain('no entry uses it: no command is allowed by this change');
    expect(text).toContain('widens: no');
  });

  it('a CHANGE shows the old text, the new text in full, every use (list, place, shell, kind) with its full expansion before and after, and widens: yes', () => {
    const edit = changed(nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'sbx', text: '/opt/new/sbx --flag' }));
    const text = aliasApprovalLines(edit, 'box', nameOf).join('\n');
    expect(text).toContain('old: /usr/bin/sbx');
    expect(text).toContain('new: /opt/new/sbx --flag');
    expect(text).toContain('used by 3 entries');
    expect(text).toContain('default list #1');
    expect(text).toContain('own list of laptop #1');
    expect(text).toContain('deny list #1');
    expect(text).toContain('"<@sbx> list"');
    expect(text).toContain('was: /usr/bin/sbx list');
    expect(text).toContain('now: /opt/new/sbx --flag list');
    expect(text).toContain('was: /usr/bin/sbx rm');
    expect(text).toContain('widens: yes');
    // the typed entry that uses ANOTHER alias is not listed
    expect(text).not.toContain('<@flow> show');
  });

  it('never cuts a long text (a 512 character alias is shown whole)', () => {
    const long = `/x/${'a'.repeat(500)}`;
    const edit = changed(nextCommandAliasBody(current({ defaults: [], peers: {}, deny: undefined }), ctx, { kind: 'set', name: 'long', text: long }));
    expect(aliasApprovalLines(edit, 'box', nameOf).join('\n')).toContain(long);
  });

  it('a removal says it restricts', () => {
    const edit = changed(nextCommandAliasBody(current({ defaults: [], peers: {}, deny: undefined }), ctx, { kind: 'remove', name: 'sbx' }));
    const text = aliasApprovalLines(edit, 'box', nameOf).join('\n');
    expect(text).toContain('removes <@sbx>');
    expect(text).toContain('widens: no');
  });
});

describe('aliasInUseMessage', () => {
  it('names every entry and the exact remove command, per list, then the fix', () => {
    const edit = nextCommandAliasBody(current(), ctx, { kind: 'remove', name: 'sbx' });
    if (edit.changed || edit.reason !== 'in-use') {
      throw new Error('expected in-use');
    }
    const text = aliasInUseMessage('sbx', edit.uses, 'box', 'machine admin', nameOf);
    expect(text).toContain('<@sbx> is used by 3 entries');
    expect(text).toContain('machine admin allow box --remove --index 1');
    expect(text).toContain('machine admin allow box --peer laptop --remove --index 1');
    expect(text).toContain('machine admin block box --remove --index 1');
    expect(text).toContain('Nothing was signed');
  });
});

describe('aliasListLines', () => {
  it('shows the definitions in full with their use count', () => {
    const text = aliasListLines([{ name: 'flow', text: FLOW, uses: 2 }, { name: 'sbx', text: '/usr/bin/sbx', uses: 0 }], '  ').join('\n');
    expect(text).toContain(`<@flow> = ${FLOW}  (used by 2 entries)`);
    expect(text).toContain('<@sbx> = /usr/bin/sbx  (not used)');
  });
  it('prints the warning of an alias whose program can never match, under it', () => {
    const lines = aliasListLines([{ name: 'q', text: 'C:/PROGRA~1/nodejs/node.exe', uses: 0, warning: 'the program is bad' }], '  ');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('    [warn] <@q>: the program is bad');
  });
  it('says there is none', () => {
    expect(aliasListLines([], '  ')).toEqual(['  (no command alias)']);
  });
});

describe('aliasChecks: the safety checks run on every typed use after the change (T-143)', () => {
  it('refuses a change that gives a path placeholder an unlisted program', () => {
    const body = current({ defaults: [{ shell: 'sh', template: '<@sbx> logs /home/me/logs/<d:date>.log' } as PolicyEntry], peers: {}, deny: undefined });
    const edit = changed(nextCommandAliasBody(body, ctx, { kind: 'set', name: 'sbx', text: '/usr/bin/curl' }));
    const checks = aliasChecks(edit);
    expect(checks.refusals.join('\n')).toMatch(/curl.*not allowed with a path placeholder/);
    expect(checks.refusals.join('\n')).toContain('<@sbx>');
  });

  it('warns on a typed use that becomes one of the cases a type cannot make safe', () => {
    const body = current({ defaults: [{ shell: 'sh', template: '<@sbx> run <s:name>' } as PolicyEntry], peers: {}, deny: undefined });
    const edit = changed(nextCommandAliasBody(body, ctx, { kind: 'set', name: 'sbx', text: '/usr/bin/npm' }));
    expect(aliasChecks(edit).warnings.join('\n')).toContain('a type cannot make safe');
  });

  it('says nothing for a new alias, or a change nothing typed uses', () => {
    const edit = changed(nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'sbx', text: '/usr/bin/sbx2' }));
    expect(aliasChecks(edit)).toEqual({ refusals: [], warnings: [] });
  });
});

describe('useWhere', () => {
  it('names the list in words', () => {
    expect(useWhere({ list: 'defaults', index: 2 }, nameOf)).toBe('default list #2');
    expect(useWhere({ list: PEER, index: 1 }, nameOf)).toBe('own list of laptop #1');
    expect(useWhere({ list: 'deny', index: 3 }, nameOf)).toBe('deny list #3');
  });
});

describe('aliasChangeLines (the review of `admin cmd-alias`: one line when nothing can widen)', () => {
  it('a NEW alias is one line with its full text', () => {
    const edit = changed(nextCommandAliasBody(current({ defaults: [], peers: {}, deny: undefined }), ctx, { kind: 'set', name: 'abc', text: '/usr/bin/abc' }));
    expect(aliasChangeLines(edit, 'box', nameOf)).toEqual(['+ <@abc> = /usr/bin/abc']);
  });

  it('a removal is one line with the text it had', () => {
    const edit = changed(nextCommandAliasBody(current({ defaults: [], peers: {}, deny: undefined }), ctx, { kind: 'remove', name: 'sbx' }));
    expect(aliasChangeLines(edit, 'box', nameOf)).toEqual(['- <@sbx> (was: /usr/bin/sbx)']);
  });

  it('a CHANGED alias keeps the whole review (old, new, every entry that uses it): that is the silent-widening case', () => {
    const edit = changed(nextCommandAliasBody(current(), ctx, { kind: 'set', name: 'sbx', text: '/usr/bin/other' }));
    expect(aliasChangeLines(edit, 'box', nameOf)).toEqual(aliasApprovalLines(edit, 'box', nameOf));
  });
});
