import type { PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { FLOW_TEXT, NOW, policyBodyWithAliases } from '../../test-support/signerBodies.js';
import { POLICY_DOMAIN } from '../documents.js';
import { summarize } from './summary.js';

// #388: a body that ADDS alias definitions together with the entries that use them (one signature from the Requests page). The signer must show every added definition
// in full and the entries that use it, so that the person reads the text and the entries together before the click.

const sum = (b: unknown, baseline?: PolicyBody) => summarize(POLICY_DOMAIN, b, { now: NOW, maxItemsPerSection: Infinity, ...(baseline === undefined ? {} : { baseline }) });
const before = (): PolicyBody => {
  const b = structuredClone(policyBodyWithAliases() as unknown as PolicyBody);
  delete b.aliases;
  b.v = 4;
  b.defaults = [{ shell: 'sh', command: 'uptime' }];
  b.peers = {};
  b.deny = [{ shell: 'sh', command: 'halt' }];
  return b;
};
const after = (edit: (b: PolicyBody) => void): PolicyBody => {
  const b = structuredClone(before());
  b.v = 5;
  b.version = b.version + 1;
  b.baseVersion = b.version - 1;
  edit(b);
  return b;
};

describe('summary of a body that adds definitions with the entries that use them', () => {
  const added = (): PolicyBody =>
    after((b) => {
      b.aliases = [{ name: 'flow', text: FLOW_TEXT }, { name: 'sbx', text: '/usr/bin/sbx' }];
      b.defaults = [{ shell: 'sh', command: 'uptime' }, { shell: 'sh', command: '<@flow> status' }, { shell: 'sh', template: '<@flow> show <id:name>' }, { shell: 'sh', command: '<@sbx> list' }];
    });

  it('shows each added definition in FULL, flagged new, with every entry that uses it and that entry\'s expansion', () => {
    const s = sum(added(), before());
    expect(s.text).toContain(`<@flow> = "${FLOW_TEXT}" (new since version`);
    expect(s.text).toContain('<@sbx> = "/usr/bin/sbx" (new since version');
    expect(s.text).toMatch(/used by defaults #2 sh exact "<@flow> status"/);
    expect(s.text).toMatch(/used by defaults #3 sh typed "<@flow> show <id:name>"/);
    expect(s.text).toMatch(/used by defaults #4 sh exact "<@sbx> list"/);
    expect(s.text).toContain(`expands to: "${FLOW_TEXT} status"`);
    expect(s.widens).toBe(true);
    expect(s.baseline).toMatchObject({ added: 3, otherWidened: 0 });
  });

  it('an added definition that no entry uses says so (it allows nothing by itself)', () => {
    const s = sum(after((b) => { b.aliases = [{ name: 'zed', text: '/opt/zed' }]; }), before());
    expect(s.text).toContain('<@zed> = "/opt/zed" (new since version');
    expect(s.text).toContain('no entry uses <@zed> in this policy');
    expect(s.widens).toBe(false);
  });

  it('without a baseline the definitions and the uses are still shown', () => {
    const s = sum(added());
    expect(s.text).toContain(`<@flow> = "${FLOW_TEXT}"`);
    expect(s.text).toContain(`expands to: "${FLOW_TEXT} status"`);
  });

  it('two bodies that differ only by the text of an ADDED definition never render the same summary', () => {
    const other = added();
    other.aliases = [{ name: 'flow', text: `${FLOW_TEXT}x` }, { name: 'sbx', text: '/usr/bin/sbx' }];
    expect(sum(other, before()).text).not.toBe(sum(added(), before()).text);
  });
});
