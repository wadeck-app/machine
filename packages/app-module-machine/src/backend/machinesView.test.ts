import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The view of the Machines page. What the daemon list cannot show (presence, addresses) is a discreet help line under the title, not a notice with the weight of
// the facts of the page (UX review).
// Windows checks the file out with CRLF line endings (CI run 46144128934 failed there): the patterns below match LF.
const yaml = readFileSync(fileURLToPath(new URL('../dsl-views/machines.yaml', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
// The sentence of the page: the muted Text, in a VerticalStack (Text is inline), after the key chip (it was the page sentence of the header, which cut the page name in the breadcrumb row).
const SENTENCE = /\$type: machine:AdminKeyChip\n(?:\s+#.*\n)*\s+- \$type: VerticalStack\n\s+items:\n\s+- \$type: Text\n\s+text:\s*(.*)$/m;

describe('machines view', () => {
  it('the presence note is a muted small Text, not a Card', () => {
    const at = yaml.indexOf('text: $sources.machines.presenceNote');
    const block = yaml.slice(yaml.lastIndexOf('- $type: Text', at), at + 80);
    expect(block).toContain('text: $sources.machines.presenceNote');
    expect(block).toContain('tone: muted');
    expect(block).toContain('size: sm');
    expect(yaml).not.toMatch(/\$if: \$sources\.machines\.presenceNote\n\s+padding/);
  });

  it('the note holds no markup (Text is plain): the command is named in words', () => {
    const src = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
    expect(/presenceNote: '([^']*)'/.exec(src)?.[1] ?? '').not.toContain('`');
  });
});

describe('machines view: what the page says (UX review)', () => {
  it('the page sentence is ONE sentence, and the daemon is not named in the page texts', () => {
    const subtitle = SENTENCE.exec(yaml)?.[1] ?? '';
    expect(subtitle).not.toBe('');
    expect(subtitle).not.toMatch(/\.\s+\S/);
    expect(subtitle).not.toMatch(/daemon/i);
    expect(subtitle.length).toBeLessThanOrEqual(120);
  });

  it('the next step of a machine alone on the network is a Card of Markdown (the command is code)', () => {
    expect(yaml).toMatch(/\$if: \$sources\.machines\.nextStep\n\s+padding: sm\n\s+items:\n\s+- \$type: Markdown\n\s+text: \$sources\.machines\.nextStep/);
  });

  it('the help line does not name the daemon', () => {
    const src = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
    expect(/presenceNote: '([^']*)'/.exec(src)?.[1] ?? '').not.toMatch(/daemon/);
  });
});

describe('machines view: Rename and Aliases (UX review 5)', () => {
  it('the page sentence says that Revoke, Rename and Aliases all sign on this page, in one short sentence', () => {
    const subtitle = SENTENCE.exec(yaml)?.[1] ?? '';
    expect(subtitle).toMatch(/Revoke/);
    expect(subtitle).toMatch(/Rename/);
    expect(subtitle).toMatch(/Aliases/);
    expect(subtitle).toMatch(/sign/);
    expect(subtitle).toMatch(/admin passphrase/);
  });

  it('no static line says that this machine row has no Rename: every machine is renameable, this one included (decision 120)', () => {
    expect(yaml).not.toMatch(/no Rename/);
    expect(yaml).not.toMatch(/enroll it again under another name/);
  });
});

describe('machines view: the presence note', () => {
  it('is one muted small Text shown only when the daemon sends one', () => {
    const at = yaml.indexOf('text: $sources.machines.presenceNote');
    const start = yaml.lastIndexOf('- $type: Text', at);
    const block = yaml.slice(start, at + 'text: $sources.machines.presenceNote'.length + 60);
    expect(block).toContain('$if: $sources.machines.presenceNote');
    expect(block).toContain('tone: muted');
    expect(block).toContain('size: sm');
  });
});

describe('machines view: where a machine is added', () => {
  it('a muted line under the page sentence says the acceptance window is on the Candidacies page, in 12 words at most', () => {
    const line = /text: (To add a machine[^\n]*)\n\s+tone: muted\n\s+size: sm/.exec(yaml)?.[1] ?? '';
    expect(line).toMatch(/acceptance window/);
    expect(line).toMatch(/Candidacies/);
    expect(line.replace(/\.$/, '').split(/\s+/).length).toBeLessThanOrEqual(12);
  });
});
