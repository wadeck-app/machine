import type { StorybookConfig } from '@storybook/react-vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Storybook of the forks of this library (rule dsl-renderer/component-has-story): `npx storybook dev -p 6006 -c .storybook` from this package.
const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  addons: ['@storybook/addon-docs'],
  framework: { name: '@storybook/react-vite', options: {} },
  viteFinal(viteConfig) {
    // The sources write their relative imports with a ".js" extension: map them to the .ts or .tsx file next to it (same trick as vitest.config.ts).
    viteConfig.plugins = viteConfig.plugins ?? [];
    viteConfig.plugins.push({
      name: 'resolve-js-to-ts',
      enforce: 'pre',
      resolveId(id: string, importer?: string) {
        if (importer === undefined || !id.startsWith('.') || !id.endsWith('.js')) return undefined;
        const abs = path.resolve(path.dirname(importer), id);
        const tsx = abs.replace(/\.js$/, '.tsx');
        const ts = abs.replace(/\.js$/, '.ts');
        if (fs.existsSync(tsx)) return tsx;
        if (fs.existsSync(ts)) return ts;
        return undefined;
      },
    });
    viteConfig.root = path.resolve(here, '..');
    return viteConfig;
  },
};

export default config;
