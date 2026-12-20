import type { Config } from 'tailwindcss';
// @ts-expect-error - plain JS preset shipped by dsl-ui, no type declarations
import dslUiPreset from '@wadeck-app/dsl-ui/tailwind-preset';

/**
 * Tailwind config of the library's stylesheet (scripts/build-css.ts, which sets the content globs to absolute paths).
 * The preset is kept for the colour mapping our own classes use (bg-surface, text-fg...) and the dark-mode selector: nothing is restated here.
 * No dsl-ui content scan: the shell imports dsl-ui's own stylesheet (CLI >= 430).
 */
export default {
  presets: [dslUiPreset],
  content: ['./src/**/*.{ts,tsx}'],
  plugins: [],
} satisfies Config;
