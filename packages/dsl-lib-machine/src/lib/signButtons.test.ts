import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// One pattern for every button that signs and acts (UX review 6, 4): "Sign and <verb>". The verb-first forms ("Allow and sign", "Approve and sign", "Revoke and sign",
// "Delete and sign", "Change lifetime and sign") are gone. Tests read the files: CRLF is stripped (Windows checks them out with it).

const components = join(__dirname, '..', 'components');
const read = (name: string): string => readFileSync(join(components, name), 'utf8').replace(/\r\n/g, '\n');
const sources = readdirSync(components).filter((n) => /\.tsx$/.test(n) && !/\.test\.tsx$/.test(n));

describe('the buttons that sign say "Sign and <verb>"', () => {
  it('no component keeps a verb-first "<verb> and sign" label', () => {
    for (const name of sources) {
      expect(read(name), name).not.toMatch(/['"`](Allow|Approve|Revoke|Delete|Rename|Change lifetime|Add|Remove|Load) and sign['"`]/);
    }
  });

  it('every confirmLabel of the sign dialogs follows the pattern', () => {
    const labels: string[] = [];
    for (const name of sources) {
      for (const m of read(name).matchAll(/confirmLabel=(?:"([^"]+)"|\{([^}]+)\})/g)) {
        // A ternary holds the labels in quotes next to the strings it compares (`action === 'set'`): a label starts with a capital.
        for (const l of (m[2] ?? '').matchAll(/'([A-Z][^']*)'/g)) labels.push(l[1] ?? '');
        if (m[1] !== undefined) {
          labels.push(m[1]);
        }
      }
    }
    const shown = labels.filter((l) => l !== '');
    expect(shown.length).toBeGreaterThanOrEqual(8);
    // The one exception: the aliases form says "Save alias" (UX review 7: the verb is the alias being saved, the passphrase is in the same form).
    for (const l of shown) expect(l).toMatch(/^(Sign and [a-z]|Save alias$)/);
  });

  it('the inline Allow form uses the same label', () => {
    expect(read('InlineAllowForm.tsx')).toContain("'Sign and allow'");
  });
});
