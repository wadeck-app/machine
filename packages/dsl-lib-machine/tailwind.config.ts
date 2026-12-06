import type { Config } from 'tailwindcss';
// @ts-expect-error - plain JS preset shipped by dsl-ui, no type declarations
import dslUiPreset, { dslUiContent } from '@wadeck-app/dsl-ui/tailwind-preset';

/**
 * Tailwind config of the library's stylesheet (scripts/build-css.ts, which sets the content globs to absolute paths).
 * The preset owns the generic colour mapping and the dark-mode selector: nothing is restated here.
 */
export default {
  presets: [dslUiPreset],
  content: [
    './src/**/*.{ts,tsx}',
    // Required: Tailwind reads `content` from the top-level config only, so the preset cannot contribute scan paths.
    ...(dslUiContent as string[]),
  ],
  // Transitional (remove when the app-core shell serves dsl-ui 2026.12.6-450 or later): the shell still renders the OLD ContextMenu, which writes
  // `hover:bg-surface-subtle focus:bg-surface-subtle`, a colour the palette lacks. The installed dsl-ui sources no longer contain these classes, so they are
  // safelisted here, with the colour defined as the muted tint every ghost button hovers with.
  safelist: ['hover:bg-surface-subtle', 'focus:bg-surface-subtle'],
  theme: {
    extend: {
      colors: {
        'surface-subtle': 'var(--color-muted-bg)',
      },
    },
  },
  plugins: [],
} satisfies Config;
