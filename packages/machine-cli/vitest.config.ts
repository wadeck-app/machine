import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    restoreMocks: true,
    // Local runs use 2 workers: the machine is the user's working desktop (user rule 2026-12-31). CI is not capped.
    maxWorkers: process.env.CI ? undefined : 2,
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.ts'],
    // Timeouts guard against a test that HANGS, never a performance limit.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
