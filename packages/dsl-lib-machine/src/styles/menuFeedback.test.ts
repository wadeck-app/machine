// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// The standard ContextMenu of dsl-ui writes the hover/focus feedback of its items as Tailwind classes. Since CLI 430 the shell imports dsl-ui's own stylesheet and this
// library no longer scans dsl-ui: a class missing from `@wadeck-app/dsl-ui/styles.css` leaves the item reacting to nothing (this happened with `surface-subtle`, 2026-12-06).
// The classes are read from the INSTALLED ContextMenu, so a future rename is caught here.

describe('the dsl-ui stylesheet has a rule for every hover/focus class of the installed ContextMenu', () => {
  it('has .hover:... and .focus:... for each hover:/focus: background class of dsl-ui ContextMenu', () => {
    const require = createRequire(import.meta.url);
    const uiRoot = path.dirname(require.resolve('@wadeck-app/dsl-ui/package.json'));
    const source = path.join(uiRoot, 'dist', 'components', 'overlay', 'ContextMenu.js');
    if (!fs.existsSync(source)) {
      throw new Error(`${source} does not exist: dsl-ui moved its ContextMenu, update this test to read the new file.`);
    }
    const classes = [...new Set(fs.readFileSync(source, 'utf8').match(/(?:hover|focus):bg-[a-z-]+(?:\/\d+)?/g) ?? [])];
    if (classes.length === 0) {
      throw new Error(`${source} has no hover:bg-* / focus:bg-* class any more: update this test to the new way the items give feedback.`);
    }
    const stylesPath = path.join(uiRoot, 'dist', 'styles.css');
    if (!fs.existsSync(stylesPath)) {
      throw new Error(`${stylesPath} does not exist: dsl-ui no longer ships its stylesheet there, update this test (and check how the shell loads it).`);
    }
    const css = fs.readFileSync(stylesPath, 'utf8');
    for (const cls of classes) {
      const [variant, utility] = cls.split(':');
      // Tailwind escapes the slash of an opacity class (bg-danger/10 -> bg-danger\/10).
      const escaped = utility!.replace('/', '\\/');
      expect(css, `no rule for .${cls} in dsl-ui styles.css: the menu items of dsl-ui get no ${variant} feedback (report to dsl-owner)`).toContain(`.${variant}\\:${escaped}:${variant}`);
    }
  });
});
