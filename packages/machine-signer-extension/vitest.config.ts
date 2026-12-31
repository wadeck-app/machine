import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// machine-webcrypto is imported from source and writes its relative imports with a ".js" extension: the plugin maps them to the .ts file next to it
// (same trick as dsl-lib-machine).
export default defineConfig({
  plugins: [
    {
      name: 'resolve-js-to-ts',
      enforce: 'pre',
      resolveId(id, importer) {
        if (!importer || !id.startsWith('.') || !id.endsWith('.js')) {
          return;
        }
        const abs = path.resolve(path.dirname(importer), id);
        const ts = abs.replace(/\.js$/, '.ts');
        if (fs.existsSync(ts)) {
          return ts;
        }
      },
    },
  ],
  test: {
    globals: true,
    environment: 'node',
    restoreMocks: true,
    // Local runs use 2 workers: the machine is the user's working desktop (user rule 2026-12-31). CI is not capped.
    maxWorkers: process.env.CI ? undefined : 2,
    include: ['src/**/*.test.ts'],
    // Timeouts guard against a test that HANGS, never a performance limit.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
