import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The admin key chip is in the breadcrumb row of every page of the module, next to the page name (never instead of it): the page header is drawn in the
// slot of the shell (placement: trail) and one machine:AdminKeyChip is written right after it, so the chip comes after the name in the same slot.

const PAGES = ['machines', 'candidacies', 'requests', 'allowed', 'activity'] as const;
const read = (name: string): string => readFileSync(fileURLToPath(new URL(`../dsl-views/${name}.yaml`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

describe.each(PAGES)('the %s page', (page) => {
  const yaml = read(page);

  it('draws its header in the breadcrumb row (placement: trail), so the page name stays in the row', () => {
    expect(yaml).toMatch(/- \$type: PageHeader\n(?:\s+(?:#.*|\w+:.*)\n)*?\s+placement: trail\n/);
  });

  it('writes the key chip once, right after the page header', () => {
    expect(yaml.match(/\$type: machine:AdminKeyChip/g)).toHaveLength(1);
    const header = yaml.indexOf('- $type: PageHeader');
    const chip = yaml.indexOf('- $type: machine:AdminKeyChip');
    expect(header).toBeGreaterThan(-1);
    expect(chip).toBeGreaterThan(header);
    // Nothing but the header (its own lines and comments) between the two.
    // (the Requests page also writes its InfoTip there, beside the title.)
    expect(yaml.slice(header, chip)).not.toMatch(/\n  - \$type: (?!PageHeader|machine:PageInfoTip)/);
  });
});

// The Requests page has no sentence: its purpose is an InfoTip beside the title (word budget, #318), tested below.
describe.each(['machines', 'candidacies', 'allowed', 'activity'] as const)('the sentence of the %s page', (page) => {
  const yaml = read(page);

  // In the breadcrumb row the page name shares its line with the chip: a subtitle there cut the name ("Machin...") on a 1280 px window.
  it('is a muted Text (in a block, Text is inline) below the row, not the subtitle of the header, so the page name is never cut', () => {
    const header = yaml.slice(yaml.indexOf('- $type: PageHeader'), yaml.indexOf('- $type: machine:AdminKeyChip'));
    expect(header).not.toMatch(/subtitle:/);
    expect(yaml).toMatch(/- \$type: machine:AdminKeyChip\n(?:\s+#.*\n)*\s+- \$type: VerticalStack\n\s+items:\n\s+- \$type: Text\n\s+text: .+\n\s+tone: muted\n/);
  });
});

describe('the requests page has no intro paragraph, a short InfoTip beside the title instead', () => {
  const yaml = read('requests');
  it('writes machine:PageInfoTip once, between the header and the chip, with a text of 12 words at most', () => {
    expect(yaml.match(/\$type: machine:PageInfoTip/g)).toHaveLength(1);
    expect(yaml.indexOf('machine:PageInfoTip')).toBeGreaterThan(yaml.indexOf('- $type: PageHeader'));
    expect(yaml.indexOf('machine:PageInfoTip')).toBeLessThan(yaml.indexOf('machine:AdminKeyChip'));
    const text = /machine:PageInfoTip\n(?:\s+.*\n)*?\s+text: (.+)\n/.exec(yaml)?.[1] ?? '';
    expect(text.split(/\s+/).length).toBeGreaterThan(0);
    expect(text.split(/\s+/).length).toBeLessThanOrEqual(12);
  });
  it('has no paragraph under the title', () => {
    expect(yaml).not.toContain('Commands that peers asked to run');
    expect(yaml).not.toMatch(/- \$type: VerticalStack\n\s+items:\n\s+- \$type: Text\n/);
  });
});

// The pages that sign say where the signer extension stands, once (badge, switch, install steps): the permanent answer to "how do I install it".
describe.each(['machines', 'candidacies', 'requests', 'allowed'] as const)('the %s page', (page) => {
  it('writes machine:ExtensionStatus once, after the chip', () => {
    const yaml = read(page);
    expect(yaml.match(/\$type: machine:ExtensionStatus/g)).toHaveLength(1);
    expect(yaml.indexOf('machine:ExtensionStatus')).toBeGreaterThan(yaml.indexOf('machine:AdminKeyChip'));
  });
});

describe('the components do not draw a second chip', () => {
  const lib = (file: string): string => readFileSync(fileURLToPath(new URL(`../../../dsl-lib-machine/src/components/${file}`, import.meta.url)), 'utf8');
  it.each(['AllowedList.tsx', 'RequestsOverview.tsx'])('%s has no chip of its own', (file) => {
    expect(lib(file)).not.toContain('variant="chip"');
  });
});
