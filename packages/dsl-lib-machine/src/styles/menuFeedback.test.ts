// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCss } from '../../scripts/build-css.js';

// The standard ContextMenu of dsl-ui writes its item feedback as `hover:bg-surface-subtle focus:bg-surface-subtle`, and the dsl-ui palette has NO colour
// called `surface-subtle`: Tailwind emitted nothing, so no menu item reacted to the pointer or the keyboard (user feedback 2026-12-06 on the key chip menu).
// This library's stylesheet is the one that scans dsl-ui's sources, so it defines the token (theme tokens only, no raw colour) and the rules must exist.

describe('the stylesheet of the library gives the standard menu items a hover and a focus background', () => {
  it('generates .hover:bg-surface-subtle:hover and .focus:bg-surface-subtle:focus from the muted theme token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-css-'));
    const out = path.join(dir, 'style.css');
    await buildCss(out);
    const css = fs.readFileSync(out, 'utf8');
    const rule = (selector: string): string => {
      const at = css.indexOf(selector);
      if (at < 0) {
        throw new Error(`The stylesheet has no rule ${selector}: the menu items of dsl-ui get no hover/focus feedback.`);
      }
      return css.slice(at, css.indexOf('}', at) + 1);
    };
    expect(rule('.hover\\:bg-surface-subtle:hover')).toMatch(/background-color:\s*var\(--color-muted-bg\)/);
    expect(rule('.focus\\:bg-surface-subtle:focus')).toMatch(/background-color:\s*var\(--color-muted-bg\)/);
  });
});
