import { defineConfig } from 'vitest/config';

// Integration suite: packages the module and starts a real app-core server. Needs an app-core-cli (see README, "Tests").
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    restoreMocks: true,
    // Local runs use 2 workers: the machine is the user's working desktop (user rule 2026-12-31). CI is not capped.
    maxWorkers: process.env.CI ? undefined : 2,
    include: ['src/**/*.integration.test.ts'],
    // Timeouts guard against a test that HANGS (packaging and starting app-core), never a performance limit.
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
