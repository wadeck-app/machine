// @vitest-environment node
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCss } from '../../scripts/build-css.js';

// User feedback 2026-12-06: no item of the key chip menu reacted to the pointer or the keyboard. Cause (dsl-ui before 2026.12.6-452): the standard ContextMenu
// wrote `hover:bg-surface-subtle`, a colour its palette did not have, so Tailwind emitted nothing. dsl-ui now writes `hover:bg-muted-bg focus:bg-muted-bg`.
// This test reads the classes the INSTALLED ContextMenu really uses and checks that the stylesheet of this library (the one that scans dsl-ui) has a rule
// for each of them, so a future dsl-ui class without a defined token fails here instead of silently giving no feedback.

const require = createRequire(import.meta.url);
const menuSource = (): string => {
  const entry = require.resolve('@wadeck-app/dsl-ui/package.json');
  const file = path.join(path.dirname(entry), 'dist', 'components', 'overlay', 'ContextMenu.js');
  if (!fs.existsSync(file)) throw new Error(`${file} does not exist: dsl-ui moved its ContextMenu, update this test to read the new file.`);
  return fs.readFileSync(file, 'utf8');
};

// `const itemEnabledClass = '...'` -> the quoted class list
const classesOf = (source: string, constant: string): string[] => {
  const m = new RegExp(`const ${constant} = '([^']*)'`).exec(source);
  if (m === null) throw new Error(`ContextMenu.js of dsl-ui has no constant ${constant}: dsl-ui changed its menu styling, update this test.`);
  return m[1]!.split(/\s+/).filter(Boolean);
};

// Tailwind escapes `:`, `/` and `[`... in a class selector
const selectorOf = (cls: string): string => '.' + cls.replace(/([:/[\].])/g, '\\$1');

describe('the stylesheet of the library defines every class the standard menu items use', () => {
  it('has a rule, with a theme token, for the hover and focus classes of enabled and danger items and the panel background', async () => {
    const src = menuSource();
    const enabled = classesOf(src, 'itemEnabledClass');
    const danger = classesOf(src, 'itemDangerClass');
    const panel = classesOf(src, 'panelClass');
    // The feedback classes: the ones whose absence made the menu feel dead.
    const feedback = [...enabled, ...danger].filter((c) => /^(hover|focus):bg-/.test(c));
    expect(feedback.some((c) => c.startsWith('hover:bg-')), 'enabled items must have a hover background').toBe(true);
    expect(feedback.some((c) => c.startsWith('focus:bg-')), 'enabled items must have a focus background').toBe(true);
    const used = [...feedback, ...panel.filter((c) => /^bg-/.test(c))];

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-css-'));
    const out = path.join(dir, 'style.css');
    await buildCss(out);
    const css = fs.readFileSync(out, 'utf8');
    for (const cls of used) {
      const selector = selectorOf(cls);
      const at = css.indexOf(selector);
      if (at < 0) {
        throw new Error(`The stylesheet has no rule ${selector}: a class used by the dsl-ui ContextMenu has no defined colour token, the menus would give no feedback.`);
      }
      const rule = css.slice(at, css.indexOf('}', at) + 1);
      expect(rule, selector).toMatch(/background-color:/);
    }
    // The tint of the hover is the muted theme token, as for every ghost button.
    expect(css.slice(css.indexOf(selectorOf('hover:bg-muted-bg')))).toMatch(/^[^}]*background-color:\s*var\(--color-muted-bg\)/);
  });

  // The shell of app-core renders its own, older ContextMenu until it ships dsl-ui 2026.12.6-450 or later: its classes must still get a rule.
  it('still has the rules of the OLD menu classes (hover/focus:bg-surface-subtle) the app-core shell renders today', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-css-'));
    const out = path.join(dir, 'style.css');
    await buildCss(out);
    const css = fs.readFileSync(out, 'utf8');
    for (const selector of ['.hover\\:bg-surface-subtle:hover', '.focus\\:bg-surface-subtle:focus']) {
      const at = css.indexOf(selector);
      if (at < 0) {
        throw new Error(`The stylesheet has no rule ${selector}: the menus of the app-core shell would give no hover/focus feedback. Remove the safelist in tailwind.config.ts only once the shell serves dsl-ui 2026.12.6-450 or later.`);
      }
      expect(css.slice(at, css.indexOf('}', at) + 1)).toMatch(/background-color:\s*var\(--color-muted-bg\)/);
    }
  });
});
